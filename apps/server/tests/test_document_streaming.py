import asyncio
import json

import httpx
import pytest

from app.db import documents, session as dbsession, store
from app.providers.base import Event, ProviderError, ToolCall, ToolCallDelta
from app.providers.openai import OpenAIProvider
from app.services import chat, runs
from chat_fakes import Model, client, document, frames, setup, tool


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_DB", str(tmp_path / "streaming.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


async def through_preview(reader):
    received = []
    while True:
        frame = await asyncio.wait_for(anext(reader), 3)
        received.append(frame)
        if "event: reply_preview\n" in frame:
            return received


def wire(arguments, name=None):
    function = {"arguments": arguments}
    if name:
        function["name"] = name
    delta = {"index": 0, "function": function}
    if name:
        delta.update(id="id_" + name, type="function")
    return ("data: " + json.dumps({"choices": [{"delta": {"tool_calls": [delta]}}]}) + "\n\n").encode()


def test_openai_arguments_reach_frontend_before_commit_and_resume_without_duplicate_body():
    async def scenario():
        more, finish = asyncio.Event(), asyncio.Event()
        first, second = '第一段\n🌱', '\n第二段 "quoted" \\path\n```python\npass\n```'
        calls = []

        class WireStream(httpx.AsyncByteStream):
            async def __aiter__(self):
                prefix = '{"content":' + json.dumps(first, ensure_ascii=True)[:-1]
                # Fragment even JSON escapes to exercise the real provider adapter.
                for index, character in enumerate(prefix):
                    yield wire(character, "submit_reply" if index == 0 else None)
                await more.wait()
                yield wire(json.dumps(second, ensure_ascii=True)[1:-1])
                await finish.wait()
                yield wire('"}')
                yield b'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":7}}\n\n'
                yield b'data: [DONE]\n\n'

        async def upstream(request):
            body = json.loads(request.content)
            calls.append(body)
            if body["tool_choice"]["function"]["name"] == "read_context":
                return httpx.Response(200, content=wire("{}", "read_context") + b'data: [DONE]\n\n')
            return httpx.Response(200, stream=WireStream())

        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as transport:
            provider = OpenAIProvider(api_key="test", client=transport)
            chat.set_provider_factory(lambda *_: provider)
            async with client() as http:
                sid = (await setup(http, document_mode=True))["id"]
                path = f"/api/sessions/{sid}"
                await runs.reserve(sid, "live", "chat", {"text": "question"})
                reader = runs.events("live")
                initial = await through_preview(reader)
                assert frames("".join(initial))[-1] == ("reply_preview", {"text": first, "reset": True})
                assert not initial[-1].startswith("id:")
                assert [row["content"] for row in await document(http, sid)] == ["question"]
                trace = (await http.get(path + "/runs/live/trace")).json()
                assert trace["run"]["message_id"] is None and trace["run"]["status"] == "running"
                assert all(item["event"] != "reply_preview" for item in trace["events"])
                assert first not in json.dumps(trace, ensure_ascii=False)
                cursor = max(int(frame.splitlines()[0][4:]) for frame in initial if frame.startswith("id:"))
                await reader.aclose()

                resumed = runs.events("live", after=cursor)
                prefix = await through_preview(resumed)
                assert frames("".join(prefix))[-1] == ("reply_preview", {"text": first, "reset": True})
                more.set()
                next_chunk = await through_preview(resumed)
                assert frames("".join(next_chunk))[-1] == ("reply_preview", {"text": second, "reset": False})
                assert len(await document(http, sid)) == 1
                finish.set()
                tail = "".join([frame async for frame in resumed])
                assert [data["text"] for event, data in frames(tail) if event == "delta"] == [first + second]
                assert frames(tail)[-1][0] == "done" and "event: reply_preview" not in tail
                assert (await document(http, sid))[-1]["content"] == first + second
                assert "live" not in runs._previews and len(calls) == 1
                replay = (await http.get(path + "/runs/live/events")).text
                assert "event: reply_preview" not in replay
                assert [data["text"] for event, data in frames(replay) if event == "delta"] == [first + second]
                async with dbsession.connected() as conn:
                    assert not await (await conn.execute("SELECT 1 FROM chat_run_events WHERE event='reply_preview'")).fetchone()
    asyncio.run(scenario())


@pytest.mark.parametrize("kind", ["gemini", "anthropic"])
def test_simulated_tool_protocol_streams_decoded_content_only(kind):
    async def scenario():
        release = asyncio.Event()

        class Simulated:
            async def stream(self, **request):
                for character in '```tool\n{"name":"submit_reply","args":{"content":"hello\\n\\ud83c\\udf31':
                    yield Event(type="text", text=character)
                await release.wait()
                yield Event(type="text", text=' world"}}\n```')

        chat.set_provider_factory(lambda *_: Simulated())
        async with dbsession.connected() as conn:
            from prompt_engine import Fragment, Layer, Pipeline
            sim_pipe = Pipeline(
                id="sim_tools",
                name="Simulated Tools",
                layers=[Layer(id="sys", name="Sys", fragments=[Fragment(id="f1", name="Sys", content="sys")])],
                tools={"mode": "simulated"},
                protocol="tool_context",
            )
            preset_row = await store.insert_preset(conn, name="Simulated Tools", spec_json=sim_pipe.to_json(), lineage_id="sim", version=1)
        async with client() as http:
            sid = (await setup(http, kind=kind, preset_id=preset_row["id"], document_mode=True))["id"]
            await runs.reserve(sid, "simulated", "chat", {"text": "question"})
            reader = runs.events("simulated")
            initial = frames("".join(await through_preview(reader)))
            assert initial[-1] == ("reply_preview", {"text": "hello\n🌱", "reset": True})
            assert len(await document(http, sid)) == 1
            release.set()
            tail = frames("".join([frame async for frame in reader]))
            assert tail[-1][0] == "done"
            assert (await document(http, sid))[-1]["content"] == "hello\n🌱 world"
    asyncio.run(scenario())


@pytest.mark.parametrize("failure", ["cancel", "upstream", "malformed", "write", "parallel"])
def test_failed_preview_never_enters_document_or_context_and_retry_keeps_one_question(monkeypatch, failure):
    original_append = store.insert_message

    async def failed_append(conn, **kwargs):
        if kwargs["role"] == "assistant":
            raise OSError("write failed")
        return await original_append(conn, **kwargs)

    async def scenario():
        release = asyncio.Event()

        class Paused:
            async def stream(self, **request):
                if request["tool_choice"]["function"]["name"] == "read_context":
                    yield tool("read_context", {})
                    return
                yield Event(type="tool_delta", tool_deltas=[ToolCallDelta(0, "write", "submit_reply", '{"content":"UNSAVED')])
                await release.wait()
                if failure == "upstream":
                    raise ProviderError("provider_error", "network failed", True)
                if failure == "malformed":
                    yield Event(type="tool_call", tool_calls=[ToolCall("write", "submit_reply", '{"content":"UNSAVED')])
                elif failure == "parallel":
                    yield Event(type="tool_call", tool_calls=[ToolCall("write", "submit_reply", '{"content":"UNSAVED"}'),
                                                              ToolCall("extra", "read_context", "{}")])
                else:
                    yield tool("submit_reply", {"content": "UNSAVED"})

        chat.set_provider_factory(lambda *_: Paused())
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            await runs.reserve(sid, "failed", "chat", {"text": "question"})
            reader = runs.events("failed")
            assert frames("".join(await through_preview(reader)))[-1][1]["text"] == "UNSAVED"
            if failure == "cancel":
                assert await runs.stop(sid)
            if failure == "write":
                monkeypatch.setattr(store, "insert_message", failed_append)
            release.set()
            tail = frames("".join([frame async for frame in reader]))
            assert tail[-1][0] == ("done" if failure == "cancel" else "error")
            assert not any(event in ("reply_committed", "delta") for event, _ in tail)
            assert [row["content"] for row in await document(http, sid)] == ["question"]
            assert "failed" not in runs._previews
            assert "UNSAVED" not in (await http.get(path + "/runs/failed/events")).text
            monkeypatch.setattr(store, "insert_message", original_append)
            model = Model()
            chat.set_provider_factory(lambda *_: model)
            retry = await http.post(path + "/chat", json={"retry_of": "failed"})
            assert frames(retry.text)[-1][0] == "done"
            assert [row["content"] for row in model.contexts[0]] == ["question"]
            assert len(await document(http, sid)) == 2 and len(model.calls) == 1
    asyncio.run(scenario())


def test_restart_does_not_recover_preview_as_an_assistant_message():
    async def scenario():
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            async with dbsession.connected() as conn:
                user = await store.insert_message(conn, session_id=sid, role="user", content="question")
                await conn.execute("INSERT INTO chat_runs(id,session_id,kind,body_json,user_message_id,document_mode,status,created_at,updated_at) VALUES ('crashed',?,'chat','{}',?,1,'running',0,0)",
                                   (sid, user["id"]))
                await conn.commit()
            await runs.recover()
            result = await http.get(f"/api/sessions/{sid}/runs/crashed/events")
            assert frames(result.text)[-1][1]["code"] == "interrupted"
            assert [row["role"] for row in await document(http, sid)] == ["user"]
    asyncio.run(scenario())
