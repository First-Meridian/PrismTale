import asyncio
import json

import pytest

from loom_server.db import session as dbsession, store
from loom_server.providers.base import Event
from loom_server.services import chat, runs
from chat_fakes import Model, client, setup, frames, document


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "timeline.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


def test_committed_reply_streams_before_terminal_event_and_is_not_repeated(monkeypatch):
    async def scenario():
        waiting, release = asyncio.Event(), asyncio.Event()
        original_emit = runs.emit

        async def paused_emit(conn, run_id, event, data, **kwargs):
            await original_emit(conn, run_id, event, data, **kwargs)
            if event == "reply_committed":
                waiting.set()
                await release.wait()

        monkeypatch.setattr(runs, "emit", paused_emit)
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            await runs.reserve(sid, "early", "chat", {"text": "question"})
            await asyncio.wait_for(waiting.wait(), 3)
            reader = runs.events("early")
            initial = []
            async for frame in reader:
                initial.append(frame)
                if "event: reply_committed" in frame:
                    break
            await reader.aclose()
            assert [d["text"] for n, d in frames("".join(initial)) if n == "delta"] == [model.reply]
            snapshot = (await http.get(f"/api/sessions/{sid}/runs/early/trace")).json()
            assert snapshot["run"]["status"] == "running" and snapshot["run"]["message_id"]
            assert snapshot["events"][-1]["event"] == "reply_committed"
            assert [e["data"]["stage"] for e in snapshot["events"] if e["event"] == "model_request"] == ["answer"]
            cursor = int(initial[-1].splitlines()[0][4:])
            release.set()
            tail = "".join([frame async for frame in runs.events("early", cursor)])
            assert "event: delta" not in tail and frames(tail)[-1][0] == "done"
            replay = (await http.get(f"/api/sessions/{sid}/runs/early/events")).text
            assert [d["text"] for n, d in frames(replay) if n == "delta"] == [model.reply]
            assert len(model.calls) == 1
    asyncio.run(scenario())


def test_trace_details_preserve_read_snapshot_and_enforce_session_scope():
    async def scenario():
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            other = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            await http.post(path + "/chat", json={"request_id": "first", "text": "first question"})
            before = await document(http, sid)
            await http.post(path + "/chat", json={"request_id": "second", "text": "second question"})
            trace = (await http.get(path + "/runs/second/trace")).json()
            assert trace["run"]["status"] == "done"
            assert all(e["event"] not in ("delta", "document_delta") and e["created_at"] > 0 for e in trace["events"])
            read = next(e for e in trace["events"] if e["event"] == "context_prepared")
            assert "output" not in read["data"]
            snapshot_url = path + f"/runs/second/trace/{read['id']}"
            first_snapshot = (await http.get(snapshot_url)).json()["data"]["output"]
            assert [row["content"] for row in json.loads(first_snapshot)["messages"]] == ["first question", model.reply, "second question"]
            async with dbsession.connected() as conn:
                await conn.execute("UPDATE messages SET excluded=1 WHERE id=?", (before[0]["id"],))
                await conn.commit()
            model.reply = "revised"
            await http.post(path + "/regenerate", json={"message_id": before[-1]["id"]})
            assert (await http.get(snapshot_url)).json()["data"]["output"] == first_snapshot
            write = next(e for e in trace["events"] if e["event"] == "tool_call" and e["data"]["name"] == "submit_reply")
            args = (await http.get(path + f"/runs/second/trace/{write['id']}")).json()["data"]["args"]
            assert args["content"] == before[-1]["content"]
            assert (await http.get(f"/api/sessions/{other}/runs/second/trace")).status_code == 404
            assert (await http.get(f"/api/sessions/{other}/runs/second/trace/{write['id']}")).status_code == 404
            assert (await http.get(path + f"/runs/first/trace/{write['id']}")).status_code == 404
            per_user = (await http.get(path + f"/runs?user_message_id={before[0]['id']}")).json()["items"]
            assert len(per_user) == 2
    asyncio.run(scenario())


def test_failed_document_tool_has_failed_result_in_persisted_trace(monkeypatch):
    original = store.insert_message

    async def fail(conn, **kwargs):
        if kwargs["role"] == "assistant":
            raise OSError("write failed")
        return await original(conn, **kwargs)

    monkeypatch.setattr(store, "insert_message", fail)

    async def scenario():
        chat.set_provider_factory(lambda *_: Model())
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            await http.post(f"/api/sessions/{sid}/chat", json={"request_id": "failed", "text": "question"})
            trace = (await http.get(f"/api/sessions/{sid}/runs/failed/trace")).json()
            result = [e for e in trace["events"] if e["event"] == "tool_result"][-1]["data"]
            assert result["ok"] is False and result["error"]
            assert trace["run"]["status"] == "error" and trace["events"][-1]["event"] == "error"
            assert len(await document(http, sid)) == 1
    asyncio.run(scenario())
