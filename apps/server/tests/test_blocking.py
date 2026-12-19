"""M8: sampling params must reach the wire, and a filtered answer is not a silent success."""

import asyncio
import json
from typing import Any, Dict, List

import httpx
import pytest
from cryptography.fernet import Fernet

from loom_server.db import session as dbsession
from loom_server.db import store
from loom_server.providers.base import Event, ProviderError
from loom_server.providers.gemini import GeminiProvider
from loom_server.providers.openai import OpenAIProvider
from loom_server.security import crypto
from loom_server.services import chat as chat_service


def _client(handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


async def _collect(provider, **kwargs):
    return [event async for event in provider.stream(model="m", messages=[{"role": "user", "content": "hi"}], **kwargs)]


def test_openai_forwards_sampling_params_only():
    seen: Dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(json.loads(request.content))
        return httpx.Response(200, content=b'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')

    provider = OpenAIProvider("sk-x", base_url="https://example.test/v1", client=_client(handler))
    asyncio.run(
        _collect(
            provider,
            params={"temperature": 0.3, "max_tokens": 512, "safety_settings": [{"category": "x"}]},
        )
    )
    assert seen["temperature"] == 0.3
    assert seen["max_tokens"] == 512
    assert "safety_settings" not in seen, "别的 provider 专用键不能透传给 OpenAI"


def test_openai_content_filter_raises_blocked():
    def handler(request: httpx.Request) -> httpx.Response:
        body = 'data: {"choices":[{"delta":{},"finish_reason":"content_filter"}]}\n\ndata: [DONE]\n\n'
        return httpx.Response(200, content=body.encode())

    provider = OpenAIProvider("sk-x", base_url="https://example.test/v1", client=_client(handler))
    with pytest.raises(ProviderError) as excinfo:
        asyncio.run(_collect(provider))
    assert excinfo.value.code == "content_blocked"
    assert excinfo.value.retryable is False


def test_gemini_sends_safety_settings_and_reports_block():
    seen: Dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(json.loads(request.content))
        body = 'data: {"promptFeedback":{"blockReason":"SAFETY"}}\n\n'
        return httpx.Response(200, content=body.encode())

    provider = GeminiProvider("k", base_url="https://example.test/v1beta", client=_client(handler))
    with pytest.raises(ProviderError) as excinfo:
        asyncio.run(
            _collect(
                provider,
                params={"safety_settings": [{"category": "HARM_CATEGORY_DANGEROUS_CONTENT", "threshold": "BLOCK_NONE"}]},
            )
        )
    assert seen["safetySettings"][0]["threshold"] == "BLOCK_NONE"
    assert excinfo.value.code == "content_blocked"


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "loom.db"))
    monkeypatch.setenv("LOOM_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield tmp_path
    chat_service.reset_provider_factory()


def test_blocked_turn_is_logged_as_blocked(env):
    class Blocked:
        async def stream(self, **kwargs):
            raise ProviderError("content_blocked", "上游内容审核拦截了本轮", retryable=False)
            yield  # pragma: no cover - keeps this a generator

    async def scenario():
        async with dbsession.connected() as conn:
            provider = await store.insert_provider(
                conn, name="p", kind="openai", base_url=None, api_key_enc=crypto.encrypt("sk-x")
            )
            session = await store.insert_session(
                conn, provider_id=provider["id"], model="m", title="t", params={}
            )
        chat_service.set_provider_factory(lambda row, key: Blocked())
        chunks: List[str] = []
        async for chunk in chat_service.stream_chat(session["id"], "hi"):
            chunks.append(chunk)
        return "".join(chunks), session["id"]

    raw, session_id = asyncio.run(scenario())
    assert '"code": "content_blocked"' in raw or '"code":"content_blocked"' in raw

    async def logs():
        async with dbsession.connected() as conn:
            return await store.list_logs(conn, session_id)

    assert asyncio.run(logs())[-1]["status"] == "blocked"
