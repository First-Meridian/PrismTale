"""SQL access. Thin on purpose: M1 has no ORM and the schema is fixed by 001/002."""

from __future__ import annotations

import json
import time
import uuid
from typing import Any, Dict, List, Optional

import aiosqlite

from . import documents

SYSTEM_PROMPT = "You are a helpful assistant."


def new_id(prefix: str) -> str:
    return "%s_%s" % (prefix, uuid.uuid4().hex[:24])


def now() -> int:
    return int(time.time())


# --------------------------------------------------------------------------- #
# providers
# --------------------------------------------------------------------------- #
async def insert_provider(
    conn: aiosqlite.Connection,
    *,
    name: str,
    kind: str,
    base_url: Optional[str],
    api_key_enc: Optional[bytes],
    headers: Optional[Dict[str, str]] = None,
    caps: Optional[Dict[str, Any]] = None,
    default_model: Optional[str] = None,
) -> Dict[str, Any]:
    provider_id = new_id("prov")
    created = now()
    await conn.execute(
        "INSERT INTO providers (id, name, kind, base_url, api_key_enc, headers_json, caps_json,"
        " default_model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            provider_id,
            name,
            kind,
            base_url,
            api_key_enc,
            json.dumps(headers or {}, ensure_ascii=False),
            json.dumps(caps or {}, ensure_ascii=False),
            default_model,
            created,
        ),
    )
    await conn.commit()
    return {"id": provider_id, "created_at": created}


async def list_providers(conn: aiosqlite.Connection) -> List[Dict[str, Any]]:
    cursor = await conn.execute("SELECT * FROM providers ORDER BY created_at ASC")
    rows = await cursor.fetchall()
    await cursor.close()
    return [dict(row) for row in rows]


async def get_provider(conn: aiosqlite.Connection, provider_id: str) -> Optional[Dict[str, Any]]:
    cursor = await conn.execute("SELECT * FROM providers WHERE id = ?", (provider_id,))
    row = await cursor.fetchone()
    await cursor.close()
    return dict(row) if row else None


async def update_provider(conn: aiosqlite.Connection, provider_id: str, fields: Dict[str, Any]) -> None:
    if not fields:
        return
    assignments = ", ".join("%s = ?" % key for key in fields)
    await conn.execute(
        "UPDATE providers SET %s WHERE id = ?" % assignments, (*fields.values(), provider_id)
    )
    await conn.commit()


async def delete_provider(conn: aiosqlite.Connection, provider_id: str) -> int:
    await conn.execute("UPDATE sessions SET provider_id = NULL WHERE provider_id = ?", (provider_id,))
    cursor = await conn.execute("DELETE FROM providers WHERE id = ?", (provider_id,))
    await conn.commit()
    return cursor.rowcount


async def get_setting(conn: aiosqlite.Connection, key: str) -> Optional[str]:
    cursor = await conn.execute("SELECT v FROM settings WHERE k = ?", (key,))
    row = await cursor.fetchone()
    await cursor.close()
    return None if row is None else str(row["v"])


async def set_setting(conn: aiosqlite.Connection, key: str, value: str, *, commit: bool = True) -> None:
    await conn.execute(
        "INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
        (key, value),
    )
    if commit:
        await conn.commit()


async def delete_session(conn: aiosqlite.Connection, session_id: str, *, commit: bool = True) -> bool:
    """Remove a session and everything hanging off it. Returns False if unknown."""
    await conn.execute("DELETE FROM chat_runs WHERE session_id = ?", (session_id,))
    await conn.execute("UPDATE messages SET reply_to_id = NULL WHERE session_id = ?", (session_id,))
    await conn.execute("DELETE FROM request_logs WHERE session_id = ?", (session_id,))
    await conn.execute("DELETE FROM messages WHERE session_id = ?", (session_id,))
    await conn.execute("DELETE FROM lorebooks WHERE scope = 'session' AND owner_id = ?", (session_id,))
    cursor = await conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
    if commit:
        await conn.commit()
    return cursor.rowcount > 0


async def count_sessions_for_provider(conn: aiosqlite.Connection, provider_id: str) -> int:
    cursor = await conn.execute(
        "SELECT COUNT(*) FROM sessions WHERE provider_id = ?", (provider_id,)
    )
    row = await cursor.fetchone()
    await cursor.close()
    return int(row[0]) if row else 0


async def purge_sessions_for_provider(conn: aiosqlite.Connection, provider_id: str) -> int:
    """Delete the provider's sessions and everything hanging off them."""
    cursor = await conn.execute("SELECT id FROM sessions WHERE provider_id = ?", (provider_id,))
    session_ids = [row[0] for row in await cursor.fetchall()]
    await cursor.close()
    for session_id in session_ids:
        await delete_session(conn, session_id, commit=False)
    await conn.commit()
    return len(session_ids)


# --------------------------------------------------------------------------- #
# models selected for each provider
# --------------------------------------------------------------------------- #
async def list_models(conn: aiosqlite.Connection, provider_id: str) -> List[Dict[str, Any]]:
    cursor = await conn.execute(
        "SELECT * FROM models WHERE provider_id = ? ORDER BY name ASC", (provider_id,)
    )
    rows = await cursor.fetchall()
    await cursor.close()
    return [dict(row) for row in rows]


async def replace_models(
    conn: aiosqlite.Connection, provider_id: str, items: List[Dict[str, Any]]
) -> None:
    await conn.execute("DELETE FROM models WHERE provider_id = ?", (provider_id,))
    await add_models(conn, provider_id, items)


async def add_models(
    conn: aiosqlite.Connection, provider_id: str, items: List[Dict[str, Any]], *, commit: bool = True
) -> None:
    for item in items:
        await conn.execute(
            "INSERT OR IGNORE INTO models (id, provider_id, name, display_name)"
            " VALUES (?, ?, ?, ?)",
            (
                new_id("mod"),
                provider_id,
                str(item["name"]),
                item.get("display_name"),
            ),
        )
    if commit:
        await conn.commit()


# --------------------------------------------------------------------------- #
# sessions
# --------------------------------------------------------------------------- #
async def insert_session(
    conn: aiosqlite.Connection,
    *,
    provider_id: str,
    model: str,
    title: Optional[str],
    params: Optional[Dict[str, Any]] = None,
    preset_snapshot: Optional[str] = None,
    preset_frozen: Optional[str] = None,
    document_mode: bool = False,
    commit: bool = True,
) -> Dict[str, Any]:
    session_id = new_id("sess")
    created = now()
    await conn.execute(
        "INSERT INTO sessions (id, provider_id, model_name, title, params_json,"
        " preset_snapshot_json, preset_frozen_json, created_at, updated_at, document_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            session_id,
            provider_id,
            model,
            title or "新会话",
            json.dumps(params or {}, ensure_ascii=False),
            preset_snapshot,
            preset_frozen,
            created,
            created,
            int(document_mode),
        ),
    )
    if commit:
        await conn.commit()
    return {"id": session_id, "title": title or "新会话", "created_at": created}


_SESSION_SELECT = (
    "SELECT s.*, "
    "EXISTS(SELECT 1 FROM chat_runs r WHERE r.session_id = s.id AND r.kind != 'summary' AND r.status IN ('preparing', 'running', 'stopping')) AS active_run, "
    "EXISTS(SELECT 1 FROM chat_runs r WHERE r.session_id = s.id AND r.kind = 'summary' AND r.status IN ('preparing', 'running', 'stopping')) AS active_summary_run, "
    "(SELECT r.status FROM chat_runs r WHERE r.session_id = s.id AND r.kind != 'summary' ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1) AS last_run_status "
    "FROM sessions s"
)


async def list_sessions(conn: aiosqlite.Connection) -> List[Dict[str, Any]]:
    cursor = await conn.execute(
        f"{_SESSION_SELECT} ORDER BY (s.pinned_at IS NOT NULL) DESC, s.pinned_at DESC, s.updated_at DESC"
    )
    rows = await cursor.fetchall()
    await cursor.close()
    return [dict(row) for row in rows]


async def get_session(conn: aiosqlite.Connection, session_id: str) -> Optional[Dict[str, Any]]:
    cursor = await conn.execute(f"{_SESSION_SELECT} WHERE s.id = ?", (session_id,))
    row = await cursor.fetchone()
    await cursor.close()
    return dict(row) if row else None


async def update_session(conn: aiosqlite.Connection, session_id: str, fields: Dict[str, Any]) -> None:
    if not fields:
        return
    fields = dict(fields)
    fields["updated_at"] = now()
    assignments = ", ".join("%s = ?" % key for key in fields)
    await conn.execute(
        "UPDATE sessions SET %s WHERE id = ?" % assignments, (*fields.values(), session_id)
    )
    await conn.commit()


async def touch_session(conn: aiosqlite.Connection, session_id: str) -> None:
    await conn.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (now(), session_id))


# --------------------------------------------------------------------------- #
# messages
# --------------------------------------------------------------------------- #
async def next_seq(conn: aiosqlite.Connection, session_id: str) -> int:
    cursor = await conn.execute(
        "SELECT COALESCE(MAX(seq), 0) AS last FROM messages WHERE session_id = ?", (session_id,)
    )
    row = await cursor.fetchone()
    await cursor.close()
    return int(row["last"]) + 1


async def insert_message(
    conn: aiosqlite.Connection,
    *,
    session_id: str,
    role: str,
    content: str,
    meta: Optional[Dict[str, Any]] = None,
    reply_to_id: Optional[str] = None,
    selected: bool = True,
    commit: bool = True,
) -> Dict[str, Any]:
    if not conn.in_transaction:
        await conn.execute("BEGIN IMMEDIATE")
    message_id = new_id("msg")
    seq = await next_seq(conn, session_id)
    created = now()
    await conn.execute(
        "INSERT INTO messages (id, session_id, seq, role, content, meta_json, created_at, reply_to_id, selected)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (message_id, session_id, seq, role, content, json.dumps(meta or {}, ensure_ascii=False),
         created, reply_to_id, int(selected)),
    )
    if commit:
        await conn.commit()
    return {"id": message_id, "seq": seq, "role": role, "content": content, "created_at": created}


async def list_messages(
    conn: aiosqlite.Connection, session_id: str, *, include_superseded: bool = False, document_content: bool = False
) -> List[Dict[str, Any]]:
    sql = "SELECT * FROM messages m WHERE session_id = ?"
    if not include_superseded:
        sql += " AND selected = 1"
    sql += " ORDER BY COALESCE((SELECT u.seq FROM messages u WHERE u.id = m.reply_to_id), seq), CASE role WHEN 'user' THEN 0 ELSE 1 END, seq"
    cursor = await conn.execute(sql, (session_id,))
    rows = await cursor.fetchall()
    await cursor.close()
    return await documents.hydrate(conn, rows, document_content=document_content)


async def get_message(conn: aiosqlite.Connection, message_id: str, *, document_content: bool = False) -> Optional[Dict[str, Any]]:
    cursor = await conn.execute("SELECT * FROM messages WHERE id = ?", (message_id,))
    rows = await documents.hydrate(conn, await cursor.fetchall(), document_content=document_content)
    await cursor.close()
    return rows[0] if rows else None


async def mark_superseded(conn: aiosqlite.Connection, message_id: str, stamp: Optional[int] = None) -> None:
    """Audit trail over deletion: the row stays, the listing hides it."""
    await conn.execute(
        "UPDATE messages SET selected = 0, meta_json = json_set(meta_json, '$.superseded_at', ?) WHERE id = ?",
        (stamp or now(), message_id),
    )
    await conn.commit()


# --------------------------------------------------------------------------- #
# request logs
# --------------------------------------------------------------------------- #
async def insert_log(
    conn: aiosqlite.Connection,
    *,
    session_id: str,
    turn: int,
    provider_id: str,
    model: str,
    request: Dict[str, Any],
) -> str:
    log_id = new_id("log")
    await conn.execute(
        "INSERT INTO request_logs (id, session_id, turn, provider_id, model_name, request_json,"
        " status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'running', ?)",
        (log_id, session_id, turn, provider_id, model, json.dumps(request, ensure_ascii=False), now()),
    )
    await conn.commit()
    return log_id


async def next_turn(conn: aiosqlite.Connection, session_id: str) -> int:
    cursor = await conn.execute(
        "SELECT COALESCE(MAX(turn), 0) AS last FROM request_logs WHERE session_id = ?", (session_id,)
    )
    row = await cursor.fetchone()
    await cursor.close()
    return int(row["last"]) + 1


async def finish_log(conn: aiosqlite.Connection, log_id: str, **fields: Any) -> None:
    if not fields:
        return
    assignments = ", ".join("%s = ?" % key for key in fields)
    await conn.execute(
        "UPDATE request_logs SET %s WHERE id = ?" % assignments, (*fields.values(), log_id)
    )
    await conn.commit()


async def list_logs(conn: aiosqlite.Connection, session_id: Optional[str]) -> List[Dict[str, Any]]:
    if session_id:
        cursor = await conn.execute(
            "SELECT * FROM request_logs WHERE session_id = ? ORDER BY created_at ASC, turn ASC",
            (session_id,),
        )
    else:
        cursor = await conn.execute("SELECT * FROM request_logs ORDER BY created_at ASC")
    rows = await cursor.fetchall()
    await cursor.close()
    return [dict(row) for row in rows]


PRUNED_LOG_PAYLOAD = '{"pruned":true}'


async def prune_session_logs(
    conn: aiosqlite.Connection, session_id: str, keep_turns: int, *, commit: bool = True
) -> int:
    keep = max(0, int(keep_turns))
    cursor = await conn.execute(
        "SELECT id, request_json FROM request_logs WHERE session_id = ? "
        "ORDER BY created_at DESC, turn DESC, rowid DESC",
        (session_id,),
    )
    rows = await cursor.fetchall()
    await cursor.close()
    stale_ids = [
        row["id"]
        for row in rows[keep:]
        if row["request_json"] and row["request_json"] != PRUNED_LOG_PAYLOAD
    ]
    if not stale_ids:
        return 0
    await conn.executemany(
        "UPDATE request_logs SET request_json = ? WHERE id = ?",
        [(PRUNED_LOG_PAYLOAD, log_id) for log_id in stale_ids],
    )
    if commit:
        await conn.commit()
    return len(stale_ids)


async def prune_all_logs(conn: aiosqlite.Connection, keep_turns: int) -> int:
    cursor = await conn.execute("SELECT DISTINCT session_id FROM request_logs")
    session_ids = [row[0] for row in await cursor.fetchall() if row[0]]
    await cursor.close()
    pruned = 0
    for session_id in session_ids:
        pruned += await prune_session_logs(conn, session_id, keep_turns, commit=False)
    if pruned:
        await conn.commit()
    return pruned


async def get_log(conn: aiosqlite.Connection, log_id: str) -> Optional[Dict[str, Any]]:
    cursor = await conn.execute("SELECT * FROM request_logs WHERE id = ?", (log_id,))
    row = await cursor.fetchone()
    await cursor.close()
    return dict(row) if row else None


# --------------------------------------------------------------------------- #
# presets (versioned by lineage)
# --------------------------------------------------------------------------- #
async def insert_preset(
    conn: aiosqlite.Connection,
    *,
    name: str,
    spec_json: str,
    lineage_id: str,
    version: int,
    is_builtin: int = 0,
) -> Dict[str, Any]:
    preset_id = new_id("preset")
    stamp = now()
    await conn.execute(
        "INSERT INTO presets (id, name, spec_json, version, lineage_id, is_builtin, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (preset_id, name, spec_json, version, lineage_id, is_builtin, stamp, stamp),
    )
    await conn.commit()
    return {
        "id": preset_id,
        "name": name,
        "version": version,
        "lineage_id": lineage_id,
        "is_builtin": is_builtin,
        "created_at": stamp,
        "updated_at": stamp,
    }


async def max_version(conn: aiosqlite.Connection, lineage_id: str) -> int:
    cursor = await conn.execute(
        "SELECT COALESCE(MAX(version), 0) AS v FROM presets WHERE lineage_id = ?", (lineage_id,)
    )
    row = await cursor.fetchone()
    await cursor.close()
    return int(row["v"]) if row else 0


async def list_latest_presets(conn: aiosqlite.Connection) -> List[Dict[str, Any]]:
    cursor = await conn.execute(
        "SELECT p.* FROM presets p"
        " WHERE p.version = (SELECT MAX(q.version) FROM presets q WHERE q.lineage_id = p.lineage_id)"
        " ORDER BY p.is_builtin DESC, p.name ASC"
    )
    rows = await cursor.fetchall()
    await cursor.close()
    return [dict(row) for row in rows]


async def list_versions(conn: aiosqlite.Connection, lineage_id: str) -> List[Dict[str, Any]]:
    cursor = await conn.execute(
        "SELECT * FROM presets WHERE lineage_id = ? ORDER BY version DESC", (lineage_id,)
    )
    rows = await cursor.fetchall()
    await cursor.close()
    return [dict(row) for row in rows]


async def get_preset(conn: aiosqlite.Connection, preset_id: str) -> Optional[Dict[str, Any]]:
    cursor = await conn.execute("SELECT * FROM presets WHERE id = ?", (preset_id,))
    row = await cursor.fetchone()
    await cursor.close()
    return dict(row) if row else None
