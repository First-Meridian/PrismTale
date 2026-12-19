"""Lorebook (World Info) persistence, ST import/export, session bindings & stateful evaluation."""
from __future__ import annotations

import json
from typing import Any, Dict, List, Optional, Sequence

import aiosqlite
from prompt_engine import (
    LoreEntry,
    LoreEntryState,
    Lorebook,
    LorebookConfig,
    evaluate_lorebooks,
    from_st_world_info,
    to_st_world_info,
)

from ..db import store


def _entry_public(row: Dict[str, Any]) -> Dict[str, Any]:
    opts = json.loads(row.get("options_json") or "{}")
    entry = LoreEntry.from_dict({
        "id": row["id"],
        "uid": row["uid"],
        "comment": row["comment"],
        "content": row["content"],
        "keys": json.loads(row.get("keys_json") or "[]"),
        "secondary_keys": json.loads(row.get("secondary_keys_json") or "[]"),
        "enabled": bool(row.get("enabled", 1)),
        "sort_order": row.get("sort_order", 0),
        "options": opts,
    })
    out = entry.to_dict()
    out["lorebook_id"] = row["lorebook_id"]
    return out


def _book_summary(row: Dict[str, Any], *, entry_count: int = 0, enabled_entry_count: int = 0) -> Dict[str, Any]:
    cfg = LorebookConfig.from_dict(json.loads(row.get("config_json") or "{}")).to_dict()
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row.get("description") or "",
        "scope": row.get("scope") or "global",
        "owner_id": row.get("owner_id"),
        "enabled": bool(row.get("enabled", 1)),
        "config": cfg,
        "entry_count": entry_count,
        "enabled_entry_count": enabled_entry_count,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


async def list_lorebooks(
    conn: aiosqlite.Connection,
    *,
    scope: Optional[str] = None,
    owner_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    sql = (
        "SELECT l.*, "
        "(SELECT COUNT(*) FROM lorebook_entries e WHERE e.lorebook_id = l.id) AS entry_count, "
        "(SELECT COUNT(*) FROM lorebook_entries e WHERE e.lorebook_id = l.id AND e.enabled = 1) AS enabled_entry_count "
        "FROM lorebooks l WHERE 1=1"
    )
    params: List[Any] = []
    if scope:
        sql += " AND l.scope = ?"
        params.append(scope)
    if owner_id is not None:
        sql += " AND l.owner_id = ?"
        params.append(owner_id)
    sql += " ORDER BY l.updated_at DESC, l.created_at DESC, l.id ASC"
    cur = await conn.execute(sql, params)
    rows = await cur.fetchall()
    await cur.close()
    return [
        _book_summary(
            dict(r),
            entry_count=int(r["entry_count"] or 0),
            enabled_entry_count=int(r["enabled_entry_count"] or 0),
        )
        for r in rows
    ]


async def get_lorebook(conn: aiosqlite.Connection, lorebook_id: str) -> Optional[Dict[str, Any]]:
    cur = await conn.execute("SELECT * FROM lorebooks WHERE id = ?", (lorebook_id,))
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        return None
    ecur = await conn.execute(
        "SELECT * FROM lorebook_entries WHERE lorebook_id = ? ORDER BY sort_order ASC, uid ASC, id ASC",
        (lorebook_id,),
    )
    erows = [dict(r) for r in await ecur.fetchall()]
    await ecur.close()
    entries = [_entry_public(r) for r in erows]
    summary = _book_summary(
        dict(row),
        entry_count=len(entries),
        enabled_entry_count=sum(1 for e in entries if e["enabled"]),
    )
    summary["entries"] = entries
    return summary


async def create_lorebook(
    conn: aiosqlite.Connection,
    *,
    name: str,
    description: str = "",
    scope: str = "global",
    owner_id: Optional[str] = None,
    enabled: bool = True,
    config: Optional[Dict[str, Any]] = None,
    entries: Optional[Sequence[Dict[str, Any]]] = None,
    commit: bool = True,
) -> Dict[str, Any]:
    book_id = store.new_id("lore")
    stamp = store.now()
    cfg = LorebookConfig.from_dict(config).to_dict()
    await conn.execute(
        "INSERT INTO lorebooks(id, name, description, scope, owner_id, enabled, config_json, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            book_id,
            name.strip() or "未命名世界书",
            description or "",
            scope,
            owner_id,
            int(bool(enabled)),
            json.dumps(cfg, ensure_ascii=False),
            stamp,
            stamp,
        ),
    )
    if entries:
        for idx, raw_entry in enumerate(entries, start=1):
            parsed = LoreEntry.from_dict({**raw_entry, "uid": raw_entry.get("uid", idx - 1)})
            entry_id = store.new_id("le")
            await conn.execute(
                "INSERT INTO lorebook_entries(id, lorebook_id, uid, comment, content, keys_json, "
                "secondary_keys_json, options_json, enabled, sort_order) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (
                    entry_id,
                    book_id,
                    parsed.uid,
                    parsed.comment,
                    parsed.content,
                    json.dumps(parsed.keys, ensure_ascii=False),
                    json.dumps(parsed.secondary_keys, ensure_ascii=False),
                    json.dumps(parsed.options_dict(), ensure_ascii=False),
                    int(bool(parsed.enabled)),
                    parsed.sort_order or idx,
                ),
            )
    if commit:
        await conn.commit()
    result = await get_lorebook(conn, book_id)
    assert result is not None
    return result


async def update_lorebook(
    conn: aiosqlite.Connection,
    lorebook_id: str,
    *,
    name: Optional[str] = None,
    description: Optional[str] = None,
    scope: Optional[str] = None,
    owner_id: Optional[str] = None,
    owner_id_set: bool = False,
    enabled: Optional[bool] = None,
    config: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    cur = await conn.execute("SELECT * FROM lorebooks WHERE id = ?", (lorebook_id,))
    existing = await cur.fetchone()
    await cur.close()
    if existing is None:
        return None
    fields: Dict[str, Any] = {"updated_at": store.now()}
    if name is not None:
        fields["name"] = name.strip() or existing["name"]
    if description is not None:
        fields["description"] = description
    if scope is not None:
        fields["scope"] = scope
    if owner_id_set:
        fields["owner_id"] = owner_id
    if enabled is not None:
        fields["enabled"] = int(bool(enabled))
    if config is not None:
        merged_cfg = {**json.loads(existing["config_json"] or "{}"), **config}
        fields["config_json"] = json.dumps(LorebookConfig.from_dict(merged_cfg).to_dict(), ensure_ascii=False)
    assignments = ", ".join(f"{k} = ?" for k in fields)
    await conn.execute(f"UPDATE lorebooks SET {assignments} WHERE id = ?", (*fields.values(), lorebook_id))
    await conn.commit()
    return await get_lorebook(conn, lorebook_id)


async def delete_lorebook(conn: aiosqlite.Connection, lorebook_id: str) -> bool:
    cur = await conn.execute("DELETE FROM lorebooks WHERE id = ?", (lorebook_id,))
    await conn.commit()
    return cur.rowcount > 0


async def upsert_entry(
    conn: aiosqlite.Connection,
    lorebook_id: str,
    raw_entry: Dict[str, Any],
    *,
    entry_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    book = await (await conn.execute("SELECT id FROM lorebooks WHERE id = ?", (lorebook_id,))).fetchone()
    if book is None:
        return None
    if entry_id:
        existing = await (
            await conn.execute(
                "SELECT * FROM lorebook_entries WHERE id = ? AND lorebook_id = ?",
                (entry_id, lorebook_id),
            )
        ).fetchone()
        if existing is None:
            return None
        cur_pub = _entry_public(dict(existing))
        merged = {**cur_pub, **raw_entry, "id": entry_id}
        parsed = LoreEntry.from_dict(merged)
        await conn.execute(
            "UPDATE lorebook_entries SET uid=?, comment=?, content=?, keys_json=?, secondary_keys_json=?, "
            "options_json=?, enabled=?, sort_order=? WHERE id=? AND lorebook_id=?",
            (
                parsed.uid,
                parsed.comment,
                parsed.content,
                json.dumps(parsed.keys, ensure_ascii=False),
                json.dumps(parsed.secondary_keys, ensure_ascii=False),
                json.dumps(parsed.options_dict(), ensure_ascii=False),
                int(bool(parsed.enabled)),
                parsed.sort_order,
                entry_id,
                lorebook_id,
            ),
        )
        await conn.execute("UPDATE lorebooks SET updated_at=? WHERE id=?", (store.now(), lorebook_id))
        await conn.commit()
        row = await (await conn.execute("SELECT * FROM lorebook_entries WHERE id = ?", (entry_id,))).fetchone()
        return _entry_public(dict(row)) if row else None

    max_row = await (
        await conn.execute(
            "SELECT COALESCE(MAX(uid), -1) AS max_uid, COALESCE(MAX(sort_order), 0) AS max_sort "
            "FROM lorebook_entries WHERE lorebook_id = ?",
            (lorebook_id,),
        )
    ).fetchone()
    next_uid = int(max_row["max_uid"]) + 1
    next_sort = int(max_row["max_sort"]) + 1
    parsed = LoreEntry.from_dict({
        "uid": raw_entry.get("uid", next_uid),
        "sort_order": raw_entry.get("sort_order", next_sort),
        **raw_entry,
    })
    new_id = store.new_id("le")
    await conn.execute(
        "INSERT INTO lorebook_entries(id, lorebook_id, uid, comment, content, keys_json, "
        "secondary_keys_json, options_json, enabled, sort_order) VALUES (?,?,?,?,?,?,?,?,?,?)",
        (
            new_id,
            lorebook_id,
            parsed.uid,
            parsed.comment,
            parsed.content,
            json.dumps(parsed.keys, ensure_ascii=False),
            json.dumps(parsed.secondary_keys, ensure_ascii=False),
            json.dumps(parsed.options_dict(), ensure_ascii=False),
            int(bool(parsed.enabled)),
            parsed.sort_order or next_sort,
        ),
    )
    await conn.execute("UPDATE lorebooks SET updated_at=? WHERE id=?", (store.now(), lorebook_id))
    await conn.commit()
    row = await (await conn.execute("SELECT * FROM lorebook_entries WHERE id = ?", (new_id,))).fetchone()
    return _entry_public(dict(row)) if row else None


async def delete_entry(conn: aiosqlite.Connection, lorebook_id: str, entry_id: str) -> bool:
    cur = await conn.execute(
        "DELETE FROM lorebook_entries WHERE id = ? AND lorebook_id = ?",
        (entry_id, lorebook_id),
    )
    if cur.rowcount:
        await conn.execute("UPDATE lorebooks SET updated_at=? WHERE id=?", (store.now(), lorebook_id))
    await conn.commit()
    return cur.rowcount > 0


async def import_st_lorebook(
    conn: aiosqlite.Connection,
    payload: Dict[str, Any],
    *,
    name: Optional[str] = None,
    scope: str = "global",
    owner_id: Optional[str] = None,
    enabled: bool = True,
    commit: bool = True,
) -> Dict[str, Any]:
    parsed = from_st_world_info(payload, default_name=name or "导入世界书")
    final_name = (name or "").strip() or parsed.name
    return await create_lorebook(
        conn,
        name=final_name,
        description=parsed.description,
        scope=scope,
        owner_id=owner_id,
        enabled=enabled,
        config=parsed.config.to_dict(),
        entries=[entry.to_dict() for entry in parsed.entries],
        commit=commit,
    )


def detail_to_engine_lorebook(detail: Dict[str, Any]) -> Lorebook:
    return Lorebook(
        id=detail["id"],
        name=detail["name"],
        description=detail.get("description") or "",
        config=LorebookConfig.from_dict(detail.get("config")),
        entries=[LoreEntry.from_dict(e) for e in detail.get("entries") or []],
    )


async def export_st_lorebook(conn: aiosqlite.Connection, lorebook_id: str) -> Optional[Dict[str, Any]]:
    detail = await get_lorebook(conn, lorebook_id)
    if detail is None:
        return None
    return to_st_world_info(detail_to_engine_lorebook(detail))


async def unpack_character_book(
    conn: aiosqlite.Connection,
    *,
    card_id: str,
    card_name: str,
    character_book: Dict[str, Any],
    replace_existing: bool = False,
    commit: bool = True,
) -> Optional[Dict[str, Any]]:
    """Create or replace a character-scoped Lorebook extracted from CCv2/CCv3 character_book."""
    if not isinstance(character_book, dict) or not character_book.get("entries"):
        return None
    existing = await list_lorebooks(conn, scope="character", owner_id=card_id)
    if existing and not replace_existing:
        return await get_lorebook(conn, existing[0]["id"])
    if existing and replace_existing:
        for old in existing:
            await conn.execute("DELETE FROM lorebooks WHERE id = ?", (old["id"],))
    book_name = str(character_book.get("name") or f"{card_name} · 内嵌世界书").strip()
    return await import_st_lorebook(
        conn,
        character_book,
        name=book_name,
        scope="character",
        owner_id=card_id,
        enabled=True,
        commit=commit,
    )


# --------------------------------------------------------------------------- #
# Session bindings & runtime turn evaluation
# --------------------------------------------------------------------------- #
async def set_session_lorebooks(
    conn: aiosqlite.Connection,
    session_id: str,
    bindings: Sequence[Dict[str, Any]],
    *,
    commit: bool = True,
) -> List[Dict[str, Any]]:
    await conn.execute("DELETE FROM session_lorebooks WHERE session_id = ?", (session_id,))
    seen: set[str] = set()
    for idx, item in enumerate(bindings):
        lb_id = str(item.get("lorebook_id") or "").strip()
        if not lb_id or lb_id in seen:
            continue
        exists = await (await conn.execute("SELECT id FROM lorebooks WHERE id = ?", (lb_id,))).fetchone()
        if not exists:
            continue
        seen.add(lb_id)
        await conn.execute(
            "INSERT INTO session_lorebooks(session_id, lorebook_id, enabled, priority) VALUES (?,?,?,?)",
            (session_id, lb_id, int(bool(item.get("enabled", True))), int(item.get("priority", idx))),
        )
    if commit:
        await conn.commit()
    return await list_session_lorebooks(conn, session_id)


async def list_session_lorebooks(
    conn: aiosqlite.Connection,
    session_id: str,
    *,
    active_character_ids: Sequence[str] = (),
) -> List[Dict[str, Any]]:
    """Return all lorebooks relevant to a session (explicitly bound + global + active character)."""
    bound_cur = await conn.execute(
        "SELECT sl.lorebook_id, sl.enabled AS binding_enabled, sl.priority "
        "FROM session_lorebooks sl WHERE sl.session_id = ? ORDER BY sl.priority ASC",
        (session_id,),
    )
    bound_map = {r["lorebook_id"]: dict(r) for r in await bound_cur.fetchall()}
    await bound_cur.close()

    items: List[Dict[str, Any]] = []
    seen: set[str] = set()

    # 1. Global lorebooks (can be overridden by session_lorebooks)
    for book in await list_lorebooks(conn, scope="global"):
        binding = bound_map.get(book["id"])
        effective_enabled = bool(binding["binding_enabled"]) if binding is not None else bool(book["enabled"])
        items.append({
            **book,
            "source": "global",
            "bound": binding is not None,
            "session_enabled": effective_enabled,
            "priority": int(binding["priority"]) if binding is not None else 0,
        })
        seen.add(book["id"])

    # 2. Active character-owned lorebooks (can also be overridden by session_lorebooks)
    for cid in active_character_ids:
        for book in await list_lorebooks(conn, scope="character", owner_id=str(cid)):
            if book["id"] in seen:
                continue
            binding = bound_map.get(book["id"])
            effective_enabled = bool(binding["binding_enabled"]) if binding is not None else bool(book["enabled"])
            items.append({
                **book,
                "source": "character",
                "bound": True,
                "session_enabled": effective_enabled,
                "priority": int(binding["priority"]) if binding is not None else 50,
            })
            seen.add(book["id"])

    # 3. Explicitly bound non-global / non-active-character lorebooks
    for lb_id, binding in bound_map.items():
        if lb_id in seen:
            continue
        detail = await get_lorebook(conn, lb_id)
        if detail is None:
            continue
        detail.pop("entries", None)
        items.append({
            **detail,
            "source": "session",
            "bound": True,
            "session_enabled": bool(binding["binding_enabled"]),
            "priority": int(binding["priority"]),
        })
        seen.add(lb_id)

    return items


async def load_active_engine_lorebooks(
    conn: aiosqlite.Connection,
    session_id: str,
    *,
    active_character_ids: Sequence[str] = (),
) -> List[Lorebook]:
    summary_items = await list_session_lorebooks(
        conn, session_id, active_character_ids=active_character_ids
    )
    active_ids = [item["id"] for item in summary_items if item.get("session_enabled")]
    books: List[Lorebook] = []
    for lb_id in active_ids:
        detail = await get_lorebook(conn, lb_id)
        if detail is not None:
            books.append(detail_to_engine_lorebook(detail))
    return books


async def load_session_lore_states(conn: aiosqlite.Connection, session_id: str) -> Dict[str, LoreEntryState]:
    cur = await conn.execute(
        "SELECT entry_id, sticky_until_turn, cooldown_until_turn FROM session_lore_state WHERE session_id = ?",
        (session_id,),
    )
    rows = await cur.fetchall()
    await cur.close()
    return {
        str(r["entry_id"]): LoreEntryState(
            sticky_until_turn=int(r["sticky_until_turn"] or 0),
            cooldown_until_turn=int(r["cooldown_until_turn"] or 0),
        )
        for r in rows
    }


async def save_session_lore_states(
    conn: aiosqlite.Connection,
    session_id: str,
    states: Dict[str, LoreEntryState],
    *,
    commit: bool = True,
) -> None:
    await conn.execute("DELETE FROM session_lore_state WHERE session_id = ?", (session_id,))
    if states:
        await conn.executemany(
            "INSERT INTO session_lore_state(session_id, entry_id, sticky_until_turn, cooldown_until_turn) "
            "VALUES (?, ?, ?, ?)",
            [
                (session_id, eid, int(st.sticky_until_turn), int(st.cooldown_until_turn))
                for eid, st in states.items()
            ],
        )
    if commit:
        await conn.commit()


def simulate_lorebook(
    detail: Dict[str, Any],
    *,
    messages: Sequence[Dict[str, Any]],
    current_turn: int = 1,
    seed: int = 42,
    extra_scan_text: str = "",
    user_name: Optional[str] = None,
    char_name: Optional[str] = None,
) -> Dict[str, Any]:
    book = detail_to_engine_lorebook(detail)
    result = evaluate_lorebooks(
        [book],
        messages,
        current_turn=current_turn,
        seed=seed,
        extra_scan_text=extra_scan_text,
        user_name=user_name,
        char_name=char_name,
    )
    return {
        "before_char": result.before_char,
        "after_char": result.after_char,
        "depth_injections": [
            {
                "entry_id": item.entry_id,
                "title": item.title,
                "role": item.role,
                "depth": item.depth,
                "order": item.order,
                "content": item.content,
            }
            for item in result.depth_injections
        ],
        "outlets": result.outlets,
        "trace": result.trace,
    }
