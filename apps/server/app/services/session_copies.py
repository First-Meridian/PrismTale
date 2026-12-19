"""Independent conversation snapshots, cut at a logical turn rather than insert time."""
from __future__ import annotations

import json

from fastapi import HTTPException

from ..db import store
from . import runs


async def copy_revisions(conn, message_ids: dict[str, str]) -> None:
    await conn.execute(
        "INSERT INTO document_message_revisions(message_id,revision,content,created_at) "
        "SELECT j.value,r.revision,r.content,r.created_at FROM json_each(?) j "
        "JOIN document_message_revisions r ON r.message_id=j.key",
        (json.dumps(message_ids),),
    )


async def copy_session(conn, session_id: str, *, title: str | None = None, message_id: str | None = None) -> dict:
    """Caller owns one IMMEDIATE transaction; no partial copy can be committed."""
    source = await store.get_session(conn, session_id)
    if source is None:
        raise HTTPException(404, "会话不存在")
    await runs.require_idle(conn, session_id)
    rows = await store.list_messages(conn, session_id, include_superseded=True)
    params = json.loads(source.get("params_json") or "{}")
    parent_id = None
    if message_id is not None:
        target = await store.get_message(conn, message_id, document_content=True)
        if not target or target["session_id"] != session_id:
            raise HTTPException(404, "分支起点不属于当前会话")
        meta = json.loads(target.get("meta_json") or "{}")
        if (target["role"] != "assistant" or not target["content"].strip()
                or meta.get("status", "cancelled" if meta.get("cancelled") else "done") != "done"):
            raise HTTPException(400, "请从一条已完成且有正文的助手回复开启分支")
        users = {row["id"]: row["seq"] for row in rows if row["role"] == "user"}
        parent_id = target.get("reply_to_id")
        if parent_id not in users:
            raise HTTPException(400, "这条回复缺少关联的用户消息，无法确定分支位置")
        cutoff = users[parent_id]
        rows = [row for row in rows if row["id"] in (parent_id, message_id)
                or users.get(row.get("reply_to_id"), row["seq"]) < cutoff]
        if params.get("context"):
            params["context"].update(summary="", summary_through_seq=0)

    kind = "branch" if message_id is not None else "copy"
    source_title = source["title"] or "新会话"
    params["fork_origin"] = {"kind": kind, "source_session_id": session_id,
                             "source_title": source_title, "source_message_id": message_id}
    suffix = " · 分支" if kind == "branch" else " · 副本"
    new_title = title if title is not None else source_title[:200 - len(suffix)] + suffix
    new_id, stamp = store.new_id("sess"), store.now()
    await conn.execute(
        "INSERT INTO sessions(id,profile_id,provider_id,model_name,title,params_json,preset_snapshot_json,"
        "preset_frozen_json,preset_synced_json,preset_freeze_error,created_at,updated_at,document_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0)",
        (new_id, source["profile_id"], source["provider_id"], source["model_name"], new_title,
         json.dumps(params, ensure_ascii=False), source["preset_snapshot_json"], source["preset_frozen_json"],
         source.get("preset_synced_json"), source["preset_freeze_error"], stamp, stamp),
    )
    message_ids = {row["id"]: store.new_id("msg") for row in rows}
    copies = []
    for row in rows:
        meta = json.loads(row.get("meta_json") or "{}")
        for key in ("run_id", "submit_call_id"):
            meta.pop(key, None)
        if isinstance(meta.get("guidance"), dict):
            base_id = meta["guidance"].get("based_on_message_id")
            if base_id in message_ids:
                meta["guidance"] = {**meta["guidance"], "based_on_message_id": message_ids[base_id]}
        at_branch = message_id is not None and row["id"] in (parent_id, message_id)
        if row["id"] == message_id:
            meta.pop("superseded_at", None)
        copies.append((message_ids[row["id"]], new_id, row["seq"], row["role"], row["content"],
                       json.dumps(meta, ensure_ascii=False), row["created_at"],
                       1 if at_branch else row["selected"], 0 if at_branch else row["excluded"]))
    # Populate all IDs before restoring links, including regenerated versions.
    await conn.executemany(
        "INSERT INTO messages(id,session_id,seq,role,content,meta_json,created_at,selected,excluded) "
        "VALUES (?,?,?,?,?,?,?,?,?)", copies,
    )
    await conn.executemany("UPDATE messages SET reply_to_id=? WHERE id=?", [
        (message_ids[row["reply_to_id"]], message_ids[row["id"]])
        for row in rows if row.get("reply_to_id") in message_ids
    ])
    await copy_revisions(conn, message_ids)
    await conn.execute(
        "INSERT OR IGNORE INTO session_lorebooks(session_id, lorebook_id, enabled, priority) "
        "SELECT ?, lorebook_id, enabled, priority FROM session_lorebooks WHERE session_id = ?",
        (new_id, session_id),
    )
    if message_id is None:
        await conn.execute(
            "INSERT OR IGNORE INTO session_lore_state(session_id, entry_id, sticky_until_turn, cooldown_until_turn) "
            "SELECT ?, entry_id, sticky_until_turn, cooldown_until_turn FROM session_lore_state WHERE session_id = ?",
            (new_id, session_id),
        )
        await conn.execute(
            "INSERT OR IGNORE INTO session_variables(session_id, scope, message_id, vars_json, updated_at) "
            "SELECT ?, 'chat', '', vars_json, updated_at FROM session_variables WHERE session_id = ? AND scope = 'chat' AND message_id = ''",
            (new_id, session_id),
        )
    else:
        # On branch, restore chat-level variables from the branch message snapshot if available
        cur_snap = await conn.execute(
            "SELECT vars_json, updated_at FROM session_variables WHERE session_id = ? AND scope = 'message' AND message_id = ?",
            (session_id, message_id),
        )
        snap_row = await cur_snap.fetchone()
        await cur_snap.close()
        if snap_row is not None:
            await conn.execute(
                "INSERT OR REPLACE INTO session_variables(session_id, scope, message_id, vars_json, updated_at) "
                "VALUES (?, 'chat', '', ?, ?)",
                (new_id, snap_row["vars_json"], stamp),
            )
    await conn.execute(
        "INSERT OR IGNORE INTO session_variables(session_id, scope, message_id, vars_json, updated_at) "
        "SELECT ?, 'message', j.value, sv.vars_json, sv.updated_at FROM json_each(?) j "
        "JOIN session_variables sv ON sv.session_id = ? AND sv.scope = 'message' AND sv.message_id = j.key",
        (new_id, json.dumps(message_ids), session_id),
    )
    return await store.get_session(conn, new_id)
