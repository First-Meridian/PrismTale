#!/usr/bin/env python3
"""Offline OpenAI-compatible SSE emulator for the M1 acceptance harness.

    python scripts/mock_openai.py --port 8100

    # then point the harness at it (no real key, no spend):
    $env:LOOM_PROVIDER_KEY = "sk-mock-0000000000000000"
    python scripts/acceptance_m1.py --provider-base-url http://127.0.0.1:8100/v1

Behaviour:
  * any Authorization that is not ``Bearer sk-*`` or that contains ``invalid``
    -> 401 with an OpenAI-shaped error body (exercises auth_error mapping);
  * prompts mentioning "1 到 200"/"1 到 300" stream slowly so the stop and
    disconnect checks have a real window to interrupt;
  * everything else streams a dozen fast tokens plus a usage chunk.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SLOW_TOKENS = 200
SLOW_DELAY = 0.04
FAST_TOKENS = 12
FAST_DELAY = 0.0


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"  # close-delimited body: no chunked encoder needed

    def log_message(self, fmt: str, *args) -> None:  # noqa: A003 - stdlib signature
        if self.server.verbose:  # type: ignore[attr-defined]
            sys.stderr.write("[mock] " + fmt % args + "\n")

    # -- helpers ------------------------------------------------------------ #
    def _json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _sse(self, event: dict) -> None:
        self.wfile.write(b"data: " + json.dumps(event).encode() + b"\n\n")
        self.wfile.flush()

    # -- route -------------------------------------------------------------- #
    def do_GET(self) -> None:  # noqa: N802 - stdlib signature
        if not self.path.rstrip("/").endswith("/models"):
            self._json(404, {"error": {"message": "not found: %s" % self.path}})
            return
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer sk-") or "invalid" in auth.lower():
            self._json(401, {"error": {"message": "Incorrect API key provided: sk-***"}})
            return
        self._json(
            200,
            {
                "object": "list",
                "data": [
                    {"id": "mock-small", "object": "model"},
                    {"id": "mock-large", "object": "model"},
                    {"id": "mock-tool", "object": "model"},
                ],
            },
        )

    def do_POST(self) -> None:  # noqa: N802 - stdlib signature
        length = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            request = json.loads(raw or b"{}")
        except json.JSONDecodeError:
            request = {}

        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer sk-") or "invalid" in auth.lower():
            self._json(
                401,
                {
                    "error": {
                        "message": "Incorrect API key provided: sk-***. You can find your API key at ...",
                        "type": "invalid_request_error",
                        "code": "invalid_api_key",
                    }
                },
            )
            return

        text = " ".join(str(m.get("content", "")) for m in request.get("messages") or [])
        slow = "1 到 200" in text or "1 到 300" in text
        count = SLOW_TOKENS if slow else FAST_TOKENS
        delay = SLOW_DELAY if slow else FAST_DELAY

        # tool-channel mode: when the client declared tools and the prompt asks for
        # one, answer with *only* a functionCall (that is what M3 must survive).
        choice = request.get("tool_choice")
        forced = (choice.get("function") or {}).get("name") if isinstance(choice, dict) else None
        wants_tool = bool(request.get("tools")) and (forced == "submit_reply" or "USE_TOOL" in text)

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()

        try:
            if wants_tool:
                tool_name = forced or (request["tools"][0].get("function") or {}).get("name") or "read_buffer"
                args = {"buffer_content": "来自工具参数的正文"}
                if tool_name == "submit_reply":
                    context = next(message for message in request["messages"] if message["role"] == "tool")
                    records = json.loads(context["content"])["messages"]
                    args = {"content": "已收到上下文：" + records[-1]["content"]}
                    if slow:
                        args["content"] = "\n".join(str(index + 1) for index in range(count))
                arguments = json.dumps(args, ensure_ascii=False)
                self._sse(
                    {
                        "choices": [
                            {
                                "index": 0,
                                "delta": {
                                    "tool_calls": [
                                        {
                                            "index": 0,
                                            "id": "call_mock_" + tool_name,
                                            "type": "function",
                                            "function": {"name": tool_name, "arguments": ""},
                                        }
                                    ]
                                },
                                "finish_reason": None,
                            }
                        ]
                    }
                )
                # split the arguments to exercise the fragment accumulation path
                for offset in range(0, len(arguments), 8 if slow else 12):
                    piece = arguments[offset:offset + (8 if slow else 12)]
                    self._sse(
                        {
                            "choices": [
                                {
                                    "index": 0,
                                    "delta": {
                                        "tool_calls": [
                                            {"index": 0, "function": {"arguments": piece}}
                                        ]
                                    },
                                    "finish_reason": None,
                                }
                            ]
                        }
                    )
                    if delay:
                        time.sleep(delay)
                self._sse(
                    {"choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]}
                )
                self._sse(
                    {
                        "choices": [],
                        "usage": {"prompt_tokens": 9, "completion_tokens": 5},
                    }
                )
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()
                return

            for index in range(count):
                if slow:
                    # spread the numbers out so every chunk is distinct
                    piece = "%d\n" % (index + 1)
                else:
                    piece = "ok%d" % (index + 1)
                self._sse(
                    {
                        "id": "chatcmpl-mock",
                        "object": "chat.completion.chunk",
                        "choices": [{"index": 0, "delta": {"content": piece}, "finish_reason": None}],
                    }
                )
                if delay:
                    time.sleep(delay)
            self._sse(
                {
                    "id": "chatcmpl-mock",
                    "object": "chat.completion.chunk",
                    "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                }
            )
            self._sse(
                {
                    "id": "chatcmpl-mock",
                    "object": "chat.completion.chunk",
                    "choices": [],
                    "usage": {"prompt_tokens": 11, "completion_tokens": count},
                }
            )
            self.wfile.write(b"data: [DONE]\n\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            # client hung up: this is exactly the case the disconnect check builds
            pass


def main() -> int:
    parser = argparse.ArgumentParser(description="mock OpenAI streaming endpoint")
    parser.add_argument("--port", type=int, default=8100)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.verbose = args.verbose  # type: ignore[attr-defined]
    print("mock openai listening on http://%s:%d/v1 (stream)" % (args.host, args.port))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
