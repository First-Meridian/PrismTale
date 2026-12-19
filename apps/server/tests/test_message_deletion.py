import asyncio
import json
import sqlite3

import pytest

from app.db import documents, session as dbsession, store
from app.services import chat, message_deletion
from chat_fakes import Model, client, document, frames, setup


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_DB", str(tmp_path / "deletion.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


async def seed(http):
    session = await setup(http)
    sid, path = session["id"], f"/api/sessions/{session['id']}"
    model = Model()
    chat.set_provider_factory(lambda *_: model)
    for index in range(1, 4):
        model.reply = f"Answer {index}"
        assert frames((await http.post(path + "/chat", json={"text": f"Question {index}", "request_id": f"run-{index}"})).text)[-1][0] == "done"
    rows = (await http.get(path + "/messages")).json()["items"]
    model.reply = "Regenerated first answer"
    assert frames((await http.post(path + "/regenerate", json={"message_id": rows[1]["id"], "request_id": "regen-1"})).text)[-1][0] == "done"
    return sid, path, rows, model


def test_deleting_user_removes_its_versions_revisions_runs_and_future_context_but_keeps_later_turns():
    async def scenario():
        async with client() as http:
            sid, path, initial, model = await seed(http)
            all_rows = (await http.get(path + "/messages")).json()["items"]
            user = initial[0]
            targets = {row["id"] for row in all_rows if row["id"] == user["id"] or row["reply_to_id"] == user["id"]}
            await http.patch(path + f"/context/messages/{user['id']}", json={"content": "Edited first question", "expected_content": user["content"]})
            await http.patch(path, json={"context": {"summary": "Contains deleted text", "summary_through_seq": initial[2]["seq"], "max_turns": 10}})
            copy = (await http.post(path + "/duplicate", json={})).json()
            response = await http.delete(path + f"/messages/{user['id']}")
            assert response.status_code == 200, response.text
            assert set(response.json()["deleted_message_ids"]) == targets
            assert set(response.json()["deleted_run_ids"]) == {"run-1", "regen-1"}
            assert response.json()["selected_message_id"] is None
            remaining = (await http.get(path + "/messages")).json()["items"]
            assert [row["content"] for row in remaining] == ["Question 2", "Answer 2", "Question 3", "Answer 3"]
            assert (await http.get(path)).json()["context"]["summary"] == ""
            assert (await http.get(path)).json()["context"]["summary_through_seq"] == 0
            assert (await http.get(path + "/runs/run-1/events")).status_code == 404
            assert {row["id"] for row in (await http.get(path + "/runs")).json()["items"]} == {"run-2", "run-3"}
            assert [row["content"] for row in await document(http, sid)] == [row["content"] for row in remaining]
            assert "Edited first question" not in (await http.get(path + "/export?format=markdown")).text
            trace = (await http.get(path + "/runs/run-3/trace")).json()
            event = next(row for row in trace["events"] if row["event"] == "context_prepared")
            detail = (await http.get(path + f"/runs/run-3/trace/{event['id']}")).json()["data"]
            assert set(detail["deleted_message_ids"]) == {initial[0]["id"], initial[1]["id"]}
            assert all(row["id"] not in targets for row in json.loads(detail["output"])["messages"])
            model.reply = "Continue after deletion"
            assert frames((await http.post(path + "/chat", json={"text": "Continue"})).text)[-1][0] == "done"
            assert [row["content"] for row in model.contexts[-1]] == ["Question 2", "Answer 2", "Question 3", "Answer 3", "Continue"]
            copied = (await http.get(f"/api/sessions/{copy['id']}/messages")).json()["items"]
            assert any(row["content"] == "Edited first question" for row in copied)
            async with dbsession.connected() as conn:
                assert not await (await conn.execute("PRAGMA foreign_key_check")).fetchone()
                assert not await (await conn.execute("SELECT 1 FROM document_message_revisions WHERE message_id=?", (user["id"],))).fetchone()
                logs = await store.list_logs(conn, sid)
                assert all(json.loads(row["response_json"] or "{}").get("message_id") not in targets for row in logs)
    asyncio.run(scenario())


def test_deleting_selected_reply_chooses_latest_usable_remaining_version_then_keeps_user_if_no_versions():
    async def scenario():
        async with client() as http:
            sid, path, initial, model = await seed(http)
            variants = [row for row in (await http.get(path + "/messages")).json()["items"] if row["reply_to_id"] == initial[0]["id"]]
            selected = next(row for row in variants if row["selected"])
            async with dbsession.connected() as conn:
                failed = await store.insert_message(conn, session_id=sid, role="assistant", content="Partial failed", reply_to_id=initial[0]["id"], selected=False, meta={"status": "error"})
            deleted = (await http.delete(path + f"/messages/{selected['id']}")).json()
            assert deleted["selected_message_id"] == initial[1]["id"]
            assert deleted["deleted_message_ids"] == [selected["id"]]
            assert deleted["deleted_run_ids"] == ["regen-1"]
            rows = (await http.get(path + "/messages")).json()["items"]
            assert next(row for row in rows if row["id"] == initial[1]["id"])["selected"]
            assert not next(row for row in rows if row["id"] == failed["id"])["selected"]
            assert (await http.get(path + "/runs/run-1/events")).status_code == 200
            assert (await http.delete(path + f"/messages/{failed['id']}")).status_code == 200
            last = (await http.delete(path + f"/messages/{initial[1]['id']}")).json()
            assert last["selected_message_id"] is None
            context = (await http.get(path + "/context/messages")).json()["messages"]
            assert context[0]["id"] == initial[0]["id"]
            assert not any(row.get("reply_to") == initial[0]["id"] for row in context)
            await http.post(path + "/chat", json={"text": "Continue"})
            assert model.contexts[-1][0]["content"] == "Question 1"
    asyncio.run(scenario())


def test_deleting_unselected_original_keeps_regenerated_version_and_its_run():
    async def scenario():
        async with client() as http:
            _, path, rows, _ = await seed(http)
            deleted = (await http.delete(path + f"/messages/{rows[1]['id']}")).json()
            assert deleted["selected_message_id"] is None
            remaining = (await http.get(path + "/messages")).json()["items"]
            selected = next(row for row in remaining if row["reply_to_id"] == rows[0]["id"])
            assert selected["selected"] and selected["content"] == "Regenerated first answer"
            assert (await http.get(path + "/runs/regen-1/events")).status_code == 200
            async with dbsession.connected() as conn:
                assert not await (await conn.execute("PRAGMA foreign_key_check")).fetchone()
    asyncio.run(scenario())


def test_legacy_blob_is_removed_without_losing_other_original_bodies_or_revisions():
    async def scenario():
        async with client() as http:
            sid = (await setup(http))["id"]
            path = f"/api/sessions/{sid}"
            async with dbsession.connected() as conn:
                user = await store.insert_message(conn, session_id=sid, role="user", content="SECRET_REMOVED")
                await store.insert_message(conn, session_id=sid, role="assistant", content="REMOVED_REPLY", reply_to_id=user["id"])
                keep = await store.insert_message(conn, session_id=sid, role="user", content="Original kept 🌱")
                await documents.enable(conn, sid)
                await documents.revise(conn, keep["id"], "Edited kept 🌱")
                await conn.commit()
            assert (await http.delete(path + f"/messages/{user['id']}")).status_code == 200
            rows = (await http.get(path + "/messages")).json()["items"]
            assert len(rows) == 1 and rows[0]["content"] == "Edited kept 🌱" and rows[0]["context_revision"] == 1
            async with dbsession.connected() as conn:
                assert not await (await conn.execute("SELECT 1 FROM session_documents WHERE session_id=?", (sid,))).fetchone()
                assert (await store.get_message(conn, keep["id"]))["content"] == "Original kept 🌱"
                assert not await (await conn.execute("PRAGMA foreign_key_check")).fetchone()
    asyncio.run(scenario())


def test_scope_active_run_and_removed_exclusion_api_are_enforced():
    async def scenario():
        async with client() as http:
            sid = (await setup(http))["id"]
            other = (await setup(http))["id"]
            async with dbsession.connected() as conn:
                row = await store.insert_message(conn, session_id=sid, role="user", content="Keep")
            assert (await http.delete(f"/api/sessions/{other}/messages/{row['id']}")).status_code == 404
            assert (await http.delete(f"/api/sessions/missing/messages/{row['id']}")).status_code == 404
            assert (await http.patch(f"/api/sessions/{sid}/messages/{row['id']}", json={"excluded": True})).status_code == 200
            assert (await http.patch(f"/api/sessions/{sid}/messages/{row['id']}", json={"excluded": False})).status_code == 200
            assert (await http.patch(f"/api/sessions/{sid}/messages/{row['id']}", json={"unknown_field": True})).status_code == 422
            async with dbsession.connected() as conn:
                await conn.execute("INSERT INTO chat_runs(id,session_id,kind,body_json,status,created_at,updated_at) VALUES ('busy',?,'chat','{}','running',0,0)", (sid,))
                await conn.commit()
            assert (await http.delete(f"/api/sessions/{sid}/messages/{row['id']}")).status_code == 409
            assert (await http.get(f"/api/sessions/{sid}/messages")).json()["items"][0]["content"] == "Keep"
    asyncio.run(scenario())


def test_delete_failure_rolls_back_messages_runs_revisions_and_summary(monkeypatch):
    async def fail(*args):
        raise sqlite3.OperationalError("simulated cleanup failure")
    async def scenario():
        async with client() as http:
            _, path, rows, _ = await seed(http)
            before = (await http.get(path + "/messages")).json()
            traces = (await http.get(path + "/runs")).json()
            monkeypatch.setattr(message_deletion, "detach_legacy_document", fail)
            with pytest.raises(sqlite3.OperationalError):
                await http.delete(path + f"/messages/{rows[0]['id']}")
            assert (await http.get(path + "/messages")).json() == before
            assert (await http.get(path + "/runs")).json() == traces
            assert (await http.get(path + "/runs/run-1/events")).status_code == 200
    asyncio.run(scenario())
