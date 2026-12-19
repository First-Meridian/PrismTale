import asyncio
import json
import pytest
from loom_server.db import session as dbsession, store
from loom_server.services import chat, runs
from chat_fakes import Model, client, document, frames, setup, tool

@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "documents.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


@pytest.mark.parametrize("status", ["error", "cancelled", "interrupted", "done"])
def test_legacy_committed_reply_retries_without_model_or_completion(status):
    async def scenario():
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            await http.post(path + "/chat", json={"request_id": "legacy", "text": "question"})
            original = await document(http, sid)
            assert len(original) == 2 and original[-1]["content"] == model.reply
            async with dbsession.connected() as conn:
                await conn.execute("UPDATE chat_runs SET status=?,completion_text=NULL WHERE id='legacy'", (status,))
                await conn.execute("UPDATE providers SET enabled=0")
                await conn.commit()
            retried = await http.post(path + "/chat", json={"request_id": "reused", "retry_of": "legacy"})
            assert frames(retried.text)[-1] == ("done", {"message_id": original[-1]["id"], "cancelled": False})
            assert next(d for n, d in frames(retried.text) if n == "reply_committed")["reused"] is True
            replay = await http.post(path + "/chat", json={"retry_of": "legacy"})
            assert frames(replay.text)[-1] == frames(retried.text)[-1]
            assert len(model.calls) == 1 and await document(http, sid) == original
            run = (await http.get(path + "/runs")).json()["items"][0]
            assert run["status"] == "done" and "completion_text" not in run
    asyncio.run(scenario())



def test_committed_reply_cannot_be_cancelled_while_final_events_are_delivered(monkeypatch):
    async def scenario():
        started, release = asyncio.Event(), asyncio.Event()
        original_emit = runs.emit

        async def paused_emit(conn, run_id, event, data, **kwargs):
            await original_emit(conn, run_id, event, data, **kwargs)
            if event == "reply_committed":
                started.set()
                await release.wait()

        monkeypatch.setattr(runs, "emit", paused_emit)
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            await runs.reserve(sid, "waiting", "chat", {"text": "question"})
            await asyncio.wait_for(started.wait(), 3)
            original = await document(http, sid)
            async with dbsession.connected() as conn:
                run = await runs.get_run(conn, "waiting")
                assert run["status"] == "running"
                assert run["message_id"] == original[-1]["id"]
                assert (await store.list_logs(conn, sid))[-1]["status"] == "done"
            assert not await runs.stop(sid)
            release.set()
            stopped = await http.get(path + "/runs/waiting/events")
            assert frames(stopped.text)[-1] == ("done", {"message_id": original[-1]["id"], "cancelled": False})
            assert "completion" not in frames(stopped.text)[-1][1]
            retried = await http.post(path + "/chat", json={"retry_of": "waiting"})
            assert frames(retried.text)[-1] == frames(stopped.text)[-1]
            assert len(model.calls) == 1 and await document(http, sid) == original
    asyncio.run(scenario())



def test_restart_with_committed_reply_restores_success_without_model():
    async def scenario():
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            await http.post(path + "/chat", json={"request_id": "crashed", "text": "question"})
            original = await document(http, sid)
            async with dbsession.connected() as conn:
                await conn.execute("DELETE FROM chat_run_events WHERE run_id='crashed' AND id>(SELECT MAX(id) FROM chat_run_events WHERE run_id='crashed' AND event='tool_call')")
                await conn.execute("UPDATE chat_runs SET status='stopping',completion_text=NULL WHERE id='crashed'")
                await conn.execute("UPDATE request_logs SET status='running' WHERE session_id=?", (sid,))
                await conn.commit()
            await runs.recover()
            recovered = await http.get(path + "/runs/crashed/events")
            assert frames(recovered.text)[-1] == ("done", {"message_id": original[-1]["id"], "cancelled": False})
            async with dbsession.connected() as conn:
                run = await runs.get_run(conn, "crashed")
                assert run["status"] == "done" and run["error"] is None and not run["retryable"]
                assert (await store.list_logs(conn, sid))[-1]["status"] == "done"
            await runs.recover()
            assert (await http.get(path + "/runs/crashed/events")).text == recovered.text
            retried = await http.post(path + "/chat", json={"retry_of": "crashed"})
            assert frames(retried.text)[-1] == frames(recovered.text)[-1]
            assert len(model.calls) == 1 and await document(http, sid) == original
    asyncio.run(scenario())



def test_cancellation_immediately_after_database_commit_preserves_success(monkeypatch):
    original_finish = store.finish_log

    async def cancel_after_commit(conn, log_id, **fields):
        await original_finish(conn, log_id, **fields)
        if fields.get("status") == "done":
            raise asyncio.CancelledError()

    monkeypatch.setattr(store, "finish_log", cancel_after_commit)

    async def scenario():
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            result = await http.post(path + "/chat", json={"request_id": "commit-race", "text": "question"})
            rows = await document(http, sid)
            assert len(rows) == 2
            assert frames(result.text)[-1] == ("done", {"message_id": rows[-1]["id"], "cancelled": False})
            assert [p["text"] for n, p in frames(result.text) if n == "delta"] == [model.reply]
            async with dbsession.connected() as conn:
                assert (await runs.get_run(conn, "commit-race"))["status"] == "done"
                assert (await store.list_logs(conn, sid))[-1]["status"] == "done"
            retry = await http.post(path + "/chat", json={"retry_of": "commit-race"})
            assert frames(retry.text)[-1] == frames(result.text)[-1]
            assert len(model.calls) == 1 and await document(http, sid) == rows
    asyncio.run(scenario())



def test_direct_document_stream_finishes_with_the_committed_body():
    async def scenario():
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            result = frames("".join([frame async for frame in chat.stream_chat(sid, "question")]))
            rows = await document(http, sid)
            assert len(model.calls) == 1 and len(rows) == 2
            assert result[-1] == ("done", {"message_id": rows[-1]["id"], "cancelled": False})
            assert [p["text"] for n, p in result if n == "delta"] == [model.reply]
    asyncio.run(scenario())



def test_cancel_before_commit_keeps_only_question():
    async def scenario():
        writing, release = asyncio.Event(), asyncio.Event()

        class Paused:
            async def stream(self, **req):
                if req["tool_choice"]["function"]["name"] == "read_context":
                    yield tool("read_context", {})
                else:
                    writing.set()
                    await release.wait()
                    yield tool("submit_reply", {"content": "too late"})

        chat.set_provider_factory(lambda *_: Paused())
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            await runs.reserve(sid, "stopped", "chat", {"text": "keep this question"})
            await asyncio.wait_for(writing.wait(), 3)
            assert await runs.stop(sid)
            release.set()
            raw = (await http.get(f"/api/sessions/{sid}/runs/stopped/events")).text
            assert frames(raw)[-1] == ("done", {"message_id": "", "cancelled": True})
            assert "event: delta" not in raw
            assert [r["content"] for r in await document(http, sid)] == ["keep this question"]
            async with dbsession.connected() as conn:
                run = await runs.get_run(conn, "stopped")
                assert run["status"] == "cancelled" and run["message_id"] is None
    asyncio.run(scenario())



@pytest.mark.parametrize("keep_deltas", [False, True])
def test_restart_after_commit_preserves_terminal_event_and_delta_cursors(monkeypatch, keep_deltas):
    monkeypatch.setenv("LOOM_AS_REPLY_CHUNK", "5")
    async def scenario():
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            body = {"request_id": "lost", "text": "question"}
            first = await http.post(path + "/chat", json=body)
            done = frames(first.text)[-1]
            async with dbsession.connected() as conn:
                await conn.execute("DELETE FROM chat_run_events WHERE run_id='lost' AND event='done'")
                if not keep_deltas:
                    await conn.execute("DELETE FROM chat_run_events WHERE run_id='lost' AND event='reply_delta'")
                await conn.execute("UPDATE chat_runs SET status='running' WHERE id='lost'")
                await conn.commit()
            await runs.recover()
            replay = await http.post(path + "/chat", json=body)
            assert frames(replay.text)[-1] == done
            pieces = [p["text"] for n, p in frames(replay.text) if n == "delta"]
            assert len(pieces) > 1 and "".join(pieces) == model.reply
            first_delta = next(block for block in replay.text.split("\n\n") if "event: delta" in block)
            cursor = int(first_delta.splitlines()[0][4:])
            resumed = await http.get(path + f"/runs/lost/events?after={cursor}")
            assert [p["text"] for n, p in frames(resumed.text) if n == "delta"] == pieces[1:]
            assert len(model.calls) == 1 and len(await document(http, sid)) == 2
    asyncio.run(scenario())
