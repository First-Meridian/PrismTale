"""Chat turn behaviour, exercised with a fake provider (no network)."""

import asyncio
import json
from typing import List, Tuple

import pytest
from cryptography.fernet import Fernet

from loom_server.db import session as dbsession
from loom_server.db import store
from loom_server.providers.base import Capabilities, Event, ProviderError, ToolCallDelta
from chat_fakes import context_of, tool
from loom_server.security import crypto
from loom_server.services import cancel as cancel_registry
from loom_server.services import chat as chat_service


class FakeProvider:
    capabilities = Capabilities()

    def __init__(self, chunks: List[str], error=None, delay: float = 0.0, capture=None) -> None:
        self.chunks = chunks
        self.error = error
        self.delay = delay
        self.capture = capture

    async def stream(self, *, model, messages, params=None, cancel=None, tools=None, tool_choice=None):
        if self.capture is not None:
            self.capture.append([dict(message) for message in messages])
        for index, chunk in enumerate(self.chunks):
            if cancel is not None and cancel.is_set():
                return
            yield Event(type="tool_delta", tool_deltas=[ToolCallDelta(0, "reply", "submit_reply",
                        ('{"content":"' if index == 0 else '') + json.dumps(chunk)[1:-1])])
            if self.delay:
                await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error
        yield tool("submit_reply", {"content": "".join(self.chunks)})
        yield Event(
            type="usage",
            usage={"prompt_tokens": 3, "completion_tokens": len(self.chunks)},
        )


def parse_sse(raw: str) -> List[Tuple[str, dict]]:
    events: List[Tuple[str, dict]] = []
    for block in raw.split("\n\n"):
        if not block.strip():
            continue
        name, data = None, None
        for line in block.splitlines():
            if line.startswith("event:"):
                name = line[6:].strip()
            elif line.startswith("data:"):
                data = json.loads(line[5:].strip())
        if name:
            events.append((name, data or {}))
    return events


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "loom.db"))
    monkeypatch.setenv("LOOM_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield
    chat_service.reset_provider_factory()


def _seed() -> Tuple[str, str]:
    """provider_id, session_id"""

    async def scenario():
        async with dbsession.connected() as conn:
            provider = await store.insert_provider(
                conn, name="t", kind="openai", base_url=None, api_key_enc=crypto.encrypt("sk-test")
            )
            session = await store.insert_session(
                conn, provider_id=provider["id"], model="gpt-4o-mini", title="t"
            )
        return provider["id"], session["id"]

    return asyncio.run(scenario())


def _logs(session_id: str) -> List[dict]:
    async def scenario():
        async with dbsession.connected() as conn:
            return await store.list_logs(conn, session_id)

    return asyncio.run(scenario())


def _messages(session_id: str) -> List[dict]:
    async def scenario():
        async with dbsession.connected() as conn:
            return await store.list_messages(conn, session_id)

    return asyncio.run(scenario())


def _run_turn(session_id: str, text: str) -> List[Tuple[str, dict]]:
    async def scenario():
        chunks = []
        async for chunk in chat_service.stream_chat(session_id, text):
            chunks.append(chunk)
        return "".join(chunks)

    return parse_sse(asyncio.run(scenario()))


def test_chat_persists_messages_and_log(env):
    _, session_id = _seed()
    chat_service.set_provider_factory(lambda row, key: FakeProvider(["你", "好"]))

    events = _run_turn(session_id, "hi")
    kinds = [name for name, _ in events]
    assert kinds[0] == "meta"
    assert "delta" in kinds
    assert kinds[-1] == "done"

    text = "".join(data["text"] for name, data in events if name == "delta")
    assert text == "你好"

    done = [data for name, data in events if name == "done"][0]
    assert done["cancelled"] is False
    assert done["message_id"]

    messages = _messages(session_id)
    assert [row["role"] for row in messages] == ["user", "assistant"]
    assert messages[0]["content"] == "hi"
    assert messages[1]["content"] == "你好"

    logs = _logs(session_id)
    assert logs[-1]["status"] == "done"
    assert logs[-1]["completion_tokens"] == 2


def test_stop_marks_cancelled_and_done_flag(env):
    _, session_id = _seed()
    chat_service.set_provider_factory(
        lambda row, key: FakeProvider([str(i) for i in range(50)], delay=0.01)
    )

    async def scenario():
        prep = await chat_service.prepare_turn(session_id, "go")
        events = []
        async for chunk in chat_service.stream_turn(prep):
            events.append(chunk)
            if len(events) == 3:  # meta + 2 deltas
                cancel_registry.request_cancel(session_id)
        return "".join(events)

    events = parse_sse(asyncio.run(scenario()))
    done = [data for name, data in events if name == "done"]
    assert done and done[0]["cancelled"] is True

    logs = _logs(session_id)
    assert logs[-1]["status"] == "cancelled"


def test_regenerate_supersedes_old_message(env):
    _, session_id = _seed()
    chat_service.set_provider_factory(lambda row, key: FakeProvider(["第一版"]))

    _run_turn(session_id, "第一问")
    _run_turn(session_id, "第二问")
    before = _messages(session_id)
    assert [row["role"] for row in before] == ["user", "assistant", "user", "assistant"]

    target = before[-1]["id"]
    chat_service.set_provider_factory(lambda row, key: FakeProvider(["第二版"]))

    async def scenario():
        chunks = []
        async for chunk in chat_service.stream_regenerate(session_id, target):
            chunks.append(chunk)
        return "".join(chunks)

    parse_sse(asyncio.run(scenario()))
    after = _messages(session_id)

    assert len(after) == len(before)  # superseded is filtered, new one appended
    assert all(row["id"] != target for row in after)
    assert after[-1]["role"] == "assistant"
    assert after[-1]["content"] == "第二版"

    # the row itself still exists for audit (M5 inspector)
    async def raw():
        async with dbsession.connected() as conn:
            return await store.list_messages(conn, session_id, include_superseded=True)

    assert any(row["id"] == target for row in asyncio.run(raw()))


def test_long_input_is_stored_verbatim(env):
    _, session_id = _seed()
    chat_service.set_provider_factory(lambda row, key: FakeProvider(["ok"]))

    text = "长" * 1990 + "ENDOFINPUT"
    _run_turn(session_id, text)

    user = [row for row in _messages(session_id) if row["role"] == "user"][0]
    assert user["content"] == text
    assert len(user["content"]) == 2000


def test_provider_error_becomes_error_event_and_log(env):
    _, session_id = _seed()
    chat_service.set_provider_factory(
        lambda row, key: FakeProvider(["部分"], error=ProviderError("auth_error", "Incorrect API key"))
    )

    events = _run_turn(session_id, "hi")
    codes = [data.get("code") for name, data in events if name == "error"]
    assert codes == ["auth_error"]
    assert not any(name == "done" for name, _ in events)

    logs = _logs(session_id)
    assert logs[-1]["status"] == "error"
    assert "Incorrect API key" in (logs[-1]["error"] or "")


def test_log_detail_exposes_the_payload(env):
    """Inspector must show exactly what was sent, not a summary."""
    from httpx import ASGITransport, AsyncClient

    from loom_server.main import create_app

    _, session_id = _seed()
    chat_service.set_provider_factory(lambda row, key: FakeProvider(["ok"]))
    _run_turn(session_id, "你好")

    log_id = _logs(session_id)[-1]["id"]

    async def scenario():
        transport = ASGITransport(app=create_app())
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.get("/api/logs/%s" % log_id)

    response = asyncio.run(scenario())
    assert response.status_code == 200
    body = response.json()
    assert body["request"]["messages"][0]["role"] == "system"
    assert context_of(body["request"]["messages"])["messages"][-1]["content"] == "你好"
    assert body["status"] == "done"


def test_session_export_markdown_and_json(env):
    from httpx import ASGITransport, AsyncClient

    from loom_server.main import create_app

    _, session_id = _seed()
    chat_service.set_provider_factory(lambda row, key: FakeProvider(["答复"]))
    _run_turn(session_id, "问题")

    async def scenario():
        transport = ASGITransport(app=create_app())
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            markdown = await client.get("/api/sessions/%s/export" % session_id)
            dumped = await client.get(
                "/api/sessions/%s/export?format=json" % session_id
            )
            return markdown, dumped

    markdown, dumped = asyncio.run(scenario())
    assert markdown.status_code == 200
    assert "text/markdown" in markdown.headers["content-type"]
    assert "## user" in markdown.text and "问题" in markdown.text
    assert "## assistant" in markdown.text

    assert dumped.status_code == 200
    body = dumped.json()
    assert [item["role"] for item in body["messages"]] == ["user", "assistant"]
    assert body["session"]["id"] == session_id


def test_session_can_be_renamed(env):
    from httpx import ASGITransport, AsyncClient

    from loom_server.main import create_app

    _, session_id = _seed()

    async def scenario():
        transport = ASGITransport(app=create_app())
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.patch("/api/sessions/%s" % session_id, json={"title": "新名字"})

    response = asyncio.run(scenario())
    assert response.status_code == 200
    assert response.json()["title"] == "新名字"


def test_delete_session_removes_its_messages_and_logs(env):
    from httpx import ASGITransport, AsyncClient

    from loom_server.db import store
    from loom_server.main import create_app

    _, session_id = _seed()
    chat_service.set_provider_factory(lambda row, key: FakeProvider(["ok"]))
    _run_turn(session_id, "hi")

    async def scenario():
        transport = ASGITransport(app=create_app())
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            deleted = await client.delete("/api/sessions/%s" % session_id)
            missing = await client.delete("/api/sessions/%s" % session_id)
            gone = await client.get("/api/sessions/%s/messages" % session_id)
            async with dbsession.connected() as conn:
                messages = await store.list_messages(conn, session_id)
                logs = await store.list_logs(conn, session_id)
            return deleted, missing, gone, messages, logs

    deleted, missing, gone, messages, logs = asyncio.run(scenario())
    assert deleted.status_code == 204
    assert missing.status_code == 404
    assert gone.status_code == 404, "会话没了，消息接口也应当 404"
    assert messages == [] and logs == []


def test_bulk_delete_sessions(env):
    from httpx import ASGITransport, AsyncClient

    from loom_server.main import create_app

    _, first = _seed()
    _, second = _seed()

    async def scenario():
        transport = ASGITransport(app=create_app())
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            response = await client.post(
                "/api/sessions/bulk-delete",
                json={"ids": [first, second, "sess_missing", first]},
            )
            listing = await client.get("/api/sessions")
            return response, listing

    response, listing = asyncio.run(scenario())
    assert response.status_code == 200
    assert response.json()["deleted"] == 2, "重复 id 与不存在的 id 都不该计数"
    assert listing.json()["items"] == []


def test_provider_http_shape_never_leaks_key(env):
    from httpx import ASGITransport, AsyncClient

    from loom_server.main import create_app

    app = create_app()

    async def scenario():
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            created = await client.post(
                "/api/providers",
                json={"name": "x", "kind": "openai", "api_key": "sk-leak-me-please-123456", "base_url": None},
            )
            listed = await client.get("/api/providers")
            return created, listed

    created, listed = asyncio.run(scenario())
    assert created.status_code == 201
    payload = created.json()
    assert payload["api_key_set"] is True
    assert "api_key" not in payload
    assert "api_key_enc" not in payload
    assert "sk-leak-me" not in created.text
    assert "sk-leak-me" not in listed.text


def test_chat_payload_matches_frozen_snapshot(env):
    """The exact frozen blocks, with current history, must reach the provider."""
    from httpx import ASGITransport, AsyncClient

    from _preset_fixtures import sample_full_pipeline
    from loom_server.db import store
    from loom_server.main import create_app
    from loom_engine import Pipeline, assemble

    async def scenario():
        async with dbsession.connected() as conn:
            pipeline_fixture = sample_full_pipeline()
            created_preset = await store.insert_preset(
                conn,
                name=pipeline_fixture.name,
                spec_json=pipeline_fixture.to_json(),
                lineage_id="lin_sample_full",
                version=1,
                is_builtin=1,
            )
            preset_id = created_preset["id"]
            await store.set_setting(conn, "macros", json.dumps({
                "conversation_id": "test", "current_chapter_file": "chapter.md",
                "target_length": "800", "perspective_rules": "third person", "ipc_pipe_name": "test",
            }))

        transport = ASGITransport(app=create_app())
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            provider = (
                await client.post(
                    "/api/providers",
                    json={"name": "p", "kind": "openai", "api_key": "sk-test", "base_url": None},
                )
            ).json()
            session = (
                await client.post(
                    "/api/sessions",
                    json={
                        "provider_id": provider["id"],
                        "model": "gpt-4o-mini",
                        "preset_id": preset_id,
                        "seed": 42,
                    },
                )
            ).json()

        captured: List[List[dict]] = []
        chat_service.set_provider_factory(
            lambda row, key: FakeProvider(["ok"], capture=captured)
        )
        async for _chunk in chat_service.stream_chat(session["id"], "你好"):
            pass

        async with dbsession.connected() as conn:
            logs = await store.list_logs(conn, session["id"])
            request = json.loads(logs[-1]["request_json"])
            row = await store.get_session(conn, session["id"])
            frozen = json.loads(row["preset_frozen_json"])
            from loom_server.services import tool_chat
            pipeline = Pipeline.from_dict(frozen["pipeline"])
            pipeline.prefill = {}
            result = assemble(pipeline, [], literal=True)
            preview = tool_chat.expand_messages(result.messages, json.dumps(context_of(request["messages"]), ensure_ascii=False, separators=(",", ":")))
            preview = tool_chat.ensure_tool_turns(preview)
        return session, captured, request, preview

    session, captured, request, preview = asyncio.run(scenario())

    assert session["preset_id"] and session["seed"] == 42
    assert request["assembled"] is True
    assert request["seed"] == 42, "所有轮次沿用创建时的随机结果"

    sent = [(message["role"], message["content"]) for message in captured[0]]
    shown = [(message["role"], message["content"]) for message in preview]
    assert sent == shown, "预览与真实 payload 必须逐条一致"
    assert len(sent) > 5 and sent[0][0] == "system"
