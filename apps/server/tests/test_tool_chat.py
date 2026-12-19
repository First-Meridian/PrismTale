import asyncio
import json

import pytest
from loom_engine import Fragment, Injection, Layer, Pipeline

from loom_server.db import documents, session as dbsession, store
from loom_server.providers.base import Event, ToolCall
from loom_server.services import chat, runs, tool_chat
from chat_fakes import Model, client, context_of, document, frames, setup, tool


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "tool-context.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


async def save_preset(pipeline):
    async with dbsession.connected() as conn:
        row = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="test", version=1)
    return row["id"]


@pytest.mark.parametrize("kind", ["openai", "gemini", "anthropic"])
def test_single_request_context_submit_replay_no_document_or_reader(kind, monkeypatch):
    async def forbidden(*args, **kwargs):
        raise AssertionError("Document IO must not run")
    monkeypatch.setattr(documents, "enable", forbidden)
    monkeypatch.setattr(documents, "append_if_enabled", forbidden)

    async def scenario():
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            session = await setup(http, kind=kind)
            sid, path = session["id"], "/api/sessions/" + session["id"]
            async with dbsession.connected() as conn:
                await store.update_session(conn, sid, {"params_json": json.dumps({"document_reader": {"provider_id": "deleted", "model": "old-reader"}})})
            text = 'Question\n"quoted"\x00🌱 {{macro}}'
            body = {"request_id": "one", "text": text}
            result = await http.post(path + "/chat", json=body)
            events = frames(result.text)
            assert events[-1][0] == "done", result.text
            assert len(model.calls) == 1
            assert [row["content"] for row in model.contexts[0]] == [text]
            assert model.calls[0]["messages"][-1]["role"] == "system"
            assert all(message["content"] != text for message in model.calls[0]["messages"])
            assert "UNCOMMITTED" not in result.text
            names = [name for name, _ in events]
            assert names[:3] == ["input_saved", "meta", "context_prepared"]
            assert names.count("model_request") == 1 and names.count("tool_call") == 1
            assert names[-2:] == ["reply_committed", "done"]
            assert "read_context" not in result.text and "document_written" not in result.text
            durable = [(name, data) for name, data in events if name != "reply_preview"]
            assert frames((await http.post(path + "/chat", json=body)).text) == durable
            assert frames((await http.get(path + "/runs/one/events")).text) == durable
            assert (await http.post(path + "/chat", json={**body, "text": "changed"})).status_code == 409
            retry = await http.post(path + "/chat", json={"retry_of": "one"})
            assert frames(retry.text)[-1] == events[-1] and len(model.calls) == 1
            await http.post(path + "/chat", json={"text": "next"})
            assert [row["content"] for row in model.contexts[-1]] == [text, model.reply, "next"]
            async with dbsession.connected() as conn:
                assert not await (await conn.execute("SELECT 1 FROM session_documents")).fetchone()
                raw = await (await conn.execute("SELECT content,document_offset FROM messages WHERE session_id=? ORDER BY seq", (sid,))).fetchall()
                assert raw[0]["content"] == text and all(row["document_offset"] is None for row in raw)
                log = (await store.list_logs(conn, sid))[-1]
                payload = json.loads(log["request_json"])
                assert payload["messages"] == model.calls[-1]["messages"] and "history" not in payload
    asyncio.run(scenario())


@pytest.mark.parametrize("merge", ["keep", "merge"])
@pytest.mark.parametrize("layer_slot", [False, True])
def test_context_slot_splits_same_layer_and_preview_matches_wire(merge, layer_slot):
    async def scenario():
        before = Fragment(id="before", name="Before", content="BEFORE", order=0)
        slot = Fragment(id="slot", name="Context", fill_field="" if layer_slot else "conversation_context", order=1)
        after = Fragment(id="after", name="After", content="AFTER", order=2)
        layers = [Layer(id="all", name="All", fragments=[before, slot, after])]
        if layer_slot:
            layers = [Layer(id="before", name="Before", fragments=[before]),
                      Layer(id="slot", name="Context", fill_field="conversation_context", fragments=[slot]),
                      Layer(id="after", name="After", fragments=[after])]
        pipeline = Pipeline(id="p", name="Position", layers=layers, system_mode=merge,
                            prefill={"enabled": True, "text": "IGNORED PREFILL"},
                            tools={"mode": "native", "choice": "old_tool", "bindings": [{"name": "old_tool"}]})
        pid = await save_preset(pipeline)
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            session = await setup(http, preset_id=pid)
            result = await http.post(f"/api/sessions/{session['id']}/chat", json={"text": "QUESTION"})
            assert frames(result.text)[-1][0] == "done", result.text
            sent = model.calls[0]["messages"]
            expected_roles = ["system", "user", "assistant", "tool", "system"] + ([] if merge == "merge" else ["system"])
            assert [message["role"] for message in sent] == expected_roles
            assert sent[0]["content"] == "BEFORE"
            assert sent[4]["content"] == ("AFTER\n\n" + tool_chat.GUIDE if merge == "merge" else "AFTER")
            assert sent[1]["content"] == tool_chat.CONTEXT_REQUEST
            assert sent[2]["tool_calls"][0]["id"] == sent[3]["tool_call_id"]
            assert "IGNORED PREFILL" not in str(sent)
            history = model.contexts[0]
            preview = (await http.post("/api/presets/preview", json={"spec": pipeline.to_dict(), "history": history})).json()
            shown = [{key: value for key, value in message.items() if key in ("role", "content", "tool_calls", "tool_call_id") and value is not None}
                     for message in preview["messages"]]
            assert sent == shown
            frozen = (await http.get(f"/api/sessions/{session['id']}/preset")).json()["pipeline"]
            assert next(f for layer in frozen["layers"] for f in layer["fragments"] if f["id"] == "slot")["content"] == ""
    asyncio.run(scenario())


@pytest.mark.parametrize("anchor", ["start", "pre_history", "post_history", "end", "depth"])
def test_slot_anchor_and_depth_positions_are_honored(anchor):
    async def scenario():
        injection = Injection(mode="depth", depth=1) if anchor == "depth" else Injection(mode="anchor", anchor=anchor)
        pipeline = Pipeline(id="p", name="Anchor", layers=[
            Layer(id="before", name="Before", collapse="never", fragments=[Fragment(id="before", name="Before", content="B", order=0)]),
            Layer(id="after", name="After", collapse="never", fragments=[Fragment(id="after", name="After", content="A", order=2)]),
            Layer(id="context", name="Context", injection=injection,
                  fragments=[Fragment(id="ctx", name="Context", order=1, fill_field="conversation_context")])])
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            session = await setup(http, preset_id=await save_preset(pipeline))
            await http.post(f"/api/sessions/{session['id']}/chat", json={"text": "Q"})
            sent = model.calls[0]["messages"]
            position = next(i for i, message in enumerate(sent) if message["role"] == "tool")
            assert position == (2 if anchor in ("start", "pre_history") else 3 if anchor == "depth" else 4)
            assert sent[position - 2]["role"] == "user"
            assert sent[position - 1]["tool_calls"][0]["id"] == sent[position]["tool_call_id"]
    asyncio.run(scenario())


@pytest.mark.parametrize("problem", ["duplicate", "nonempty", "disabled"])
def test_bad_context_slot_rejected_by_save_preview_and_create(problem):
    async def scenario():
        slot = Fragment(id="ctx", name="Context", fill_field="conversation_context")
        pipeline = Pipeline(id="p", name="test", layers=[Layer(id="l", name="l", fragments=[slot])])
        if problem == "duplicate": pipeline.layers[0].fragments.append(Fragment(id="other", name="Other", fill_field="conversation_context"))
        if problem == "nonempty": slot.content = "manual"
        if problem == "disabled": slot.enabled = False
        pid = await save_preset(pipeline)
        async with client() as http:
            session = await setup(http)
            for url, body in [("/api/presets/preview", {"spec": pipeline.to_dict()}),
                              ("/api/presets", {"preset_id": pid, "spec": pipeline.to_dict()}),
                              ("/api/sessions", {"provider_id": session["provider_id"], "model": "m", "preset_id": pid})]:
                response = await http.post(url, json=body)
                assert response.status_code == 422, response.text
    asyncio.run(scenario())


@pytest.mark.parametrize("args", [None, [], {}, {"content": ""}, {"content": "  "}, {"content": 1}, {"content": "x", "extra": True}])
def test_invalid_reply_never_persists_assistant(args):
    async def scenario():
        class Invalid:
            async def stream(self, **request):
                yield tool("submit_reply", args)
        chat.set_provider_factory(lambda *_: Invalid())
        async with client() as http:
            session = await setup(http)
            result = await http.post(f"/api/sessions/{session['id']}/chat", json={"text": "question"})
            assert frames(result.text)[-1][1]["code"] == "reply_protocol"
            assert len(await document(http, session["id"])) == 1
    asyncio.run(scenario())


def test_input_saved_before_model_and_budget_uses_actual_tool_payload():
    async def scenario():
        sid = ""
        class Checking(Model):
            async def stream(self, **request):
                async with dbsession.connected() as conn:
                    run = await runs.get_run(conn, "checked")
                    assert (await store.get_message(conn, run["user_message_id"]))["content"] == "question"
                    assert (await (await conn.execute("SELECT event FROM chat_run_events WHERE run_id='checked' ORDER BY id LIMIT 1")).fetchone())[0] == "input_saved"
                async for event in super().stream(**request):
                    yield event
        model = Checking()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http))["id"]
            path = f"/api/sessions/{sid}"
            response = await http.post(path + "/chat", json={"text": "question", "request_id": "checked"})
            assert frames(response.text)[-1][0] == "done"
            before = await document(http, sid)
            await http.patch(path, json={"context": {"max_turns": 1, "context_window": 2000, "output_reserve": 100}})
            estimate = (await http.post(path + "/context/preview", json={"text": "x" * 10000})).json()
            assert estimate["exceeds_limit"]
            assert await document(http, sid) == before
            blocked = await http.post(path + "/chat", json={"text": "x" * 10000})
            assert frames(blocked.text)[-1][1]["code"] == "context_limit" and len(model.calls) == 1
    asyncio.run(scenario())


def test_legacy_document_revision_survives_continuation_without_append():
    async def scenario():
        async with client() as http:
            sid = (await setup(http))["id"]
            async with dbsession.connected() as conn:
                old = await store.insert_message(conn, session_id=sid, role="user", content="original")
                await documents.enable(conn, sid)
                await documents.revise(conn, old["id"], "amended")
                await conn.execute("UPDATE sessions SET document_mode=1 WHERE id=?", (sid,))
                await conn.commit()
                blob = (await (await conn.execute("SELECT jsonl FROM session_documents WHERE session_id=?", (sid,))).fetchone())[0]
            model = Model()
            chat.set_provider_factory(lambda *_: model)
            response = await http.post(f"/api/sessions/{sid}/chat", json={"text": "continue"})
            assert frames(response.text)[-1][0] == "done"
            assert [message["content"] for message in model.contexts[0]] == ["amended", "continue"]
            async with dbsession.connected() as conn:
                assert (await (await conn.execute("SELECT jsonl FROM session_documents WHERE session_id=?", (sid,))).fetchone())[0] == blob
                messages = await store.list_messages(conn, sid)
                assert [message["content"] for message in messages] == ["original", "continue", model.reply]
                new_rows = await (await conn.execute("SELECT document_offset FROM messages WHERE session_id=? AND id!=?", (sid, old["id"]))).fetchall()
                assert all(row[0] is None for row in new_rows)
            assert [row["content"] for row in await document(http, sid)] == ["amended", "continue", model.reply]
    asyncio.run(scenario())


def test_user_save_failure_never_starts_model_or_partial_run(monkeypatch):
    async def fail(*args, **kwargs):
        raise OSError("storage failed")

    async def scenario():
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http))["id"]
            monkeypatch.setattr(store, "insert_message", fail)
            response = await http.post(f"/api/sessions/{sid}/chat", json={"text": "question"})
            assert response.status_code == 500 and not model.calls
            assert not (await http.get(f"/api/sessions/{sid}/runs")).json()["items"]
            assert await document(http, sid) == []
    asyncio.run(scenario())
