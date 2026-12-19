"""Session-scoped persistent variables (chat-level + per-message snapshots for SL rollback)."""
from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

import aiosqlite
from prompt_engine import merge_variables

from ..db import store


def _safe_loads_dict(raw: Any) -> Dict[str, Any]:
    if not raw:
        return {}
    if isinstance(raw, dict):
        return raw
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except (ValueError, TypeError):
        return {}


async def get_chat_variables(conn: aiosqlite.Connection, session_id: str) -> Dict[str, Any]:
    cur = await conn.execute(
        "SELECT vars_json FROM session_variables WHERE session_id = ? AND scope = 'chat' AND message_id = ''",
        (session_id,),
    )
    row = await cur.fetchone()
    await cur.close()
    return _safe_loads_dict(row["vars_json"]) if row else {}


async def set_chat_variables(
    conn: aiosqlite.Connection,
    session_id: str,
    variables: Dict[str, Any],
    *,
    merge: bool = False,
    commit: bool = True,
) -> Dict[str, Any]:
    if merge:
        current = await get_chat_variables(conn, session_id)
        final_vars = merge_variables(current, variables)
    else:
        final_vars = dict(variables)
    stamp = store.now()
    await conn.execute(
        "INSERT INTO session_variables(session_id, scope, message_id, vars_json, updated_at) "
        "VALUES (?, 'chat', '', ?, ?) "
        "ON CONFLICT(session_id, scope, message_id) DO UPDATE SET vars_json=excluded.vars_json, updated_at=excluded.updated_at",
        (session_id, json.dumps(final_vars, ensure_ascii=False), stamp),
    )
    if commit:
        await conn.commit()
    return final_vars


async def save_message_snapshot(
    conn: aiosqlite.Connection,
    session_id: str,
    message_id: str,
    variables: Dict[str, Any],
    *,
    commit: bool = True,
) -> None:
    if not message_id:
        return
    stamp = store.now()
    await conn.execute(
        "INSERT INTO session_variables(session_id, scope, message_id, vars_json, updated_at) "
        "VALUES (?, 'message', ?, ?, ?) "
        "ON CONFLICT(session_id, scope, message_id) DO UPDATE SET vars_json=excluded.vars_json, updated_at=excluded.updated_at",
        (session_id, message_id, json.dumps(dict(variables), ensure_ascii=False), stamp),
    )
    if commit:
        await conn.commit()


async def get_message_snapshot(
    conn: aiosqlite.Connection,
    session_id: str,
    message_id: str,
) -> Optional[Dict[str, Any]]:
    cur = await conn.execute(
        "SELECT vars_json FROM session_variables WHERE session_id = ? AND scope = 'message' AND message_id = ?",
        (session_id, message_id),
    )
    row = await cur.fetchone()
    await cur.close()
    return _safe_loads_dict(row["vars_json"]) if row else None


async def list_message_snapshots(
    conn: aiosqlite.Connection,
    session_id: str,
    *,
    limit: int = 40,
) -> List[Dict[str, Any]]:
    cur = await conn.execute(
        "SELECT sv.message_id, sv.vars_json, sv.updated_at, m.seq, m.role "
        "FROM session_variables sv "
        "LEFT JOIN messages m ON m.id = sv.message_id "
        "WHERE sv.session_id = ? AND sv.scope = 'message' "
        "ORDER BY COALESCE(m.seq, 0) DESC, sv.updated_at DESC LIMIT ?",
        (session_id, max(1, min(limit, 200))),
    )
    rows = await cur.fetchall()
    await cur.close()
    return [
        {
            "message_id": str(r["message_id"]),
            "seq": int(r["seq"] or 0),
            "role": str(r["role"] or "assistant"),
            "variables": _safe_loads_dict(r["vars_json"]),
            "updated_at": int(r["updated_at"] or 0),
        }
        for r in rows
    ]


async def restore_message_snapshot(
    conn: aiosqlite.Connection,
    session_id: str,
    message_id: str,
    *,
    commit: bool = True,
) -> Optional[Dict[str, Any]]:
    snap = await get_message_snapshot(conn, session_id, message_id)
    if snap is None:
        return None
    return await set_chat_variables(conn, session_id, snap, merge=False, commit=commit)


async def clear_session_variables(
    conn: aiosqlite.Connection,
    session_id: str,
    *,
    commit: bool = False,
) -> None:
    await conn.execute("DELETE FROM session_variables WHERE session_id = ?", (session_id,))
    if commit:
        await conn.commit()
