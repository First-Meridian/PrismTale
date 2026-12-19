"""Context selection and explicitly approximate token budgets."""
from __future__ import annotations

import json
import math
from typing import Any, Dict, List

from pydantic import BaseModel, Field

from ..db import store
from ..providers.base import ProviderError


class ContextSettings(BaseModel):
    max_turns: int | None = Field(default=None, ge=1, le=10000)
    context_window: int | None = Field(default=None, ge=128, le=10000000)
    output_reserve: int | None = Field(default=None, ge=1, le=1000000)
    summary: str = Field(default="", max_length=100000)
    summary_through_seq: int = Field(default=0, ge=0)


def estimate_tokens(text: str) -> int:
    # Conservative for mixed Chinese/English; this is not a model tokenizer.
    ascii_chars = sum(ord(char) < 128 for char in text)
    return math.ceil(ascii_chars / 3 + (len(text) - ascii_chars) * 1.5)


async def turn_history(conn, session_id: str, user_message_id: str | None,
                       context: ContextSettings, preview_text: str = "", *, document_content: bool = False) -> tuple[list, ContextSettings]:
    rows = await store.list_messages(conn, session_id, document_content=document_content)
    if user_message_id:
        user_seqs = {row["id"]: row["seq"] for row in rows if row["role"] == "user"}
        through = user_seqs.get(user_message_id)
        if through is None:
            raise ProviderError("invalid_message", "找不到本轮用户消息")
        rows = [row for row in rows if user_seqs.get(row.get("reply_to_id"), row["seq"]) <= through
                and row.get("reply_to_id") != user_message_id]
        for row in rows:
            if row["id"] == user_message_id:
                row["excluded"] = 0
        if through <= context.summary_through_seq:
            context = context.model_copy(update={"summary": "", "summary_through_seq": 0})
    if preview_text:
        rows.append({"id": "preview-input", "seq": await store.next_seq(conn, session_id),
                     "role": "user", "content": preview_text})
    return select_history(rows, context), context


def select_history(rows: List[Dict[str, Any]], config: ContextSettings) -> List[Dict[str, Any]]:
    excluded_users = {row["id"] for row in rows if row["role"] == "user" and row.get("excluded")}
    eligible = []
    for row in rows:
        meta = json.loads(row.get("meta_json") or "{}")
        if row.get("excluded") or row.get("reply_to_id") in excluded_users:
            continue
        if row["role"] == "assistant" and meta.get("status", "done") in ("error", "blocked", "interrupted", "cancelled"):
            continue
        if not row["content"]:
            continue
        eligible.append(row)
    user_seq = {row["id"]: row["seq"] for row in rows if row["role"] == "user"}
    if config.summary and config.summary_through_seq:
        eligible = [row for row in eligible if user_seq.get(row.get("reply_to_id"), row["seq"]) > config.summary_through_seq]
    users = [row for row in eligible if row["role"] == "user"]
    if config.max_turns and len(users) > config.max_turns:
        keep = {row["id"] for row in users[-config.max_turns:]}
        eligible = [row for row in eligible if row["id"] in keep or row.get("reply_to_id") in keep]
    return eligible


def budget(messages: list, tools: Any, config: ContextSettings, params: dict) -> dict:
    estimated = sum(estimate_tokens(str(message.get("content") or "")) + 8 for message in messages)
    estimated += sum(estimate_tokens(json.dumps(message["tool_calls"], ensure_ascii=False))
                     for message in messages if message.get("tool_calls"))
    if tools:
        estimated += estimate_tokens(json.dumps(tools, ensure_ascii=False))
    reserve = config.output_reserve or params.get("max_tokens") or 4096
    return {"input_tokens_estimate": estimated, "output_reserve": reserve,
            "context_window": config.context_window,
            "exceeds_limit": bool(config.context_window and estimated + reserve > config.context_window),
            "message_count": len(messages)}
