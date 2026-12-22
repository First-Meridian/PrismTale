import asyncio
import json

import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from app.db import session as dbsession, store
from app.main import create_app
from app.providers.base import Event, ProviderError, ToolCallDelta
from chat_fakes import context_of, tool, frames
from app.security import crypto
from app.services import chat, runs
from app.services.context import ContextSettings, select_history


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_DB", str(tmp_path / "logic.db"))
    monkeypatch.setenv("APP_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


class Fake:
    def __init__(self, text="answer", error=False, gate=None, capture=None):
        self.text, self.error, self.gate, self.capture = text, error, gate, capture

    async def stream(self, **kwargs):
        if self.capture is not None:
            self.capture.append(kwargs)
        tool_names = [t["function"]["name"] for t in (kwargs.get("tools") or [])]
        if "submit_summary" in tool_names:
            yield Event(type="tool_delta", tool_deltas=[ToolCallDelta(0, "sum", "submit_summary", '{"summary":' + json.dumps(self.text)[:-1])])
        elif kwargs.get("tools"):
            yield Event(type="tool_delta", tool_deltas=[ToolCallDelta(0, "reply", "submit_reply", '{"content":' + json.dumps(self.text)[:-1])])
        else:
            yield Event(type="text", text=self.text)
        if self.gate:
            await self.gate.wait()
        if self.error:
            raise ProviderError("provider_error", "test failure", True)
        if "submit_summary" in tool_names:
            yield tool("submit_summary", {"summary": self.text})
        elif kwargs.get("tools"):
            yield tool("submit_reply", {"content": self.text})


async def seed():
    async with dbsession.connected() as conn:
        p = await store.insert_provider(conn, name="first", kind="openai", base_url=None, api_key_enc=None)
        q = await store.insert_provider(conn, name="second", kind="openai", base_url=None, api_key_enc=None)
        s = await store.insert_session(conn, provider_id=p["id"], model="model-a", title="test")
    return p["id"], q["id"], s["id"]


async def finish(run_id):
    result = []
    async for frame in runs.events(run_id):
        result.append(frame)
    return "".join(result)


def durable(raw):
    return [(name, data) for name, data in frames(raw) if name != "reply_preview"]


def test_idempotency_busy_guard_and_replay(env):
    async def scenario():
        _, _, sid = await seed()
        gate = asyncio.Event()
        capture = []
        chat.set_provider_factory(lambda *_: Fake(gate=gate, capture=capture))
        body = {"text": "question", "retry_of": None}
        await runs.reserve(sid, "request-1", "chat", body)
        await runs.reserve(sid, "request-1", "chat", body)
        with pytest.raises(HTTPException) as busy:
            await runs.reserve(sid, "request-2", "chat", body)
        assert busy.value.status_code == 409
        with pytest.raises(HTTPException):
            await runs.reserve(sid, "request-1", "chat", {"text": "different"})
        gate.set()
        first = await finish("request-1")
        await runs.reserve(sid, "request-1", "chat", body)
        assert durable(await finish("request-1")) == durable(first)
        async with dbsession.connected() as conn:
            messages = await store.list_messages(conn, sid)
        assert len(capture) == 1
        assert [item["role"] for item in messages] == ["user", "assistant"]
    asyncio.run(scenario())


def test_early_cancel_retry_reuses_question_and_keeps_partial(env):
    async def scenario():
        _, _, sid = await seed()
        chat.set_provider_factory(lambda *_: Fake())
        await runs.reserve(sid, "cancel-me", "chat", {"text": "q"})
        assert await runs.stop(sid)
        await finish("cancel-me")
        async with dbsession.connected() as conn:
            assert (await runs.get_run(conn, "cancel-me"))["status"] == "cancelled"
        chat.set_provider_factory(lambda *_: Fake("partial", error=True))
        await runs.reserve(sid, "retry-1", "chat", {"text": "", "retry_of": "cancel-me"})
        assert "test failure" in await finish("retry-1")
        chat.set_provider_factory(lambda *_: Fake("recovered"))
        await runs.reserve(sid, "retry-2", "chat", {"text": "", "retry_of": "retry-1"})
        await finish("retry-2")
        async with dbsession.connected() as conn:
            all_rows = await store.list_messages(conn, sid, include_superseded=True)
            selected = await store.list_messages(conn, sid)
        assert len([row for row in all_rows if row["role"] == "user"]) == 1
        assert all(row["content"] != "partial" for row in all_rows)
        assert selected[-1]["content"] == "recovered"
    asyncio.run(scenario())


def test_regeneration_failure_preserves_selection_and_context_order(env):
    async def scenario():
        _, _, sid = await seed()
        chat.set_provider_factory(lambda *_: Fake("first answer"))
        await runs.reserve(sid, "a", "chat", {"text": "first question"})
        await finish("a")
        await runs.reserve(sid, "b", "chat", {"text": "second question"})
        await finish("b")
        async with dbsession.connected() as conn:
            original = (await store.list_messages(conn, sid))[1]
        chat.set_provider_factory(lambda *_: Fake("failed", error=True))
        await runs.reserve(sid, "bad-regen", "regenerate", {"message_id": original["id"]})
        await finish("bad-regen")
        async with dbsession.connected() as conn:
            assert (await store.get_message(conn, original["id"]))["selected"] == 1
        capture = []
        chat.set_provider_factory(lambda *_: Fake("replacement", capture=capture))
        await runs.reserve(sid, "good-regen", "regenerate", {"message_id": original["id"]})
        await finish("good-regen")
        assert [row["content"] for row in context_of(capture[0]["messages"])["messages"]] == ["first question"]
        await runs.reserve(sid, "next", "chat", {"text": "third question"})
        await finish("next")
        contents = [row["content"] for row in context_of(capture[-1]["messages"])["messages"]]
        assert contents.index("replacement") < contents.index("second question")
    asyncio.run(scenario())


def test_switch_variant_and_remove_provider_preserve_history(env):
    async def scenario():
        first, second, sid = await seed()
        capture = []
        chat.set_provider_factory(lambda *_: Fake(capture=capture))
        await runs.reserve(sid, "a", "chat", {"text": "q"})
        await finish("a")
        async with AsyncClient(transport=ASGITransport(app=create_app()), base_url="http://test") as client:
            result = await client.patch(f"/api/sessions/{sid}", json={"provider_id": second, "model": "model-b"})
            assert result.status_code == 200
            messages = (await client.get(f"/api/sessions/{sid}/messages")).json()["items"]
            original = messages[1]
            assert original["meta"]["provider_id"] == first
            await runs.reserve(sid, "b", "regenerate", {"message_id": original["id"]})
            await finish("b")
            result = await client.patch(f"/api/sessions/{sid}/messages/{original['id']}", json={"selected": True})
            assert result.status_code == 200
            assert (await client.delete(f"/api/providers/{second}")).status_code == 204
            remaining = (await client.get(f"/api/sessions/{sid}/messages")).json()["items"]
            assert len(remaining) == 3
            assert (await client.get(f"/api/sessions/{sid}")).json()["provider_id"] is None
            assert (await client.get(f"/api/sessions/{sid}/export")).status_code == 200
        assert capture[-1]["model"] == "model-b"
    asyncio.run(scenario())


def test_summary_budget_and_no_mutation_in_preview(env):
    async def scenario():
        _, _, sid = await seed()
        chat.set_provider_factory(lambda *_: Fake("answer"))
        for n in range(3):
            await runs.reserve(sid, f"q{n}", "chat", {"text": f"question {n}"})
            await finish(f"q{n}")
        async with AsyncClient(transport=ASGITransport(app=create_app()), base_url="http://test") as client:
            before = (await client.get(f"/api/sessions/{sid}/messages")).json()
            preview = await client.post(f"/api/sessions/{sid}/context/preview", json={"text": "draft"})
            assert preview.status_code == 200
            assert before == (await client.get(f"/api/sessions/{sid}/messages")).json()
            chat.set_provider_factory(lambda *_: Fake("condensed facts"))
            await runs.reserve(sid, "summary", "summary", {"keep_turns": 1})
            await finish("summary")
            config = (await client.get(f"/api/sessions/{sid}")).json()["context"]
            assert config["summary"] == "condensed facts"
            capture = []
            chat.set_provider_factory(lambda *_: Fake(capture=capture))
            await runs.reserve(sid, "after", "chat", {"text": "follow up"})
            await finish("after")
            context = context_of(capture[0]["messages"])
            contents = [row["content"] for row in context["messages"]]
            assert context["summary"] == "condensed facts"
            assert "question 0" not in contents and "question 1" not in contents
            assert "question 2" in contents
            await client.patch(f"/api/sessions/{sid}", json={"context": {"context_window": 128, "output_reserve": 64}})
            await runs.reserve(sid, "too-long", "chat", {"text": "x" * 1000})
            assert "context_limit" in await finish("too-long")
    asyncio.run(scenario())


def test_request_survives_disconnected_reader_and_restart_recovery(env):
    async def scenario():
        _, _, sid = await seed()
        gate = asyncio.Event()
        chat.set_provider_factory(lambda *_: Fake("partial", gate=gate))
        await runs.reserve(sid, "live", "chat", {"text": "q"})
        reader = runs.events("live")
        await anext(reader)
        await reader.aclose()
        gate.set()
        assert "done" in await finish("live")
        async with dbsession.connected() as conn:
            await conn.execute("INSERT INTO chat_runs(id,session_id,kind,body_json,status,created_at,updated_at) VALUES ('orphan',?,'chat','{}','preparing',0,0)", (sid,))
            await conn.commit()
        await runs.recover()
        async with dbsession.connected() as conn:
            assert (await runs.get_run(conn, "orphan"))["status"] == "interrupted"
        assert "interrupted" in await finish("orphan")
    asyncio.run(scenario())


def test_context_exclusion_and_recent_turns():
    rows = [
        {"id": "u1", "seq": 1, "role": "user", "content": "q1", "excluded": 1},
        {"id": "a1", "seq": 2, "role": "assistant", "content": "a1", "reply_to_id": "u1"},
        {"id": "u2", "seq": 3, "role": "user", "content": "q2"},
        {"id": "a2", "seq": 4, "role": "assistant", "content": "a2", "reply_to_id": "u2"},
        {"id": "u3", "seq": 5, "role": "user", "content": "q3"},
    ]
    assert [row["id"] for row in select_history(rows, ContextSettings())] == ["u2", "a2", "u3"]
    assert [row["id"] for row in select_history(rows, ContextSettings(max_turns=1))] == ["u3"]


def test_active_run_blocks_connection_mutations_and_provider_migration(env):
    async def scenario():
        p, q, sid = await seed()
        gate = asyncio.Event()
        chat.set_provider_factory(lambda *_: Fake(gate=gate))
        await runs.reserve(sid, "busy", "chat", {"text": "question"})
        async with AsyncClient(transport=ASGITransport(app=create_app()), base_url="http://test") as client:
            assert (await client.patch(f"/api/sessions/{sid}", json={"provider_id": q, "model": "next"})).status_code == 409
            assert (await client.patch(f"/api/providers/{p}", json={"enabled": False})).status_code == 409
            assert (await client.delete(f"/api/providers/{p}")).status_code == 409
            assert (await client.delete(f"/api/sessions/{sid}")).status_code == 409
            gate.set()
            await finish("busy")
            assert (await client.patch(f"/api/providers/{p}", json={"enabled": False})).status_code == 200
            response = await client.post(f"/api/sessions/{sid}/chat", json={"text": "blocked"})
            assert response.status_code == 400
            response = await client.post(f"/api/providers/{p}/migrate", json={"target_provider_id": q, "model": "model-b"})
            assert response.json()["migrated"] == 1
            session = (await client.get(f"/api/sessions/{sid}")).json()
            assert session["provider_id"] == q and session["model"] == "model-b"
            assert (await client.delete(f"/api/providers/{p}")).status_code == 204
            history = (await client.get(f"/api/sessions/{sid}/messages")).json()["items"]
            assert len(history) == 2 and history[-1]["meta"]["provider_name"] == "first"
    asyncio.run(scenario())


def test_empty_regeneration_does_not_replace_selected_reply(env):
    async def scenario():
        _, _, sid = await seed()
        chat.set_provider_factory(lambda *_: Fake("original"))
        await runs.reserve(sid, "q", "chat", {"text": "question"})
        await finish("q")
        async with dbsession.connected() as conn:
            original = (await store.list_messages(conn, sid))[-1]
        chat.set_provider_factory(lambda *_: Fake(""))
        await runs.reserve(sid, "empty", "regenerate", {"message_id": original["id"]})
        assert "reply_protocol" in await finish("empty")
        async with dbsession.connected() as conn:
            assert (await store.list_messages(conn, sid))[-1]["id"] == original["id"]
    asyncio.run(scenario())


def test_api_replay_requires_matching_request_and_all_versions_export(env):
    async def scenario():
        _, _, sid = await seed()
        chat.set_provider_factory(lambda *_: Fake())
        async with AsyncClient(transport=ASGITransport(app=create_app()), base_url="http://test") as client:
            body = {"text": "question", "request_id": "http-request"}
            first = await client.post(f"/api/sessions/{sid}/chat", json=body)
            replay = await client.post(f"/api/sessions/{sid}/chat", json=body)
            assert durable(first.text) == durable(replay.text)
            assert "done" in first.text
            messages = (await client.get(f"/api/sessions/{sid}/messages")).json()["items"]
            await client.post(f"/api/sessions/{sid}/regenerate", json={"message_id": messages[-1]["id"], "request_id": "http-regenerate"})
            exported = (await client.get(f"/api/sessions/{sid}/export?format=json")).json()
            assert len(exported["messages"]) == 2 and len(exported["all_messages"]) == 3
            assert sum(item["selected"] for item in exported["all_messages"] if item["role"] == "assistant") == 1
            assert durable((await client.get(f"/api/sessions/{sid}/runs/http-request/events")).text) == durable(first.text)
    asyncio.run(scenario())


def test_restart_after_terminal_event_keeps_completed_status(env):
    async def scenario():
        _, _, sid = await seed()
        async with dbsession.connected() as conn:
            await conn.execute("INSERT INTO chat_runs(id,session_id,kind,body_json,status,created_at,updated_at) VALUES ('finished',?,'summary','{}','running',0,0)", (sid,))
            await runs.emit(conn, "finished", "done", {"message_id": "", "cancelled": False})
        await runs.recover()
        async with dbsession.connected() as conn:
            assert (await runs.get_run(conn, "finished"))["status"] == "done"
        replay = await finish("finished")
        assert "interrupted" not in replay
    asyncio.run(scenario())


def test_force_cancel_unresponsive_provider_preserves_one_partial_variant(env):
    async def scenario():
        _, _, sid = await seed()
        gate = asyncio.Event()
        chat.set_provider_factory(lambda *_: Fake("partial text", gate=gate))
        await runs.reserve(sid, "slow", "chat", {"text": "question"})
        reader = runs.events("slow")
        async for frame in reader:
            if "event: reply_preview" in frame:
                break
        await reader.aclose()
        assert await runs.stop(sid)
        await asyncio.wait_for(finish("slow"), timeout=5)
        async with dbsession.connected() as conn:
            messages = await store.list_messages(conn, sid, include_superseded=True)
            assert len(messages) == 1
            assert messages[-1]["content"] == "question"
            assert (await runs.get_run(conn, "slow"))["status"] == "cancelled"
    asyncio.run(scenario())
