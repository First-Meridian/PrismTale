"""Anthropic messages API (streaming).

Shape differences that matter (ARCHITECTURE §4.3):

* ``system`` is a **top-level field**, never a message -> a pipeline with several
  system blocks can only ever be folded into one string here, which is why the
  capability matrix marks ``system_multiple=False``.
* ``content`` is a block array, not a string.
* usage arrives split: input tokens on ``message_start``, output on ``message_delta``.
"""

from __future__ import annotations

import json
from typing import Any, AsyncIterator, Dict, List, Optional

import httpx

from .base import Capabilities, Event, ProviderError

DEFAULT_BASE_URL = "https://api.anthropic.com/v1"
API_VERSION = "2023-06-01"


def split_system(messages: List[Dict[str, Any]]) -> tuple[str, List[Dict[str, Any]]]:
    """Hoist ``system`` and merge adjacent same-role turns.

    Claude rejects a message list whose roles do not alternate, and an imported
    preset happily ships three ``user`` blocks in a row (many ST pipelines do
    exactly that). Merging keeps the text and the order, so nothing is lost.
    """
    system = "\n\n".join(
        str(m.get("content") or "") for m in messages if m.get("role") == "system"
    ).strip()

    body: List[Dict[str, Any]] = []
    for message in messages:
        if message.get("role") == "system":
            continue
        role = "assistant" if message.get("role") == "assistant" else "user"
        text = str(message.get("content") or "")
        if body and body[-1]["role"] == role:
            body[-1]["content"][0]["text"] += "\n\n" + text
        else:
            body.append({"role": role, "content": [{"type": "text", "text": text}]})
    return system, body


def _error_from(status: int, body: str, secret: str) -> ProviderError:
    message = body or "HTTP %d" % status
    try:
        parsed = json.loads(body)
        message = str((parsed.get("error") or {}).get("message") or message)
    except (json.JSONDecodeError, AttributeError, TypeError):
        pass
    if secret:
        message = message.replace(secret, "sk-***")
    message = message.strip()[:500]
    if status in (401, 403):
        return ProviderError("auth_error", message, retryable=False)
    if status == 429:
        return ProviderError("rate_limit", message, retryable=True)
    if status >= 500:
        return ProviderError("provider_error", message, retryable=True)
    return ProviderError("provider_error", message, retryable=False)


class AnthropicProvider:
    capabilities = Capabilities(stream=True, tools=False, prefill=True, system_multiple=False)

    def __init__(
        self,
        api_key: str,
        base_url: Optional[str] = None,
        headers: Optional[Dict[str, str]] = None,
        client: Optional[httpx.AsyncClient] = None,
    ) -> None:
        self.api_key = api_key
        self.base_url = (base_url or DEFAULT_BASE_URL).rstrip("/")
        self.extra_headers = dict(headers or {})
        self._client = client

    def _headers(self) -> Dict[str, str]:
        headers = {
            "content-type": "application/json",
            "x-api-key": self.api_key,
            "anthropic-version": API_VERSION,
        }
        headers.update(self.extra_headers)
        return headers

    async def stream(
        self,
        *,
        model: str,
        messages: List[Dict[str, Any]],
        params: Optional[Dict[str, Any]] = None,
        cancel: Optional[Any] = None,
        tools: Optional[List[Dict[str, Any]]] = None,
        tool_choice: Optional[Any] = None,
    ) -> AsyncIterator[Event]:
        system, body = split_system(messages)
        payload: Dict[str, Any] = {
            "model": model,
            "messages": body,
            "max_tokens": int((params or {}).get("max_tokens") or 1024),
            "stream": True,
        }
        if system:
            payload["system"] = system
        for key in ("temperature", "top_p", "top_k", "stop"):
            if params and params.get(key) is not None:
                payload[key] = params[key]

        own_client = self._client is None
        client = self._client or httpx.AsyncClient(timeout=httpx.Timeout(60.0, read=300.0), trust_env=False)
        try:
            async with client.stream(
                "POST", "%s/messages" % self.base_url, json=payload, headers=self._headers()
            ) as response:
                if response.status_code >= 400:
                    text = (await response.aread()).decode("utf-8", "replace")
                    raise _error_from(response.status_code, text, self.api_key)

                usage: Dict[str, int] = {}
                async for line in response.aiter_lines():
                    if cancel is not None and cancel.is_set():
                        return
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if not data:
                        continue
                    try:
                        chunk = json.loads(data)
                    except json.JSONDecodeError:
                        continue

                    kind = chunk.get("type")
                    if kind == "message_start":
                        tokens = ((chunk.get("message") or {}).get("usage") or {}).get("input_tokens")
                        if tokens is not None:
                            usage["prompt_tokens"] = int(tokens)
                    elif kind == "content_block_delta":
                        delta = chunk.get("delta") or {}
                        if delta.get("type") == "text_delta" and delta.get("text"):
                            yield Event(type="text", text=str(delta["text"]))
                    elif kind == "message_delta":
                        if str((chunk.get("delta") or {}).get("stop_reason") or "") == "refusal":
                            raise ProviderError(
                                "content_blocked",
                                "Anthropic 拒绝生成（stop_reason=refusal）",
                                retryable=False,
                            )
                        out = (chunk.get("usage") or {}).get("output_tokens")
                        if out is not None:
                            usage["completion_tokens"] = int(out)
                    elif kind == "message_stop":
                        break

                if usage:
                    yield Event(type="usage", usage=usage)
        except httpx.HTTPError as exc:
            raise ProviderError("provider_error", "上游连接失败：%s" % exc, retryable=True) from exc
        finally:
            if own_client:
                await client.aclose()
