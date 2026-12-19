import asyncio
import json
import sqlite3

import pytest

from loom_server.db import documents, session as dbsession, store
from loom_server.services import chat, runs
from chat_fakes import Model, client, document, frames, records, setup


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "editing.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


async def edit(http, path, row, content):
    return await http.patch(path + f"/context/messages/{row['id']}",
                            json={"content": content, "expected_content": row["content"]})


async def read_detail(http, path, run_id):
    trace = (await http.get(path + f"/runs/{run_id}/trace")).json()
    event = next(event for event in trace["events"] if event["event"] == "context_prepared")
    url = path + f"/runs/{run_id}/trace/{event['id']}"
    return url, (await http.get(url)).json()


def test_edits_sync_chat_context_and_exports_while_preserving_original_run_snapshots():
    async def scenario():
        model = Model("original answer")
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            original_run = (await http.post(path + "/chat", json={"request_id": "first", "text": "original question"})).text
            original_rows = await document(http, sid)
            messages = (await http.get(path + "/messages")).json()
            initial_url, initial_read = await read_detail(http, path, "first")
            amended_user = 'edited question\nwith "quotes", 🌱 and \x00'
            stripped_reply = 'edited answer\n```go\nfunc main() {}\n```'
            amended_reply = stripped_reply + '\n<pose>changed</pose>'
            assert (await edit(http, path, original_rows[0], amended_user)).json()["revision"] == 1
            assert (await edit(http, path, original_rows[1], amended_reply)).json()["revision"] == 1
            changed = await document(http, sid)
            assert changed == [{**original_rows[0], "content": amended_user}, {**original_rows[1], "content": amended_reply}]
            updated_messages = (await http.get(path + "/messages")).json()
            assert updated_messages == {"items": [
                {**messages["items"][0], "content": amended_user, "context_revision": 1},
                {**messages["items"][1], "content": amended_reply, "context_revision": 1},
            ]}
            assert (await http.get(path + "/runs/first/events")).text == original_run
            assert (await http.get(initial_url)).json() == initial_read
            exported = (await http.get(path + "/export?format=json")).json()
            assert [item["content"] for item in exported["messages"]] == [amended_user, amended_reply]
            assert exported["all_messages"] == updated_messages["items"]
            markdown = (await http.get(path + "/export?format=markdown")).text
            assert amended_user in markdown and amended_reply in markdown
            async with dbsession.connected() as conn:
                assert not await (await conn.execute("SELECT 1 FROM session_documents WHERE session_id=?", (sid,))).fetchone()
                assert (await store.get_message(conn, original_rows[1]["id"]))["content"] == "original answer"
                assert (await store.get_message(conn, original_rows[1]["id"], document_content=True))["content"] == amended_reply
            context_view = (await http.get(path + "/context/messages")).json()
            assert context_view["messages"] == [
                changed[0],
                {**changed[1], "content": stripped_reply},
            ]
            await http.post(path + "/chat", json={"request_id": "second", "text": "continue"})
            assert model.contexts[-1][:-1] == [
                changed[0],
                {**changed[1], "content": stripped_reply},
            ]
            second_url, second_read = await read_detail(http, path, "second")
            assert {key: value for key, value in second_read["data"]["message_revisions"].items() if value} == {original_rows[0]["id"]: 1, original_rows[1]["id"]: 1}
            assert records(second_read["data"]["output"]) == model.contexts[-1]
            assert (await edit(http, path, changed[1], "third revision content")).json()["revision"] == 2
            assert (await http.get(second_url)).json() == second_read
            assert (await http.get(initial_url)).json() == initial_read
            first_trace = (await http.get(path + "/runs/first/trace")).json()
            write = next(e for e in first_trace["events"] if e["event"] == "tool_call" and e["data"]["name"] == "submit_reply")
            assert (await http.get(path + f"/runs/first/trace/{write['id']}")).json()["data"]["args"] == {"content": "original answer"}
            replay = await http.post(path + "/chat", json={"retry_of": "first"})
            assert [data["text"] for event, data in frames(replay.text) if event == "delta"] == ["original answer"]
            assert len(model.calls) == 2
            assert (await http.get(path + "/messages")).json()["items"][:2] == [
                updated_messages["items"][0], {**updated_messages["items"][1], "content": "third revision content", "context_revision": 2},
            ]
    asyncio.run(scenario())


def test_edited_history_obeys_versions_regeneration_and_mode_switch():
    async def scenario():
        model = Model("answer one")
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            await http.post(path + "/chat", json={"text": "question one"})
            first = await document(http, sid)
            await edit(http, path, first[0], "edited question one")
            await edit(http, path, first[1], "edited answer one")
            await http.post(path + "/chat", json={"text": "question two"})
            model.reply = "replacement"
            await http.post(path + "/regenerate", json={"message_id": first[1]["id"]})
            assert model.contexts[-1] == [{**first[0], "content": "edited question one"}]
            await http.post(path + "/chat", json={"text": "question three"})
            assert [r["content"] for r in model.contexts[-1]][:2] == ["edited question one", "replacement"]
            assert "edited answer one" not in str(model.contexts[-1])
            selected = (await http.patch(path + "/messages/" + first[1]["id"], json={"selected": True})).json()
            assert selected["content"] == "edited answer one" and selected["context_revision"] == 1
            variants = (await http.get(path + "/messages")).json()["items"]
            assert next(row for row in variants if row["id"] == first[0]["id"])["content"] == "edited question one"
            assert next(row for row in variants if row["id"] == first[1]["id"])["content"] == "edited answer one"
            assert any(row["content"] == "replacement" and not row["selected"] for row in variants)
            await http.post(path + "/chat", json={"text": "question four"})
            assert model.contexts[-1][1]["content"] == "edited answer one"
            async with dbsession.connected() as conn:
                await conn.execute("UPDATE messages SET excluded=1 WHERE id=?", (first[0]["id"],))
                await conn.commit()
            await http.post(path + "/chat", json={"text": "last question"})
            assert all(row["id"] not in (first[0]["id"], first[1]["id"]) for row in model.contexts[-1])
            assert (await document(http, sid))[:2] == [{**first[0], "content": "edited question one"}, {**first[1], "content": "edited answer one"}]
    asyncio.run(scenario())


def test_budget_uses_document_revision_and_failed_edits_do_not_mutate_it():
    async def scenario():
        chat.set_provider_factory(lambda *_: Model())
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            await http.post(path + "/chat", json={"text": "short"})
            rows = await document(http, sid)
            await http.patch(path, json={"context": {"context_window": 4000, "output_reserve": 100}})
            before = (await http.post(path + "/context/preview", json={"text": "draft"})).json()
            assert not before["exceeds_limit"]
            assert (await edit(http, path, rows[1], "x" * 20000)).status_code == 200
            after = (await http.post(path + "/context/preview", json={"text": "draft"})).json()
            assert after["exceeds_limit"] and after["input_tokens_estimate"] > before["input_tokens_estimate"]
            assert (await edit(http, path, rows[1], "stale edit")).status_code == 409
            assert (await document(http, sid))[1]["content"] == "x" * 20000
            current = (await document(http, sid))[1]
            assert (await edit(http, path, current, current["content"])).json()["revision"] == 1
            assert (await edit(http, path, current, rows[1]["content"])).json()["revision"] == 2
            assert not (await http.post(path + "/context/preview", json={"text": "draft"})).json()["exceeds_limit"]
    asyncio.run(scenario())


@pytest.mark.parametrize("bad", [{"content": ""}, {"content": " \n\t"}, {"content": None},
                                {"role": "system"}, {"id": "other"}, {"reply_to": "other"}])
def test_document_edit_rejects_invalid_content_and_structural_changes(bad):
    async def scenario():
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            async with dbsession.connected() as conn:
                row = await store.insert_message(conn, session_id=sid, role="user", content="original")
            payload = {"expected_content": "original", "content": "changed", **bad}
            response = await http.patch(f"/api/sessions/{sid}/document/messages/{row['id']}", json=payload)
            assert response.status_code == 422
            assert [r["content"] for r in await document(http, sid)] == ["original"]
    asyncio.run(scenario())


def test_edit_checks_scope_mode_and_concurrent_writes():
    async def scenario():
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            other = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            async with dbsession.connected() as conn:
                row = await store.insert_message(conn, session_id=sid, role="user", content="original")
            assert (await edit(http, f"/api/sessions/{other}", row, "foreign")).status_code == 404
            assert (await edit(http, "/api/sessions/missing", row, "missing")).status_code == 404
            results = await asyncio.gather(edit(http, path, row, "one"), edit(http, path, row, "two"))
            assert sorted(result.status_code for result in results) == [200, 409]
            assert (await document(http, sid))[0]["content"] in ("one", "two")
            saved = (await http.get(path + "/messages")).json()["items"][0]
            assert saved["content"] == (await document(http, sid))[0]["content"]
            assert saved["context_revision"] == 1
    asyncio.run(scenario())


def test_edit_blocked_while_run_active_and_restored_after_run():
    async def scenario():
        started, release = asyncio.Event(), asyncio.Event()

        class Waiting(Model):
            async def stream(self, **request):
                started.set()
                await release.wait()
                async for event in super().stream(**request):
                    yield event

        model = Waiting()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            await runs.reserve(sid, "active", "chat", {"text": "original"})
            await asyncio.wait_for(started.wait(), 3)
            row = (await document(http, sid))[0]
            try:
                assert (await edit(http, path, row, "changed")).status_code == 409
            finally:
                release.set()
            assert frames((await http.get(path + "/runs/active/events")).text)[-1][0] == "done"
            assert model.contexts[0] == [row]
            assert (await edit(http, path, row, "changed")).status_code == 200
    asyncio.run(scenario())


def test_revision_transaction_rolls_back_on_failure(monkeypatch):
    original = documents.revise

    async def fail_after_write(*args):
        await original(*args)
        raise sqlite3.OperationalError("simulated failure")

    async def scenario():
        async with client() as http:
            sid = (await setup(http, document_mode=True))["id"]
            path = f"/api/sessions/{sid}"
            async with dbsession.connected() as conn:
                row = await store.insert_message(conn, session_id=sid, role="user", content="original")
            monkeypatch.setattr(documents, "revise", fail_after_write)
            with pytest.raises(sqlite3.OperationalError):
                await edit(http, path, row, "changed")
            assert (await document(http, sid))[0]["content"] == "original"
            assert (await http.get(path + "/messages")).json()["items"][0]["content"] == "original"
            async with dbsession.connected() as conn:
                assert not await (await conn.execute("SELECT 1 FROM document_message_revisions")).fetchone()
    asyncio.run(scenario())


def test_old_database_upgrades_without_changing_original_document(tmp_path, monkeypatch):
    path = tmp_path / "legacy.db"
    with sqlite3.connect(path) as conn:
        for migration in sorted(dbsession.MIGRATIONS_DIR.glob("*.sql")):
            if int(migration.name.split("_", 1)[0]) <= 9:
                conn.executescript(migration.read_text(encoding="utf-8"))
    monkeypatch.setenv("LOOM_DB", str(path))

    async def scenario():
        async with dbsession.connected() as conn:
            provider = await store.insert_provider(conn, name="legacy", kind="openai", base_url=None, api_key_enc=None)
            session = await store.insert_session(conn, provider_id=provider["id"], model="test", title="old", document_mode=True)
            row = await store.insert_message(conn, session_id=session["id"], role="user", content="legacy text")
            await documents.enable(conn, session["id"])
            await conn.commit()
            before = (await (await conn.execute("SELECT jsonl FROM session_documents WHERE session_id=?", (session["id"],))).fetchone())[0]
        assert await dbsession.migrate() >= 10
        async with client() as http:
            sid = session["id"]
            assert (await http.get(f"/api/sessions/{sid}/export?format=jsonl")).content == before
            assert (await edit(http, f"/api/sessions/{sid}", row, "amended legacy text")).status_code == 200
            assert (await document(http, sid))[0]["content"] == "amended legacy text"
            assert (await http.get(f"/api/sessions/{sid}/messages")).json()["items"][0]["content"] == "amended legacy text"
            assert (await http.delete(f"/api/sessions/{sid}")).status_code == 204
            async with dbsession.connected() as conn:
                assert not await (await conn.execute("SELECT 1 FROM document_message_revisions")).fetchone()
    asyncio.run(scenario())
