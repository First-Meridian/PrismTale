"""Anthropic messages API (streaming + non-streaming, native tools & thinking)."""

from __future__ import annotations

import json
from typing import Any, AsyncIterator, Dict, List, Optional

import httpx

from .base import Capabilities, Event, ProviderError, ToolCall, ToolCallDelta, make_http_client

DEFAULT_BASE_URL = "https://api.anthropic.com/v1"
API_VERSION = "2023-06-01"


def _merge_anthropic_blocks(target: List[Dict[str, Any]], incoming: List[Dict[str, Any]]) -> None:
    """Append content blocks, joining adjacent plain-text blocks with ``\\n\\n``."""
    for block in incoming:
        if (
            target
            and target[-1].get("type") == "text"
            and block.get("type") == "text"
        ):
            target[-1]["text"] = target[-1]["text"] + "\n\n" + block["text"]
        else:
            target.append(block)


def split_system(messages: List[Dict[str, Any]]) -> tuple[str, List[Dict[str, Any]]]:
    """Hoist ``system`` and translate OpenAI tool/text turns into Anthropic messages."""
    system = "\n\n".join(
        str(m.get("content") or "") for m in messages if m.get("role") == "system"
    ).strip()

    body: List[Dict[str, Any]] = []
    for message in messages:
        raw_role = message.get("role")
        if raw_role == "system":
            continue
        if raw_role == "tool":
            role = "user"
            blocks: List[Dict[str, Any]] = [
                {
                    "type": "tool_result",
                    "tool_use_id": str(message.get("tool_call_id") or "tool_call"),
                    "content": str(message.get("content") or ""),
                }
            ]
        elif raw_role == "assistant" and message.get("tool_calls"):
            role = "assistant"
            blocks = []
            text = str(message.get("content") or "")
            if text:
                blocks.append({"type": "text", "text": text})
            for idx, tc in enumerate(message.get("tool_calls") or []):
                fn = tc.get("function") or {}
                raw_args = fn.get("arguments")
                try:
                    parsed_input = json.loads(raw_args) if isinstance(raw_args, str) else (raw_args or {})
                    if not isinstance(parsed_input, dict):
                        parsed_input = {}
                except (ValueError, TypeError):
                    parsed_input = {}
                blocks.append(
                    {
                        "type": "tool_use",
                        "id": str(tc.get("id") or "toolu_%d" % idx),
                        "name": str(fn.get("name") or ""),
                        "input": parsed_input,
                    }
                )
        else:
            role = "assistant" if raw_role == "assistant" else "user"
            blocks = [{"type": "text", "text": str(message.get("content") or "")}]

        if body and body[-1]["role"] == role:
            _merge_anthropic_blocks(body[-1]["content"], blocks)
        else:
            body.append({"role": role, "content": blocks})
    return system, body


def _anthropic_tools(tools: Optional[List[Dict[str, Any]]]) -> List[Dict[str, Any]]:
    converted: List[Dict[str, Any]] = []
    for item in tools or []:
        if item.get("type") == "function" and isinstance(item.get("function"), dict):
            fn = item["function"]
            converted.append(
                {
                    "name": str(fn.get("name") or ""),
                    "description": str(fn.get("description") or ""),
                    "input_schema": fn.get("parameters") or {"type": "object", "properties": {}},
                }
            )
    return converted


def _anthropic_tool_choice(tool_choice: Any) -> Optional[Dict[str, Any]]:
    if not tool_choice:
        return None
    if isinstance(tool_choice, str):
        if tool_choice == "auto":
            return {"type": "auto"}
        if tool_choice == "required":
            return {"type": "any"}
        return None
    if isinstance(tool_choice, dict) and tool_choice.get("type") == "function":
        name = (tool_choice.get("function") or {}).get("name")
        if name:
            return {"type": "tool", "name": str(name)}
    return None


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
    capabilities = Capabilities(
        stream=True, tools=True, parallel_tools=True, prefill=True, system_multiple=False, reasoning=True
    )

    def __init__(
        self,
        api_key: str,
        base_url: Optional[str] = None,
        headers: Optional[Dict[str, str]] = None,
        client: Optional[httpx.AsyncClient] = None,
        proxy_url: Optional[str] = None,
        use_system_proxy: bool = False,
    ) -> None:
        self.api_key = api_key
        self.base_url = (base_url or DEFAULT_BASE_URL).rstrip("/")
        self.extra_headers = dict(headers or {})
        self._client = client
        self.proxy_url = proxy_url
        self.use_system_proxy = bool(use_system_proxy)

    def _headers(self) -> Dict[str, str]:
        headers = {
            "content-type": "application/json",
            "x-api-key": self.api_key,
            "anthropic-version": API_VERSION,
        }
        headers.update(self.extra_headers)
        return headers

    def _build_payload(
        self,
        *,
        model: str,
        messages: List[Dict[str, Any]],
        params: Optional[Dict[str, Any]],
        tools: Optional[List[Dict[str, Any]]],
        tool_choice: Optional[Any],
        stream: bool,
    ) -> Dict[str, Any]:
        system, body = split_system(messages)
        max_tokens = int((params or {}).get("max_tokens") or 4096)
        payload: Dict[str, Any] = {
            "model": model,
            "messages": body,
            "max_tokens": max_tokens,
            "stream": bool(stream),
        }
        if system:
            payload["system"] = system
        for key in ("temperature", "top_p", "top_k"):
            if params and params.get(key) is not None:
                payload[key] = params[key]
        stop = (params or {}).get("stop")
        if stop is not None:
            if isinstance(stop, str) and stop:
                payload["stop_sequences"] = [stop]
            elif isinstance(stop, list) and stop:
                payload["stop_sequences"] = [str(item) for item in stop if str(item)]
        converted_tools = _anthropic_tools(tools)
        if converted_tools:
            payload["tools"] = converted_tools
            tc = _anthropic_tool_choice(tool_choice)
            if tc:
                payload["tool_choice"] = tc
        thinking_budget = (params or {}).get("thinking_budget")
        if isinstance(thinking_budget, int) and thinking_budget >= 1024 and not converted_tools:
            payload["thinking"] = {"type": "enabled", "budget_tokens": thinking_budget}
        return payload

    async def stream(
        self,
        *,
        model: str,
        messages: List[Dict[str, Any]],
        params: Optional[Dict[str, Any]] = None,
        cancel: Optional[Any] = None,
        tools: Optional[List[Dict[str, Any]]] = None,
        tool_choice: Optional[Any] = None,
        stream: bool = True,
    ) -> AsyncIterator[Event]:
        payload = self._build_payload(
            model=model,
            messages=messages,
            params=params,
            tools=tools,
            tool_choice=tool_choice,
            stream=stream,
        )

        own_client = self._client is None
        client = self._client or make_http_client(
            timeout=httpx.Timeout(60.0, read=300.0),
            proxy_url=self.proxy_url,
            use_system_proxy=self.use_system_proxy,
        )
        try:
            if not stream:
                response = await client.post(
                    "%s/messages" % self.base_url, json=payload, headers=self._headers()
                )
                if response.status_code >= 400:
                    raise _error_from(response.status_code, response.text, self.api_key)
                data = response.json()
                if str(data.get("stop_reason") or "") == "refusal":
                    raise ProviderError(
                        "content_blocked",
                        "Anthropic 拒绝生成（stop_reason=refusal）",
                        retryable=False,
                    )
                calls: List[ToolCall] = []
                for block in data.get("content") or []:
                    btype = block.get("type")
                    if btype == "thinking" and block.get("thinking"):
                        yield Event(type="reasoning", text=str(block["thinking"]))
                    elif btype == "text" and block.get("text"):
                        yield Event(type="text", text=str(block["text"]))
                    elif btype == "tool_use" and block.get("name"):
                        calls.append(
                            ToolCall(
                                id=str(block.get("id") or "toolu_%d" % len(calls)),
                                name=str(block["name"]),
                                arguments=json.dumps(block.get("input") or {}, ensure_ascii=False),
                            )
                        )
                if calls:
                    yield Event(type="tool_call", tool_calls=calls)
                raw_usage = data.get("usage") or {}
                usage: Dict[str, int] = {}
                if raw_usage.get("input_tokens") is not None:
                    usage["prompt_tokens"] = int(raw_usage["input_tokens"])
                if raw_usage.get("output_tokens") is not None:
                    usage["completion_tokens"] = int(raw_usage["output_tokens"])
                if raw_usage.get("cache_read_input_tokens") is not None:
                    usage["cached_tokens"] = int(raw_usage["cache_read_input_tokens"])
                if usage:
                    yield Event(type="usage", usage=usage)
                return

            async with client.stream(
                "POST", "%s/messages" % self.base_url, json=payload, headers=self._headers()
            ) as response:
                if response.status_code >= 400:
                    text = (await response.aread()).decode("utf-8", "replace")
                    raise _error_from(response.status_code, text, self.api_key)

                usage = {}
                tool_blocks: Dict[int, Dict[str, str]] = {}
                async for line in response.aiter_lines():
                    if cancel is not None and cancel.is_set():
                        return
                    if not line.startswith("data:"):
                        continue
                    raw = line[5:].strip()
                    if not raw:
                        continue
                    try:
                        chunk = json.loads(raw)
                    except json.JSONDecodeError:
                        continue

                    kind = chunk.get("type")
                    if kind == "message_start":
                        msg_usage = (chunk.get("message") or {}).get("usage") or {}
                        tokens = msg_usage.get("input_tokens")
                        if tokens is not None:
                            usage["prompt_tokens"] = int(tokens)
                        cached = msg_usage.get("cache_read_input_tokens")
                        if cached is not None:
                            usage["cached_tokens"] = int(cached)
                    elif kind == "content_block_start":
                        idx = int(chunk.get("index") or 0)
                        cblock = chunk.get("content_block") or {}
                        if cblock.get("type") == "tool_use":
                            call_id = str(cblock.get("id") or "toolu_%d" % idx)
                            name = str(cblock.get("name") or "")
                            initial = cblock.get("input")
                            init_str = json.dumps(initial, ensure_ascii=False) if isinstance(initial, dict) and initial else ""
                            tool_blocks[idx] = {"id": call_id, "name": name, "arguments": init_str}
                            yield Event(
                                type="tool_delta",
                                tool_deltas=[ToolCallDelta(index=idx, id=call_id, name=name, arguments=init_str)],
                            )
                    elif kind == "content_block_delta":
                        idx = int(chunk.get("index") or 0)
                        delta = chunk.get("delta") or {}
                        dtype = delta.get("type")
                        if dtype == "text_delta" and delta.get("text"):
                            yield Event(type="text", text=str(delta["text"]))
                        elif dtype == "thinking_delta" and delta.get("thinking"):
                            yield Event(type="reasoning", text=str(delta["thinking"]))
                        elif dtype == "input_json_delta" and idx in tool_blocks:
                            partial = str(delta.get("partial_json") or "")
                            if partial:
                                tool_blocks[idx]["arguments"] += partial
                                slot = tool_blocks[idx]
                                yield Event(
                                    type="tool_delta",
                                    tool_deltas=[
                                        ToolCallDelta(index=idx, id=slot["id"], name=slot["name"], arguments=partial)
                                    ],
                                )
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

                if tool_blocks:
                    calls = [
                        ToolCall(id=slot["id"], name=slot["name"], arguments=slot["arguments"] or "{}")
                        for _idx, slot in sorted(tool_blocks.items())
                        if slot["name"]
                    ]
                    if calls:
                        yield Event(type="tool_call", tool_calls=calls)
                if usage:
                    yield Event(type="usage", usage=usage)
        except httpx.HTTPError as exc:
            raise ProviderError("provider_error", "上游连接失败：%s" % exc, retryable=True) from exc
        finally:
            if own_client:
                await client.aclose()
