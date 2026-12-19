"""Gemini ``generateContent`` (streaming + non-streaming, native tools & thoughts)."""

from __future__ import annotations

import json
from typing import Any, AsyncIterator, Dict, List, Optional

import httpx

from .base import Capabilities, Event, ProviderError, ToolCall, ToolCallDelta, make_http_client

DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"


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


def _merge_gemini_parts(target: List[Dict[str, Any]], incoming: List[Dict[str, Any]]) -> None:
    for part in incoming:
        if target and "text" in target[-1] and "text" in part and len(target[-1]) == 1 and len(part) == 1:
            target[-1]["text"] += "\n\n" + part["text"]
        else:
            target.append(part)


def _to_gemini_payload_messages(messages: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Translate OpenAI-shaped messages (including tool_calls & tool results) into Gemini format."""
    sys_parts: List[str] = []
    contents: List[Dict[str, Any]] = []
    call_names: Dict[str, str] = {}

    for msg in messages:
        raw_role = msg.get("role")
        if raw_role == "system":
            text = str(msg.get("content") or "")
            if text:
                sys_parts.append(text)
            continue

        if raw_role == "assistant" and msg.get("tool_calls"):
            role = "model"
            parts: List[Dict[str, Any]] = []
            text = str(msg.get("content") or "")
            if text:
                parts.append({"text": text})
            for idx, tc in enumerate(msg.get("tool_calls") or []):
                fn = tc.get("function") or {}
                call_id = str(tc.get("id") or "call_%d" % idx)
                name = str(fn.get("name") or "")
                call_names[call_id] = name
                raw_args = fn.get("arguments")
                try:
                    parsed_args = json.loads(raw_args) if isinstance(raw_args, str) else (raw_args or {})
                    if not isinstance(parsed_args, dict):
                        parsed_args = {}
                except (ValueError, TypeError):
                    parsed_args = {}
                parts.append({"functionCall": {"name": name, "args": parsed_args}})
        elif raw_role == "tool":
            role = "user"
            call_id = str(msg.get("tool_call_id") or "")
            fn_name = call_names.get(call_id) or str(msg.get("name") or "conversation_context")
            parts = [
                {
                    "functionResponse": {
                        "name": fn_name,
                        "response": {"content": str(msg.get("content") or "")},
                    }
                }
            ]
        else:
            role = "model" if raw_role == "assistant" else "user"
            parts = [{"text": str(msg.get("content") or "")}]

        if contents and contents[-1]["role"] == role:
            _merge_gemini_parts(contents[-1]["parts"], parts)
        else:
            contents.append({"role": role, "parts": parts})

    return {
        "systemInstruction": {"parts": [{"text": "\n\n".join(sys_parts)}]},
        "contents": contents,
    }


def _strip_additional_properties(schema: Any) -> Any:
    """Gemini functionDeclarations rejects JSON Schema ``additionalProperties``."""
    if isinstance(schema, dict):
        return {
            k: _strip_additional_properties(v)
            for k, v in schema.items()
            if k != "additionalProperties"
        }
    if isinstance(schema, list):
        return [_strip_additional_properties(item) for item in schema]
    return schema


def _gemini_tools(tools: Optional[List[Dict[str, Any]]]) -> Optional[List[Dict[str, Any]]]:
    declarations: List[Dict[str, Any]] = []
    for item in tools or []:
        if item.get("type") == "function" and isinstance(item.get("function"), dict):
            fn = item["function"]
            decl: Dict[str, Any] = {
                "name": str(fn.get("name") or ""),
                "description": str(fn.get("description") or ""),
            }
            if fn.get("parameters"):
                decl["parameters"] = _strip_additional_properties(fn["parameters"])
            declarations.append(decl)
    return [{"functionDeclarations": declarations}] if declarations else None


def _gemini_tool_config(tool_choice: Any) -> Optional[Dict[str, Any]]:
    if not tool_choice:
        return None
    if isinstance(tool_choice, dict) and tool_choice.get("type") == "function":
        name = (tool_choice.get("function") or {}).get("name")
        if name:
            return {"functionCallingConfig": {"mode": "ANY", "allowedFunctionNames": [str(name)]}}
    if tool_choice == "required":
        return {"functionCallingConfig": {"mode": "ANY"}}
    if tool_choice == "auto":
        return {"functionCallingConfig": {"mode": "AUTO"}}
    return None


class GeminiProvider:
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
        headers = {"content-type": "application/json", "x-goog-api-key": self.api_key}
        headers.update(self.extra_headers)
        return headers

    def _build_payload(
        self,
        *,
        messages: List[Dict[str, Any]],
        params: Optional[Dict[str, Any]],
        tools: Optional[List[Dict[str, Any]]],
        tool_choice: Optional[Any],
    ) -> Dict[str, Any]:
        shaped = _to_gemini_payload_messages(messages)
        payload: Dict[str, Any] = {"contents": shaped["contents"]}
        if shaped["systemInstruction"]["parts"][0]["text"]:
            payload["systemInstruction"] = shaped["systemInstruction"]

        config: Dict[str, Any] = {}
        if params:
            if params.get("temperature") is not None:
                config["temperature"] = params["temperature"]
            if params.get("top_p") is not None:
                config["topP"] = params["top_p"]
            if params.get("top_k") is not None:
                config["topK"] = params["top_k"]
            if params.get("max_tokens") is not None:
                config["maxOutputTokens"] = params["max_tokens"]
            if params.get("presence_penalty") is not None:
                config["presencePenalty"] = params["presence_penalty"]
            if params.get("frequency_penalty") is not None:
                config["frequencyPenalty"] = params["frequency_penalty"]
            if params.get("seed") is not None:
                config["seed"] = int(params["seed"])
            stop = params.get("stop")
            if isinstance(stop, str) and stop:
                config["stopSequences"] = [stop]
            elif isinstance(stop, list) and stop:
                config["stopSequences"] = [str(item) for item in stop if str(item)]
            thinking_budget = params.get("thinking_budget")
            if isinstance(thinking_budget, int) and thinking_budget >= 0:
                config["thinkingConfig"] = {"includeThoughts": True, "thinkingBudget": thinking_budget}
        if config:
            payload["generationConfig"] = config

        g_tools = _gemini_tools(tools)
        if g_tools:
            payload["tools"] = g_tools
            tc = _gemini_tool_config(tool_choice)
            if tc:
                payload["toolConfig"] = tc

        safety = (params or {}).get("safety_settings")
        if isinstance(safety, list) and safety:
            payload["safetySettings"] = safety
        return payload

    def _parse_chunk(
        self, chunk: Dict[str, Any], calls: List[ToolCall], usage: Dict[str, int]
    ) -> List[Event]:
        events: List[Event] = []
        feedback = chunk.get("promptFeedback") or {}
        if feedback.get("blockReason"):
            raise ProviderError(
                "content_blocked",
                "Gemini 请求阶段被拦截（blockReason=%s）" % feedback["blockReason"],
                retryable=False,
            )

        for candidate in chunk.get("candidates") or []:
            if str(candidate.get("finishReason") or "").upper() in ("SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST"):
                raise ProviderError(
                    "content_blocked",
                    "Gemini 生成被安全过滤截断（finishReason=%s）" % candidate.get("finishReason"),
                    retryable=False,
                )
            for part in (candidate.get("content") or {}).get("parts") or []:
                if part.get("thought") is True and part.get("text"):
                    events.append(Event(type="reasoning", text=str(part["text"])))
                    continue
                text = part.get("text")
                if text:
                    events.append(Event(type="text", text=str(text)))
                fcall = part.get("functionCall")
                if isinstance(fcall, dict) and fcall.get("name"):
                    idx = len(calls)
                    call_id = str(fcall.get("id") or "gemini_call_%d" % idx)
                    name = str(fcall["name"])
                    args_json = json.dumps(fcall.get("args") or {}, ensure_ascii=False)
                    calls.append(ToolCall(id=call_id, name=name, arguments=args_json))
                    events.append(
                        Event(
                            type="tool_delta",
                            tool_deltas=[ToolCallDelta(index=idx, id=call_id, name=name, arguments=args_json)],
                        )
                    )

        meta = chunk.get("usageMetadata") or {}
        if meta.get("promptTokenCount") is not None:
            usage["prompt_tokens"] = int(meta["promptTokenCount"])
        if meta.get("candidatesTokenCount") is not None:
            usage["completion_tokens"] = int(meta["candidatesTokenCount"])
        if meta.get("cachedContentTokenCount") is not None:
            usage["cached_tokens"] = int(meta["cachedContentTokenCount"])
        if meta.get("thoughtsTokenCount") is not None:
            usage["reasoning_tokens"] = int(meta["thoughtsTokenCount"])
        return events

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
            messages=messages,
            params=params,
            tools=tools,
            tool_choice=tool_choice,
        )
        url = (
            "%s/models/%s:streamGenerateContent?alt=sse" % (self.base_url, model)
            if stream
            else "%s/models/%s:generateContent" % (self.base_url, model)
        )

        own_client = self._client is None
        client = self._client or make_http_client(
            timeout=httpx.Timeout(60.0, read=300.0),
            proxy_url=self.proxy_url,
            use_system_proxy=self.use_system_proxy,
        )
        try:
            usage: Dict[str, int] = {}
            calls: List[ToolCall] = []
            if not stream:
                response = await client.post(url, json=payload, headers=self._headers())
                if response.status_code >= 400:
                    raise _error_from(response.status_code, response.text, self.api_key)
                chunk = response.json()
                for ev in self._parse_chunk(chunk, calls, usage):
                    yield ev
                if calls:
                    yield Event(type="tool_call", tool_calls=calls)
                if usage:
                    yield Event(type="usage", usage=usage)
                return

            async with client.stream("POST", url, json=payload, headers=self._headers()) as response:
                if response.status_code >= 400:
                    text = (await response.aread()).decode("utf-8", "replace")
                    raise _error_from(response.status_code, text, self.api_key)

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
                    for ev in self._parse_chunk(chunk, calls, usage):
                        yield ev

                if calls:
                    yield Event(type="tool_call", tool_calls=calls)
                if usage:
                    yield Event(type="usage", usage=usage)
        except httpx.HTTPError as exc:
            raise ProviderError("provider_error", "上游连接失败：%s" % exc, retryable=True) from exc
        finally:
            if own_client:
                await client.aclose()
