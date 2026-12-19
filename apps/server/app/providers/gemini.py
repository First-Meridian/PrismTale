"""Gemini ``generateContent`` (streaming).

Shape differences (ARCHITECTURE §4.3):

* the system prompt is a separate ``systemInstruction`` field;
* assistant turns are ``role: "model"``;
* consecutive same-role turns are illegal -> ``to_gemini`` squeezes them;
* the key goes in ``x-goog-api-key`` (never in the URL, so it cannot leak into logs).
"""

from __future__ import annotations

import json
from typing import Any, AsyncIterator, Dict, List, Optional

import httpx

from prompt_engine.shape import to_gemini

from .base import Capabilities, Event, ProviderError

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


class GeminiProvider:
    capabilities = Capabilities(
        stream=True, tools=False, prefill=True, system_multiple=False
    )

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
        headers = {"content-type": "application/json", "x-goog-api-key": self.api_key}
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
        shaped = to_gemini(messages)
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
        if config:
            payload["generationConfig"] = config

        # documented knob, not a loophole: thresholds are per project/region policy
        safety = (params or {}).get("safety_settings")
        if isinstance(safety, list) and safety:
            payload["safetySettings"] = safety

        url = "%s/models/%s:streamGenerateContent?alt=sse" % (self.base_url, model)

        own_client = self._client is None
        client = self._client or httpx.AsyncClient(timeout=httpx.Timeout(60.0, read=300.0), trust_env=False)
        try:
            async with client.stream("POST", url, json=payload, headers=self._headers()) as response:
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

                    feedback = chunk.get("promptFeedback") or {}
                    if feedback.get("blockReason"):
                        raise ProviderError(
                            "content_blocked",
                            "Gemini 请求阶段被拦截（blockReason=%s）" % feedback["blockReason"],
                            retryable=False,
                        )

                    for candidate in chunk.get("candidates") or []:
                        if str(candidate.get("finishReason") or "").upper() == "SAFETY":
                            raise ProviderError(
                                "content_blocked",
                                "Gemini 生成被安全过滤截断（finishReason=SAFETY）",
                                retryable=False,
                            )
                        for part in (candidate.get("content") or {}).get("parts") or []:
                            text = part.get("text")
                            if text:
                                yield Event(type="text", text=str(text))

                    meta = chunk.get("usageMetadata") or {}
                    if meta.get("promptTokenCount") is not None:
                        usage["prompt_tokens"] = int(meta["promptTokenCount"])
                    if meta.get("candidatesTokenCount") is not None:
                        usage["completion_tokens"] = int(meta["candidatesTokenCount"])

                if usage:
                    yield Event(type="usage", usage=usage)
        except httpx.HTTPError as exc:
            raise ProviderError("provider_error", "上游连接失败：%s" % exc, retryable=True) from exc
        finally:
            if own_client:
                await client.aclose()
