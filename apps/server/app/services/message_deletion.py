"""Delete a message/version and its owned records in one transaction."""
from __future__ import annotations

import json

from fastapi import HTTPException

from ..db import store
from . import runs


async def detach_legacy_document(conn, session_id: str) -> None:
    cursor = await conn.execute("SELECT 1 FROM session_documents WHERE session_id=?", (session_id,))
    if not await cursor.fetchone():
        return
    # Removing the old blob also removes deleted bodies; remaining messages keep
    # their exact original text so historical event offsets still replay correctly.
    rows = await store.list_messages(conn, session_id, include_superseded=True)
    await conn.executemany("UPDATE messages SET content=?,document_offset=NULL,document_length=NULL WHERE id=?",
                           [(row["content"], row["id"]) for row in rows])
    await conn.execute("DELETE FROM session_documents WHERE session_id=?", (session_id,))


async def delete_message(conn, session_id: str, message_id: str) -> dict:
    """Caller owns BEGIN IMMEDIATE and commits only after all cleanup succeeds."""
    session = await store.get_session(conn, session_id)
    if not session:
        raise HTTPException(404, "会话不存在")
    await runs.require_idle(conn, session_id)
    target = await store.get_message(conn, message_id)
    if not target or target["session_id"] != session_id:
        raise HTTPException(404, "消息不存在")
    cursor = await conn.execute(
        "WITH RECURSIVE removed(id) AS (SELECT id FROM messages WHERE id=? AND session_id=? "
        "UNION SELECT m.id FROM messages m JOIN removed d ON m.reply_to_id=d.id WHERE m.session_id=?) "
        "SELECT id FROM removed", (message_id, session_id, session_id),
    )
    deleted_ids = [row[0] for row in await cursor.fetchall()]
    encoded = json.dumps(deleted_ids)
    cursor = await conn.execute(
        "SELECT id FROM chat_runs WHERE session_id=? AND (user_message_id IN (SELECT value FROM json_each(?)) "
        "OR message_id IN (SELECT value FROM json_each(?)) "
        "OR (message_id IS NULL AND json_extract(body_json,'$.message_id') IN (SELECT value FROM json_each(?))))",
        (session_id, encoded, encoded, encoded),
    )
    deleted_runs = [row[0] for row in await cursor.fetchall()]
    run_ids = json.dumps(deleted_runs)
    await conn.execute(
        "DELETE FROM request_logs WHERE session_id=? AND (json_extract(response_json,'$.message_id') IN (SELECT value FROM json_each(?)) "
        "OR json_extract(request_json,'$.user_message_id') IN (SELECT value FROM json_each(?)) "
        "OR id IN (SELECT json_extract(data_json,'$.log_id') FROM chat_run_events "
        "WHERE run_id IN (SELECT value FROM json_each(?)) AND event='meta'))",
        (session_id, encoded, encoded, run_ids),
    )
    await conn.execute("DELETE FROM chat_runs WHERE id IN (SELECT value FROM json_each(?))", (run_ids,))
    await detach_legacy_document(conn, session_id)
    await conn.execute("UPDATE messages SET reply_to_id=NULL WHERE id IN (SELECT value FROM json_each(?))", (encoded,))
    await conn.execute(
        "DELETE FROM session_variables WHERE session_id=? AND scope='message' AND message_id IN (SELECT value FROM json_each(?))",
        (session_id, encoded),
    )
    await conn.execute("DELETE FROM messages WHERE id IN (SELECT value FROM json_each(?))", (encoded,))

    selected_id = None
    parent_id = target.get("reply_to_id")
    if target["role"] == "assistant" and target["selected"] and parent_id not in deleted_ids:
        remaining = await store.list_messages(conn, session_id, include_superseded=True, document_content=True)
        candidates = [row for row in remaining if row["role"] == "assistant" and row["reply_to_id"] == parent_id
                      and parent_id and row["content"].strip() and not row["excluded"]
                      and json.loads(row.get("meta_json") or "{}").get("status", "done") == "done"
                      and not json.loads(row.get("meta_json") or "{}").get("cancelled")]
        await conn.execute("UPDATE messages SET selected=0 WHERE reply_to_id=?", (parent_id,))
        if candidates:
            selected_id = max(candidates, key=lambda row: row["seq"])["id"]
            await conn.execute("UPDATE messages SET selected=1 WHERE id=?", (selected_id,))
    params = json.loads(session.get("params_json") or "{}")
    if params.get("context"):
        params["context"].update(summary="", summary_through_seq=0)
        await conn.execute("UPDATE sessions SET params_json=? WHERE id=?", (json.dumps(params, ensure_ascii=False), session_id))
    await store.touch_session(conn, session_id)
    return {"deleted_message_ids": deleted_ids, "deleted_run_ids": deleted_runs, "selected_message_id": selected_id}


async def clear_session_messages(conn, session_id: str) -> dict:
    """Clear all messages, runs, logs, and history summary in a session while keeping its preset and settings."""
    session = await store.get_session(conn, session_id)
    if not session:
        raise HTTPException(404, "会话不存在")
    await runs.require_idle(conn, session_id)

    cur_msgs = await conn.execute("SELECT COUNT(*) FROM messages WHERE session_id=?", (session_id,))
    deleted_messages = int((await cur_msgs.fetchone())[0])
    await cur_msgs.close()

    cur_runs = await conn.execute("SELECT COUNT(*) FROM chat_runs WHERE session_id=?", (session_id,))
    deleted_runs = int((await cur_runs.fetchone())[0])
    await cur_runs.close()

    await conn.execute("DELETE FROM request_logs WHERE session_id=?", (session_id,))
    await conn.execute("DELETE FROM chat_runs WHERE session_id=?", (session_id,))
    await conn.execute("DELETE FROM session_documents WHERE session_id=?", (session_id,))
    await conn.execute("DELETE FROM session_lore_state WHERE session_id=?", (session_id,))
    await conn.execute("DELETE FROM session_variables WHERE session_id=?", (session_id,))
    await conn.execute(
        "DELETE FROM document_message_revisions WHERE message_id IN (SELECT id FROM messages WHERE session_id=?)",
        (session_id,),
    )
    await conn.execute("UPDATE messages SET reply_to_id=NULL WHERE session_id=?", (session_id,))
    await conn.execute("DELETE FROM messages WHERE session_id=?", (session_id,))

    params = json.loads(session.get("params_json") or "{}")
    if params.get("context"):
        params["context"].update(summary="", summary_through_seq=0)
        await conn.execute(
            "UPDATE sessions SET params_json=? WHERE id=?",
            (json.dumps(params, ensure_ascii=False), session_id),
        )
    await store.touch_session(conn, session_id)
    return {"deleted_messages": deleted_messages, "deleted_runs": deleted_runs}
