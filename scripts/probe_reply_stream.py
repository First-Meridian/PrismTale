"""Probe the last used OpenAI-compatible connection with fixed, non-chat content.

Print timings and lengths only. Never persist a conversation, response body,
connection URL or credential. Each invocation makes one bounded model request.
"""
import argparse
import asyncio
import json
import sqlite3
import time

import httpx

from loom_server.db.session import db_path
from loom_server.security import crypto
from loom_server.services.reply_preview import ReplyPreview
from loom_server.services.tool_chat import BINDINGS
from loom_server.services.tools import tool_schemas


async def probe(protocol):
    with sqlite3.connect(db_path().as_uri() + "?mode=ro", uri=True) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT p.*,l.model_name FROM request_logs l JOIN providers p ON p.id=l.provider_id "
            "WHERE p.enabled=1 ORDER BY l.rowid DESC LIMIT 1"
        ).fetchone()
    if row is None or row["kind"] != "openai":
        raise RuntimeError("The last used connection is not OpenAI-compatible")
    key = crypto.decrypt(row["api_key_enc"]) if row["api_key_enc"] else ""
    prompt = "Write 20 numbered short sentences about trees. Use one sentence per line."
    if protocol == "native":
        prompt += " Submit the entire answer by calling submit_reply once."
    else:
        prompt += (' Reply only with a ```tool code fence containing JSON: '
                   '{"name":"submit_reply","args":{"content":"your full answer"}}.')
    payload = {"model": row["model_name"], "messages": [{"role": "user", "content": prompt}],
               "stream": True, "stream_options": {"include_usage": True}, "max_tokens": 1024}
    if protocol == "native":
        payload.update(tools=tool_schemas(BINDINGS),
                       tool_choice={"type": "function", "function": {"name": "submit_reply"}})
    headers = {"Authorization": "Bearer " + key, "Content-Type": "application/json"}
    headers.update(json.loads(row["headers_json"] or "{}"))
    base = (row["base_url"] or "https://api.openai.com/v1").rstrip("/")
    started = time.monotonic()
    preview = ReplyPreview(protocol == "simulated")
    counts = {"sse_events": 0, "text_chunks": 0, "argument_chunks": 0, "preview_chunks": 0}
    times = {"first_text_ms": None, "first_arguments_ms": None, "last_arguments_ms": None, "first_preview_ms": None}
    print(json.dumps({"protocol": protocol, "model": row["model_name"], "started": True}), flush=True)
    async with httpx.AsyncClient(timeout=httpx.Timeout(30, read=120), trust_env=False) as client:
        async with client.stream("POST", base + "/chat/completions", json=payload, headers=headers) as response:
            if response.status_code >= 400:
                print(json.dumps({"status": response.status_code}), flush=True)
                return
            print(json.dumps({"headers_ms": round((time.monotonic() - started) * 1000),
                              "content_type": response.headers.get("content-type")}), flush=True)
            async for line in response.aiter_lines():
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    event = json.loads(data)
                except ValueError:
                    continue
                counts["sse_events"] += 1
                at = round((time.monotonic() - started) * 1000)
                for choice in event.get("choices") or []:
                    delta = choice.get("delta") or choice.get("message") or {}
                    content = delta.get("content")
                    if isinstance(content, str) and content:
                        counts["text_chunks"] += 1
                        if times["first_text_ms"] is None:
                            times["first_text_ms"] = at
                        if protocol == "simulated" and preview.feed(content):
                            counts["preview_chunks"] += 1
                            if times["first_preview_ms"] is None:
                                times["first_preview_ms"] = at
                    for call in delta.get("tool_calls") or []:
                        function = call.get("function") or {}
                        arguments = function.get("arguments")
                        if isinstance(arguments, str) and arguments:
                            counts["argument_chunks"] += 1
                            if times["first_arguments_ms"] is None:
                                times["first_arguments_ms"] = at
                            times["last_arguments_ms"] = at
                            decoded = preview.feed(arguments) if protocol == "native" else ""
                            if decoded:
                                counts["preview_chunks"] += 1
                                if times["first_preview_ms"] is None:
                                    times["first_preview_ms"] = at
                            print(json.dumps({"at_ms": at, "argument_chars": len(arguments),
                                              "name_present": bool(function.get("name")),
                                              "preview_chars": len(decoded)}), flush=True)
                    if choice.get("finish_reason"):
                        print(json.dumps({"finish_reason": choice["finish_reason"], "at_ms": at}), flush=True)
    print(json.dumps({**counts, **times, "total_ms": round((time.monotonic() - started) * 1000)}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--protocol", choices=("native", "simulated"), default="native")
    args = parser.parse_args()
    try:
        asyncio.run(asyncio.wait_for(probe(args.protocol), timeout=180))
    except Exception as exc:
        print(json.dumps({"error_type": type(exc).__name__}), flush=True)
        raise SystemExit(1) from None
