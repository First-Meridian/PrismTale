"""M5: provider shapes + capability matrix (no network, no real keys)."""

import asyncio
import json

import httpx
import pytest

from prompt_engine.shape import to_gemini
from app.providers.anthropic import AnthropicProvider
from app.providers.factory import (
    UnsupportedKind,
    build_provider,
    capabilities_for,
    describe,
)
from app.providers.gemini import GeminiProvider


async def _collect(provider, messages, **kwargs):
    events = []
    async for event in provider.stream(model="m", messages=messages, **kwargs):
        events.append(event)
    return events


def _client(handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def test_to_gemini_squeezes_consecutive_same_role():
    shaped = to_gemini(
        [
            {"role": "system", "content": "S"},
            {"role": "user", "content": "a"},
            {"role": "user", "content": "b"},
            {"role": "assistant", "content": "c"},
            {"role": "assistant", "content": "d"},
        ]
    )
    assert [item["role"] for item in shaped["contents"]] == ["user", "model"]
    assert shaped["contents"][0]["parts"][0]["text"] == "a\n\nb"
    assert shaped["contents"][1]["parts"][0]["text"] == "c\n\nd"


def test_anthropic_merges_adjacent_same_role():
    """Claude requires alternating roles; a preset with three user blocks must not 400."""
    from app.providers.anthropic import split_system

    system, body = split_system(
        [
            {"role": "system", "content": "S"},
            {"role": "user", "content": "a"},
            {"role": "user", "content": "b"},
            {"role": "user", "content": "c"},
            {"role": "assistant", "content": "d"},
            {"role": "assistant", "content": "<content>"},
        ]
    )
    assert system == "S"
    assert [m["role"] for m in body] == ["user", "assistant"], "同角色必须合并"
    assert body[0]["content"][0]["text"] == "a\n\nb\n\nc"
    assert body[1]["content"][0]["text"] == "d\n\n<content>", "prefill 仍然留在末尾"


def test_anthropic_hoists_system_and_parses_stream():
    seen = {}
    body = "\n".join(
        [
            "event: message_start",
            'data: {"type":"message_start","message":{"usage":{"input_tokens":11}}}',
            "",
            "event: content_block_delta",
            'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"你"}}',
            "",
            "event: content_block_delta",
            'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"好"}}',
            "",
            "event: message_delta",
            'data: {"type":"message_delta","usage":{"output_tokens":5}}',
            "",
            "event: message_stop",
            'data: {"type":"message_stop"}',
            "",
        ]
    )

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["headers"] = dict(request.headers)
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, content=body.encode())

    provider = AnthropicProvider(
        "sk-ant-test", base_url="https://example.test/v1", client=_client(handler)
    )
    events = asyncio.run(
        _collect(
            provider,
            [
                {"role": "system", "content": "S1"},
                {"role": "system", "content": "S2"},
                {"role": "user", "content": "hi"},
            ],
        )
    )

    assert "".join(event.text for event in events if event.type == "text") == "你好"
    assert seen["url"].endswith("/v1/messages")
    assert seen["headers"]["x-api-key"] == "sk-ant-test"
    assert seen["headers"]["anthropic-version"]
    # system is top-level and folded; it must not appear as a message
    assert seen["body"]["system"] == "S1\n\nS2"
    assert all(item["role"] != "system" for item in seen["body"]["messages"])
    assert seen["body"]["messages"][0]["content"][0]["text"] == "hi"
    usage = [event.usage for event in events if event.type == "usage"][0]
    assert usage == {"prompt_tokens": 11, "completion_tokens": 5}


def test_gemini_sends_squeezed_contents_with_header_key():
    seen = {}
    body = (
        'data: {"candidates":[{"content":{"parts":[{"text":"答"}]}}],'
        '"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":2}}\n\n'
    )

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["headers"] = dict(request.headers)
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, content=body.encode())

    provider = GeminiProvider(
        "AIza-test", base_url="https://example.test/v1beta", client=_client(handler)
    )
    events = asyncio.run(
        _collect(
            provider,
            [
                {"role": "system", "content": "S"},
                {"role": "user", "content": "a"},
                {"role": "user", "content": "b"},
            ],
        )
    )

    assert "".join(event.text for event in events if event.type == "text") == "答"
    assert ":streamGenerateContent" in seen["url"] and "alt=sse" in seen["url"]
    assert seen["headers"]["x-goog-api-key"] == "AIza-test"
    assert "AIza-test" not in seen["url"], "key 不能进 URL"
    assert seen["body"]["systemInstruction"]["parts"][0]["text"] == "S"
    assert [item["role"] for item in seen["body"]["contents"]] == ["user"]
    assert seen["body"]["contents"][0]["parts"][0]["text"] == "a\n\nb"


def test_factory_maps_kinds_and_capabilities():
    assert capabilities_for("anthropic").system_multiple is False
    assert capabilities_for("gemini").system_multiple is False
    assert capabilities_for("openai").stream is True
    assert describe("gemini")["base_url"].startswith("https://generativelanguage")

    row = {"kind": "anthropic", "base_url": None, "headers_json": "{}"}
    assert isinstance(build_provider(row, "k"), AnthropicProvider)

    with pytest.raises(UnsupportedKind):
        build_provider({"kind": "nope", "headers_json": "{}"}, "k")


# --------------------------------------------------------------------------- #
# M5 acceptance: the same preset must run through a non-OpenAI provider
# --------------------------------------------------------------------------- #
@pytest.fixture()
def env(tmp_path, monkeypatch):
    from cryptography.fernet import Fernet

    from app.db import session as dbsession
    from app.security import crypto
    from app.services import chat as chat_service

    monkeypatch.setenv("APP_DB", str(tmp_path / "app.db"))
    monkeypatch.setenv("APP_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield tmp_path
    chat_service.reset_provider_factory()


def test_anthropic_runs_the_same_preset_through_chat(env):
    """Multi-layer preset assembled by the engine -> Anthropic shape -> streamed back as a message."""
    from _preset_fixtures import sample_full_pipeline
    from app.db import session as dbsession
    from app.db import store
    from app.security import crypto
    from app.services import chat as chat_service

    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        seen["url"] = str(request.url)
        start = json.dumps({
            "type": "content_block_start",
            "index": 0,
            "content_block": {"type": "tool_use", "id": "toolu_1", "name": "submit_reply", "input": {}},
        }, ensure_ascii=False)
        delta = json.dumps({
            "type": "content_block_delta",
            "index": 0,
            "delta": {"type": "input_json_delta", "partial_json": '{"content":"好"}'},
        }, ensure_ascii=False)
        stream = (
            'event: message_start\n'
            'data: {"type":"message_start","message":{"usage":{"input_tokens":9}}}\n\n'
            'event: content_block_start\n'
            'data: ' + start + '\n\n'
            'event: content_block_delta\n'
            'data: ' + delta + '\n\n'
            'event: content_block_stop\n'
            'data: {"type":"content_block_stop","index":0}\n\n'
            'event: message_stop\n'
            'data: {"type":"message_stop"}\n\n'
        )
        return httpx.Response(200, content=stream.encode())

    async def scenario():
        async with dbsession.connected() as conn:
            pipeline_fixture = sample_full_pipeline()
            spec_json = pipeline_fixture.to_json()
            await store.insert_preset(
                conn,
                name=pipeline_fixture.name,
                spec_json=spec_json,
                lineage_id="lin_sample_full",
                version=1,
                is_builtin=1,
            )
            await store.set_setting(conn, "macros", json.dumps({
                "conversation_id": "test", "current_chapter_file": "chapter.md",
                "target_length": "800", "perspective_rules": "third person", "ipc_pipe_name": "test",
            }))
            provider = await store.insert_provider(
                conn,
                name="a",
                kind="anthropic",
                base_url="https://example.test/v1",
                api_key_enc=crypto.encrypt("sk-ant-test"),
            )
            session = await store.insert_session(
                conn,
                provider_id=provider["id"],
                model="claude-test",
                title="t",
                params={},
                preset_snapshot=spec_json,
            )

        chat_service.set_provider_factory(
            lambda provider_row, key: AnthropicProvider(
                key, base_url=provider_row["base_url"], client=_client(handler)
            )
        )

        chunks = []
        async for chunk in chat_service.stream_chat(session["id"], "你好"):
            chunks.append(chunk)
        return "".join(chunks)

    raw = asyncio.run(scenario())

    assert seen["url"].endswith("/v1/messages")
    assert seen["body"]["system"].strip(), "预设的 system 块必须提到顶层"
    assert all(item["role"] != "system" for item in seen["body"]["messages"])
    assert "event: done" in raw
    assert "好" in raw
