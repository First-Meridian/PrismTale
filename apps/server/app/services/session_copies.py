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
        if isinstance(params.get("context"), dict):
            ctx = params["context"]
            through = int(ctx.get("summary_through_seq") or 0)
            if through >= cutoff:
                ctx.update(summary="", summary_through_seq=0)
            raw_hist = ctx.get("summary_history")
            if isinstance(raw_hist, list):
                ctx["summary_history"] = [
                    item for item in raw_hist
                    if isinstance(item, dict) and 0 < int(item.get("summary_through_seq") or 0) < cutoff
                ]
            raw_chunks = ctx.get("summary_chunks")
            if isinstance(raw_chunks, list):
                ctx["summary_chunks"] = [
                    item for item in raw_chunks
                    if isinstance(item, dict) and 0 < int(item.get("to_seq") or 0) < cutoff
                ]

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
    # Clone session-owned memory lorebook independently so copy/branch never share or leak future memory entries.
    source_mem_lb_id = (
        str(params["context"].get("summary_memory_lorebook_id") or "").strip()
        if isinstance(params.get("context"), dict)
        else ""
    )
    cloned_mem_lb_id: str | None = None
    if source_mem_lb_id:
        cur_lb = await conn.execute(
            "SELECT * FROM lorebooks WHERE id = ? AND scope = 'session' AND owner_id = ?",
            (source_mem_lb_id, session_id),
        )
        src_lb = await cur_lb.fetchone()
        await cur_lb.close()
        if src_lb is not None:
            cur_entries = await conn.execute(
                "SELECT * FROM lorebook_entries WHERE lorebook_id = ? ORDER BY sort_order ASC, uid ASC, id ASC",
                (source_mem_lb_id,),
            )
            src_entries = [dict(r) for r in await cur_entries.fetchall()]
            await cur_entries.close()
            if message_id is not None:
                kept_entry_ids = {
                    str(eid)
                    for ch in (params["context"].get("summary_chunks") or [])
                    if isinstance(ch, dict)
                    for eid in (ch.get("lore_entry_ids") or [])
                }
                src_entries = [e for e in src_entries if e["id"] in kept_entry_ids]
            if src_entries or message_id is None:
                cloned_mem_lb_id = store.new_id("lore")
                await conn.execute(
                    "INSERT INTO lorebooks(id, name, description, scope, owner_id, enabled, config_json, created_at, updated_at) "
                    "VALUES (?, ?, ?, 'session', ?, ?, ?, ?, ?)",
                    (
                        cloned_mem_lb_id,
                        f"记忆书 · {new_title[:160]}",
                        src_lb["description"],
                        new_id,
                        src_lb["enabled"],
                        src_lb["config_json"],
                        stamp,
                        stamp,
                    ),
                )
                entry_id_map: dict[str, str] = {}
                for erow in src_entries:
                    new_eid = store.new_id("le")
                    entry_id_map[erow["id"]] = new_eid
                    await conn.execute(
                        "INSERT INTO lorebook_entries(id, lorebook_id, uid, comment, content, keys_json, "
                        "secondary_keys_json, options_json, enabled, sort_order) VALUES (?,?,?,?,?,?,?,?,?,?)",
                        (
                            new_eid,
                            cloned_mem_lb_id,
                            erow["uid"],
                            erow["comment"],
                            erow["content"],
                            erow["keys_json"],
                            erow["secondary_keys_json"],
                            erow["options_json"],
                            erow["enabled"],
                            erow["sort_order"],
                        ),
                    )
                for ch in (params["context"].get("summary_chunks") or []):
                    if isinstance(ch, dict) and isinstance(ch.get("lore_entry_ids"), list):
                        ch["lore_entry_ids"] = [entry_id_map[eid] for eid in ch["lore_entry_ids"] if eid in entry_id_map]
                params["context"]["summary_memory_lorebook_id"] = cloned_mem_lb_id
            else:
                params["context"]["summary_memory_lorebook_id"] = None
            await conn.execute(
                "UPDATE sessions SET params_json = ? WHERE id = ?",
                (json.dumps(params, ensure_ascii=False), new_id),
            )

    await conn.execute(
        "INSERT OR IGNORE INTO session_lorebooks(session_id, lorebook_id, enabled, priority) "
        "SELECT ?, lorebook_id, enabled, priority FROM session_lorebooks WHERE session_id = ? AND lorebook_id != ?",
        (new_id, session_id, source_mem_lb_id),
    )
    if cloned_mem_lb_id:
        cur_bind = await conn.execute(
            "SELECT enabled, priority FROM session_lorebooks WHERE session_id = ? AND lorebook_id = ?",
            (session_id, source_mem_lb_id),
        )
        bind_row = await cur_bind.fetchone()
        await cur_bind.close()
        await conn.execute(
            "INSERT OR IGNORE INTO session_lorebooks(session_id, lorebook_id, enabled, priority) VALUES (?, ?, ?, ?)",
            (new_id, cloned_mem_lb_id, int(bind_row["enabled"]) if bind_row else 1, int(bind_row["priority"]) if bind_row else 80),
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
