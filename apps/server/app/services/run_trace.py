"""Reconstruct execution details from immutable messages and revision snapshots."""
from __future__ import annotations

import json

from fastapi import HTTPException

from ..db import documents
from . import tool_chat
from .reply_normalization import NORMALIZATION_VERSION, apply_reply_compatibility

PREVIEW_CHARS = 4000


def text_preview(text: str) -> dict:
    return {"output": text[:PREVIEW_CHARS], "output_truncated": len(text) > PREVIEW_CHARS}


def arguments_preview(arguments: dict) -> dict:
    encoded = json.dumps(arguments, ensure_ascii=False)
    if len(encoded) <= PREVIEW_CHARS:
        return {"args": arguments, "args_truncated": False}
    return {"args_preview": encoded[:PREVIEW_CHARS], "args_truncated": True}


async def document_records(conn, session_id: str, ids: list[str], revisions: dict | None = None,
                           normalization_version: int | None = None) -> list[dict]:
    cursor = await conn.execute(
        "SELECT m.* FROM json_each(?) j JOIN messages m ON m.id=j.value AND m.session_id=? ORDER BY CAST(j.key AS INTEGER)",
        (json.dumps(ids), session_id),
    )
    rows = await documents.hydrate(conn, await cursor.fetchall())
    if revisions:
        await documents.apply_revisions(conn, rows, revisions)
    if normalization_version == NORMALIZATION_VERSION:
        apply_reply_compatibility(rows)
    return [json.loads(documents.line(row["id"], row["role"], row["content"], row.get("reply_to_id"))) for row in rows]


async def event_detail(conn, session_id: str, run_id: str, event_id: int) -> dict:
    cursor = await conn.execute(
        "SELECT e.* FROM chat_run_events e JOIN chat_runs r ON r.id=e.run_id "
        "WHERE r.session_id=? AND e.run_id=? AND e.id=? AND e.event NOT IN ('delta','document_delta','reply_delta')",
        (session_id, run_id, event_id),
    )
    row = await cursor.fetchone()
    if not row:
        raise HTTPException(404, "过程记录不存在")
    data = json.loads(row["data_json"])
    if row["event"] == "context_prepared":
        records = await document_records(conn, session_id, data["message_ids"], data.get("message_revisions"),
                                         data.get("newline_normalization_version"))
        if data.get("stripped_assistant_ui_tags"):
            trace_postprocess = data.get("postprocess")
            records = [
                {**record, "content": tool_chat.strip_assistant_ui_tags(record["content"], postprocess=trace_postprocess)}
                if record.get("role") == "assistant"
                else record
                for record in records
            ]
        retained = {record["id"] for record in records}
        missing = [ident for ident in data["message_ids"] if ident not in retained]
        if missing:
            data["deleted_message_ids"] = missing
        data["output"] = json.dumps({**({"summary": data["summary"]} if data.get("summary") else {}),
                                    "messages": records}, ensure_ascii=False, separators=(",", ":"))
        data["output_truncated"] = False
    if row["event"] == "tool_result" and "message_ids" in data:
        records = await document_records(conn, session_id, data["message_ids"], data.get("message_revisions"))
        retained = {record["id"] for record in records}
        missing = [ident for ident in data["message_ids"] if ident not in retained]
        if missing:
            data["deleted_message_ids"] = missing
        data["output"] = "".join(json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n" for item in records)
        data["output_truncated"] = False
    if row["event"] == "tool_call" and data.get("name") in ("submit_reply", "append_reply"):
        result = await conn.execute(
            "SELECT data_json FROM chat_run_events WHERE run_id=? AND id>? AND event='tool_result' "
            "AND json_extract(data_json,'$.id')=? ORDER BY id LIMIT 1", (run_id, event_id, data.get("id")),
        )
        saved = await result.fetchone()
        reply_id = json.loads(saved["data_json"]).get("message_id") if saved else None
        if reply_id:
            records = await document_records(conn, session_id, [reply_id])
            if records:
                data["args"] = {"content": records[0]["content"]}
                data["args_truncated"] = False
                data.pop("args_preview", None)
    return {"id": row["id"], "event": row["event"], "created_at": row["created_at"], "data": data}
