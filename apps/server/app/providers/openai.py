"""OpenAI (and any OpenAI-compatible) streaming provider.

Two things here are easy to get wrong and are therefore isolated:

* ``tool_calls`` arrive as *fragments* keyed by ``index``; ``function.arguments``
  must be concatenated, ``id``/``name`` only land once. ``accumulate_tool_calls``
  is a pure function so the fragment sequences can be unit-tested without a network.
* errors must surface as a code the UI can act on (``auth_error`` vs
  ``rate_limit`` vs ``provider_error``), never as a stack trace.
"""

from __future__ import annotations

import contextlib
import json
from typing import Any, AsyncIterator, Dict, List, Optional

import httpx

from .base import Capabilities, Event, ProviderError, ToolCall, ToolCallDelta, make_http_client

DEFAULT_BASE_URL = "https://api.openai.com/v1"


def accumulate_tool_calls(state: Dict[int, Dict[str, str]], fragments: List[dict]) -> None:
    """Fold one ``delta.tool_calls`` array into ``state`` (index -> partial call).

    Fragments may interleave across indexes, and ``arguments`` always arrives in
    pieces. ``id`` and ``name`` are written once; appending them would duplicate.
    """
    for fragment in fragments or []:
        index = fragment.get("index", 0)
        slot = state.setdefault(index, {"id": "", "name": "", "arguments": ""})

        call_id = fragment.get("id")
        if call_id:
            slot["id"] = call_id

        function = fragment.get("function") or {}
        name = function.get("name")
        if name:
            slot["name"] = name
        arguments = function.get("arguments")
        if arguments:
            slot["arguments"] += arguments


def finalize_tool_calls(state: Dict[int, Dict[str, str]]) -> List[ToolCall]:
    return [
        ToolCall(id=slot["id"], name=slot["name"], arguments=slot["arguments"])
        for _index, slot in sorted(state.items())
        if slot["name"]
    ]


_BLOCKED_FINISH_REASONS = {
    "content_filter",
    "safety",
    "prohibited_content",
    "blocklist",
    "spii",
    "recitation",
    "image_safety",
    "model_armor",
}


def _mask_secret(message: str, secret: str) -> str:
    if secret:
        message = message.replace(secret, "sk-***")
    return message.strip()[:500]


def _error_from(status: int, body: str, secret: str) -> ProviderError:
    message = body or "HTTP %d" % status
    try:
        parsed = json.loads(body)
        message = str((parsed.get("error") or {}).get("message") or message)
    except (json.JSONDecodeError, AttributeError, TypeError):
        pass
    message = _mask_secret(message, secret)

    if status in (401, 403):
        return ProviderError("auth_error", message, retryable=False)
    if status == 429:
        return ProviderError("rate_limit", message, retryable=True)
    if status >= 500:
        return ProviderError("provider_error", message, retryable=True)
    return ProviderError("provider_error", message, retryable=False)


def _error_from_stream_error(err: Any, secret: str) -> ProviderError:
    status_code: Optional[int] = None
    err_type = ""
    err_status = ""
    if isinstance(err, dict):
        message = str(err.get("message") or json.dumps(err, ensure_ascii=False))
        raw_code = err.get("code")
        if isinstance(raw_code, int):
            status_code = raw_code
        elif isinstance(raw_code, str) and raw_code.isdigit():
            status_code = int(raw_code)
        elif raw_code is not None:
            err_type = str(raw_code)
        err_type = (str(err.get("type") or "") + " " + err_type).strip().lower()
        err_status = str(err.get("status") or "").strip().lower()
    else:
        message = str(err or "上游流式返回错误")
    message = _mask_secret(message, secret)
    lower_msg = message.lower()

    if (
        status_code in (401, 403)
        or "unauthenticated" in err_status
        or "permission_denied" in err_status
        or "auth" in err_type
    ):
        return ProviderError("auth_error", message, retryable=False)
    if (
        status_code == 429
        or "resource_exhausted" in err_status
        or "rate_limit" in err_type
        or "quota" in lower_msg
        or "cooling down" in lower_msg
        or "rate limit" in lower_msg
    ):
        return ProviderError("rate_limit", message, retryable=True)
    if status_code is not None and 400 <= status_code < 500 and status_code != 408:
        return ProviderError("provider_error", message, retryable=False)
    return ProviderError("provider_error", message, retryable=True)


def _normalize_usage(raw: Dict[str, Any]) -> Dict[str, int]:
    result: Dict[str, int] = {
        "prompt_tokens": int(raw.get("prompt_tokens") or 0),
        "completion_tokens": int(raw.get("completion_tokens") or 0),
    }
    prompt_details = raw.get("prompt_tokens_details")
    cached = (
        prompt_details.get("cached_tokens")
        if isinstance(prompt_details, dict)
        else raw.get("cached_tokens")
    )
    if isinstance(cached, int):
        result["cached_tokens"] = cached
    comp_details = raw.get("completion_tokens_details")
    reasoning = (
        comp_details.get("reasoning_tokens")
        if isinstance(comp_details, dict)
        else raw.get("reasoning_tokens")
    )
    if isinstance(reasoning, int):
        result["reasoning_tokens"] = reasoning
    return result


class OpenAIProvider:
    # prefill: chat completions accepts a trailing assistant message and continues it
    capabilities = Capabilities(stream=True, tools=True, parallel_tools=True, prefill=True, reasoning=True)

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
        payload: Dict[str, Any] = {
            "model": model,
            "messages": messages,
            "stream": bool(stream),
        }
        if stream:
            # asks for a final usage-only chunk; harmless if the server ignores it
            payload["stream_options"] = {"include_usage": True}
        if tools:
            payload["tools"] = tools
            if tool_choice:
                payload["tool_choice"] = tool_choice
        # only send what OpenAI-compatible APIs understand; provider-specific keys stay isolated
        for key in (
            "temperature",
            "top_p",
            "top_k",
            "min_p",
            "top_a",
            "max_tokens",
            "frequency_penalty",
            "presence_penalty",
            "repetition_penalty",
            "stop",
            "seed",
            "reasoning_effort",
        ):
            if params and params.get(key) is not None:
                payload[key] = params[key]
        extra_body = (params or {}).get("extra_body")
        if isinstance(extra_body, dict):
            for k, v in extra_body.items():
                if k not in ("model", "messages", "stream"):
                    payload[k] = v
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = "Bearer %s" % self.api_key
        headers.update(self.extra_headers)
        url = "%s/chat/completions" % self.base_url

        state: Dict[int, Dict[str, str]] = {}
        usage: Optional[Dict[str, Any]] = None
        chunk_count = 0
        comment_count = 0
        parse_errors = 0
        finish_reasons: List[str] = []
        text_chars = 0
        reasoning_chars = 0
        refusal_chars = 0
        tool_delta_count = 0
        saw_done = False
        last_event_type = ""
        non_sse_lines: List[str] = []
        non_sse_len = 0
        stream_error: Optional[str] = None

        def _diag() -> Dict[str, Any]:
            info: Dict[str, Any] = {
                "chunk_count": chunk_count,
                "saw_done": saw_done,
                "finish_reasons": list(finish_reasons),
                "text_chars": text_chars,
                "reasoning_chars": reasoning_chars,
                "tool_delta_count": tool_delta_count,
                "has_usage": bool(usage),
            }
            if refusal_chars:
                info["refusal_chars"] = refusal_chars
            if comment_count:
                info["comment_count"] = comment_count
            if parse_errors:
                info["parse_errors"] = parse_errors
            if stream_error:
                info["stream_error"] = stream_error
            return info

        own_client = self._client is None
        client = self._client or make_http_client(
            timeout=httpx.Timeout(60.0, read=300.0),
            proxy_url=self.proxy_url,
            use_system_proxy=self.use_system_proxy,
        )
        # nullcontext: injected clients are owned by the caller, not by us
        client_scope = client if own_client else contextlib.nullcontext(client)
        async with client_scope as client:
            try:
                if not stream:
                    response = await client.post(url, json=payload, headers=headers)
                    if response.status_code >= 400:
                        raise _error_from(response.status_code, response.text, self.api_key)
                    try:
                        body = response.json()
                    except json.JSONDecodeError as exc:
                        raise ProviderError(
                            "provider_error",
                            "上游返回了无法解析的 JSON 响应：%s" % _mask_secret(response.text, self.api_key)[:200],
                            retryable=True,
                        ) from exc
                    if isinstance(body, dict) and body.get("error"):
                        raise _error_from_stream_error(body["error"], self.api_key)
                    saw_done = True
                    chunk_count = 1
                    if isinstance(body.get("usage"), dict):
                        usage = body["usage"]
                    for choice in body.get("choices") or []:
                        reason = choice.get("finish_reason")
                        if reason:
                            reason_str = str(reason)
                            if reason_str not in finish_reasons:
                                finish_reasons.append(reason_str)
                            if reason_str.strip().lower() in _BLOCKED_FINISH_REASONS:
                                yield Event(type="diagnostics", diagnostics=_diag())
                                raise ProviderError(
                                    "content_blocked",
                                    "上游内容审核拦截了本轮（finish_reason=%s）" % reason_str,
                                    retryable=False,
                                )
                        msg = choice.get("message") or {}
                        for rkey in ("reasoning_content", "reasoning", "thought"):
                            rval = msg.get(rkey)
                            if isinstance(rval, str) and rval:
                                reasoning_chars += len(rval)
                                yield Event(type="reasoning", text=rval)
                                break
                        refusal = msg.get("refusal")
                        if isinstance(refusal, str) and refusal:
                            refusal_chars += len(refusal)
                        content = msg.get("content")
                        if isinstance(content, str) and content:
                            text_chars += len(content)
                            yield Event(type="text", text=content)
                        tcalls = msg.get("tool_calls") or []
                        if tcalls:
                            tool_delta_count += len(tcalls)
                            parsed_calls: List[ToolCall] = []
                            for idx, tc in enumerate(tcalls):
                                fn = tc.get("function") or {}
                                call_id = str(tc.get("id") or "call_%d" % idx)
                                name = str(fn.get("name") or "")
                                raw_args = fn.get("arguments")
                                args_str = raw_args if isinstance(raw_args, str) else json.dumps(raw_args or {}, ensure_ascii=False)
                                if name:
                                    parsed_calls.append(ToolCall(id=call_id, name=name, arguments=args_str))
                                    state[idx] = {"id": call_id, "name": name, "arguments": args_str}
                            if parsed_calls:
                                yield Event(type="tool_call", tool_calls=parsed_calls)
                    if usage:
                        yield Event(type="usage", usage=_normalize_usage(usage))
                    yield Event(type="diagnostics", diagnostics=_diag())
                    if refusal_chars > 0 and not state and text_chars == 0:
                        raise ProviderError(
                            "content_blocked",
                            "上游拒绝生成回复（refusal=%d 字，finish_reason=%s）"
                            % (refusal_chars, ",".join(finish_reasons) or "无"),
                            retryable=False,
                        )
                    return

                async with client.stream("POST", url, json=payload, headers=headers) as response:
                    if response.status_code >= 400:
                        body = (await response.aread()).decode("utf-8", "replace")
                        raise _error_from(response.status_code, body, self.api_key)

                    async for line in response.aiter_lines():
                        if cancel is not None and cancel.is_set():
                            return
                        if not line:
                            last_event_type = ""
                            continue
                        if line.startswith(":"):
                            comment_count += 1
                            continue
                        if line.startswith("event:"):
                            last_event_type = line[6:].strip()
                            continue
                        if not line.startswith("data:"):
                            if chunk_count == 0 and non_sse_len < 4096:
                                non_sse_lines.append(line)
                                non_sse_len += len(line) + 1
                            continue
                        data = line[5:].strip()
                        if data == "[DONE]":
                            saw_done = True
                            break
                        try:
                            chunk = json.loads(data)
                        except json.JSONDecodeError:
                            parse_errors += 1
                            if last_event_type.lower() == "error" and data:
                                stream_error = _mask_secret(data, self.api_key)
                                yield Event(type="diagnostics", diagnostics=_diag())
                                raise ProviderError(
                                    "provider_error",
                                    "上游流式返回错误：%s" % stream_error,
                                    retryable=True,
                                )
                            continue

                        chunk_count += 1
                        if isinstance(chunk, dict) and (chunk.get("error") or last_event_type.lower() == "error"):
                            err = _error_from_stream_error(chunk.get("error") or chunk, self.api_key)
                            stream_error = err.message
                            yield Event(type="diagnostics", diagnostics=_diag())
                            raise err

                        if not isinstance(chunk, dict):
                            continue

                        if isinstance(chunk.get("usage"), dict):
                            usage = chunk["usage"]

                        for choice in chunk.get("choices") or []:
                            reason = choice.get("finish_reason")
                            if reason:
                                reason_str = str(reason)
                                if reason_str not in finish_reasons:
                                    finish_reasons.append(reason_str)
                                if reason_str.strip().lower() in _BLOCKED_FINISH_REASONS:
                                    yield Event(type="diagnostics", diagnostics=_diag())
                                    raise ProviderError(
                                        "content_blocked",
                                        "上游内容审核拦截了本轮（finish_reason=%s）" % reason_str,
                                        retryable=False,
                                    )
                            delta = choice.get("delta") or {}
                            for rkey in ("reasoning_content", "reasoning", "thought"):
                                rval = delta.get(rkey)
                                if isinstance(rval, str) and rval:
                                    reasoning_chars += len(rval)
                                    yield Event(type="reasoning", text=rval)
                                    break
                            refusal = delta.get("refusal")
                            if isinstance(refusal, str) and refusal:
                                refusal_chars += len(refusal)
                            content = delta.get("content")
                            if content:
                                text_chars += len(str(content))
                                yield Event(type="text", text=content)
                            fragments = delta.get("tool_calls")
                            if fragments:
                                tool_delta_count += len(fragments)
                                accumulate_tool_calls(state, fragments)
                                yield Event(type="tool_delta", tool_deltas=[
                                    ToolCallDelta(index=fragment.get("index", 0),
                                                  id=state[fragment.get("index", 0)]["id"],
                                                  name=state[fragment.get("index", 0)]["name"],
                                                  arguments=(fragment.get("function") or {}).get("arguments") or "")
                                    for fragment in fragments
                                ])

                if chunk_count == 0 and not saw_done and non_sse_lines:
                    non_sse_body = "\n".join(non_sse_lines).strip()
                    try:
                        parsed_body = json.loads(non_sse_body)
                    except json.JSONDecodeError:
                        parsed_body = None
                    if isinstance(parsed_body, dict) and parsed_body.get("error"):
                        err = _error_from_stream_error(parsed_body["error"], self.api_key)
                        stream_error = err.message
                        yield Event(type="diagnostics", diagnostics=_diag())
                        raise err
                    stream_error = _mask_secret(non_sse_body, self.api_key)[:200]
                    yield Event(type="diagnostics", diagnostics=_diag())
                    raise ProviderError(
                        "provider_error",
                        "上游返回了非 SSE 响应（HTTP 200）：%s" % stream_error,
                        retryable=True,
                    )

                if state:
                    yield Event(type="tool_call", tool_calls=finalize_tool_calls(state))
                if usage:
                    yield Event(type="usage", usage=_normalize_usage(usage))
                yield Event(type="diagnostics", diagnostics=_diag())

                if refusal_chars > 0 and not state and text_chars == 0:
                    raise ProviderError(
                        "content_blocked",
                        "上游拒绝生成回复（refusal=%d 字，finish_reason=%s）"
                        % (refusal_chars, ",".join(finish_reasons) or "无"),
                        retryable=False,
                    )
                if not saw_done and not state and text_chars == 0 and not finish_reasons:
                    parts = ["chunks=%d" % chunk_count]
                    if reasoning_chars:
                        parts.append("reasoning=%d字" % reasoning_chars)
                    parts.append("usage=%s" % ("有" if usage else "无"))
                    raise ProviderError(
                        "provider_error",
                        "上游流式响应异常结束（未收到 [DONE] 且无输出，%s），可以重试本轮"
                        % "，".join(parts),
                        retryable=True,
                    )
            except httpx.HTTPError as exc:
                detail = str(exc) or type(exc).__name__
                stream_error = _mask_secret(detail, self.api_key)
                yield Event(type="diagnostics", diagnostics=_diag())
                raise ProviderError("provider_error", "上游连接失败：%s" % detail, retryable=True) from exc
