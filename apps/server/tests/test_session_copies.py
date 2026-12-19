import asyncio
import json
import sqlite3

import pytest
from loom_engine import Fragment, Layer, Pipeline

from loom_server.db import documents, session as dbsession, store
from loom_server.services import chat, session_copies
from chat_fakes import Model, client, frames, setup


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "copies.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


async def seed(http):
    pipeline = Pipeline(id="p", name="Frozen source", params={"temperature": 0.3}, layers=[
        Layer(id="core", name="Core", fragments=[Fragment(id="rules", name="Rules", content="FROZEN_RULES")]),
    ])
    async with dbsession.connected() as conn:
        preset = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="copy", version=1)
    source = await setup(http, preset_id=preset["id"], seed=42, title="Source")
    path = f"/api/sessions/{source['id']}"
    model = Model()
    chat.set_provider_factory(lambda *_: model)
    for number in range(1, 4):
        model.reply = f"Answer {number}"
        response = await http.post(path + "/chat", json={"text": f"Question {number}"})
        assert frames(response.text)[-1][0] == "done", response.text
    initial = (await http.get(path + "/messages")).json()["items"]
    model.reply = "Regenerated first"
    await http.post(path + "/regenerate", json={"message_id": initial[1]["id"]})
    model.reply = r"Branch answer\nSecond line"
    await http.post(path + "/regenerate", json={"message_id": initial[3]["id"]})
    rows = (await http.get(path + "/messages")).json()["items"]
    target = next(row for row in rows if row["content"] == "Branch answer\nSecond line")
    for content in ("First edit", "Latest user edit"):
        original = next(row for row in (await http.get(path + "/messages")).json()["items"] if row["id"] == initial[0]["id"])
        result = await http.patch(path + f"/context/messages/{original['id']}", json={"expected_content": original["content"], "content": content})
        assert result.status_code == 200
    # Legacy exclusion state is still copied, but is no longer editable via API.
    async with dbsession.connected() as conn:
        await conn.executemany("UPDATE messages SET excluded=1 WHERE id=?", [(initial[0]["id"],), (initial[2]["id"],), (target["id"],)])
        await conn.commit()
    await http.patch(path + f"/messages/{initial[3]['id']}", json={"selected": True})
    context = {"summary": "FUTURE SUMMARY MUST NOT ENTER BRANCH", "summary_through_seq": initial[4]["seq"],
               "max_turns": 8, "context_window": 20000, "output_reserve": 1000}
    await http.patch(path, json={"context": context})
    return source, model, target["id"]


def test_duplicate_preserves_frozen_preset_all_versions_edits_flags_and_context_independently():
    async def scenario():
        async with client() as http:
            source, model, _ = await seed(http)
            path = f"/api/sessions/{source['id']}"
            before = (await http.get(path)).json()
            original = (await http.get(path + "/messages")).json()["items"]
            frozen = (await http.get(path + "/preset")).json()
            calls = len(model.calls)
            result = await http.post(path + "/duplicate", json={})
            assert result.status_code == 201, result.text
            copied = result.json()
            new_path = f"/api/sessions/{copied['id']}"
            assert copied["title"] == "Source · 副本"
            assert copied["context"] == before["context"]
            assert copied["provider_id"] == before["provider_id"] and copied["model"] == before["model"]
            assert copied["fork_origin"] == {"kind": "copy", "source_session_id": source["id"], "source_title": "Source", "source_message_id": None}
            assert (await http.get(new_path + "/preset")).json() == frozen
            assert len(model.calls) == calls
            rows = (await http.get(new_path + "/messages")).json()["items"]
            mapping = {old["id"]: new["id"] for old, new in zip(original, rows)}
            assert len(rows) == len(original) == 8
            assert not set(mapping).intersection(mapping.values())
            for old, new in zip(original, rows):
                expected = {**old, "id": mapping[old["id"]], "reply_to_id": mapping.get(old["reply_to_id"]),
                            "meta": {key: value for key, value in old["meta"].items() if key not in ("run_id", "submit_call_id")}}
                assert new == expected
            assert rows[0]["context_revision"] == 2
            assert (await http.get(new_path + "/runs")).json()["items"] == []
            assert (await http.get(f"/api/logs?session_id={copied['id']}")).json()["items"] == []
            edited = await http.patch(new_path + f"/context/messages/{rows[0]['id']}", json={"content": "Copy edit", "expected_content": rows[0]["content"]})
            assert edited.status_code == 200 and edited.json()["revision"] == 3
            assert (await http.get(path)).json() == before
            assert (await http.get(path + "/messages")).json()["items"] == original
            # The copy continues using its frozen snapshot and its own selected history.
            model.reply = "New copy answer"
            response = await http.post(new_path + "/chat", json={"text": "Continue copy"})
            assert frames(response.text)[-1][0] == "done", response.text
            assert "FROZEN_RULES" in str(model.calls[-1]["messages"])
            assert model.contexts[-1][-1]["content"] == "Continue copy"
            assert (await http.get(path + "/messages")).json()["items"] == original
    asyncio.run(scenario())


def test_branch_uses_clicked_regenerated_version_and_logical_turn_cutoff_without_future_summary():
    async def scenario():
        async with client() as http:
            source, model, target_id = await seed(http)
            path = f"/api/sessions/{source['id']}"
            original = (await http.get(path + "/messages")).json()["items"]
            original_session = (await http.get(path)).json()
            target = next(row for row in original if row["id"] == target_id)
            assert target["seq"] > next(row for row in original if row["content"] == "Question 3")["seq"]
            assert not target["selected"] and target["excluded"]
            response = await http.post(path + "/branch", json={"message_id": target_id})
            assert response.status_code == 201, response.text
            branch = response.json()
            new_path = f"/api/sessions/{branch['id']}"
            assert branch["title"] == "Source · 分支"
            assert branch["context"] == {**original_session["context"], "summary": "", "summary_through_seq": 0}
            assert branch["fork_origin"]["source_message_id"] == target_id
            assert (await http.get(new_path + "/preset")).json() == (await http.get(path + "/preset")).json()
            rows = (await http.get(new_path + "/messages")).json()["items"]
            assert [row["content"] for row in rows] == ["Latest user edit", "Answer 1", "Regenerated first", "Question 2", "Branch answer\nSecond line"]
            assert rows[-1]["selected"] and not rows[-1]["excluded"] and not rows[-2]["excluded"]
            assert rows[-1]["reply_to_id"] == rows[-2]["id"]
            assert rows[-1]["meta"]["newline_normalization"]["count"] == 1
            assert rows[0]["excluded"] and rows[0]["context_revision"] == 2
            model.reply = "Branch continuation"
            sent = await http.post(new_path + "/chat", json={"text": "Continue branch"})
            assert frames(sent.text)[-1][0] == "done", sent.text
            assert [row["content"] for row in model.contexts[-1]] == ["Question 2", "Branch answer\nSecond line", "Continue branch"]
            assert "FUTURE SUMMARY" not in str(model.calls[-1]) and "Question 3" not in str(model.calls[-1])
            assert (await http.get(path + "/messages")).json()["items"] == original
            assert (await http.get(path)).json() == original_session
            # No cross-session foreign keys: removing the source cannot remove or break the branch.
            assert (await http.delete(path)).status_code == 204
            regenerated = await http.post(new_path + "/regenerate", json={"message_id": rows[-1]["id"]})
            assert frames(regenerated.text)[-1][0] == "done", regenerated.text
            assert [row["content"] for row in model.contexts[-1]] == ["Question 2"]
    asyncio.run(scenario())


@pytest.mark.parametrize("branch", [False, True])
def test_legacy_document_bodies_and_revisions_are_copied_to_independent_messages(branch):
    async def scenario():
        async with client() as http:
            session = await setup(http)
            sid = session["id"]
            async with dbsession.connected() as conn:
                user = await store.insert_message(conn, session_id=sid, role="user", content="Question")
                reply = await store.insert_message(conn, session_id=sid, role="assistant", content="Raw\\\nreply", reply_to_id=user["id"])
                await documents.enable(conn, sid)
                await documents.revise(conn, user["id"], "Edited question")
                await conn.commit()
                blob = (await (await conn.execute("SELECT jsonl FROM session_documents WHERE session_id=?", (sid,))).fetchone())[0]
            result = await http.post(f"/api/sessions/{sid}/{'branch' if branch else 'duplicate'}", json={"message_id": reply["id"]} if branch else {})
            assert result.status_code == 201, result.text
            new_sid = result.json()["id"]
            rows = (await http.get(f"/api/sessions/{new_sid}/messages")).json()["items"]
            assert [row["content"] for row in rows] == ["Edited question", "Raw\nreply"]
            assert rows[0]["context_revision"] == 1
            assert rows[1]["meta"]["newline_normalization"]["backslash_linebreaks"] == 1
            async with dbsession.connected() as conn:
                assert not await (await conn.execute("SELECT 1 FROM session_documents WHERE session_id=?", (new_sid,))).fetchone()
                assert (await (await conn.execute("SELECT jsonl FROM session_documents WHERE session_id=?", (sid,))).fetchone())[0] == blob
                assert not await (await conn.execute("PRAGMA foreign_key_check")).fetchone()
    asyncio.run(scenario())


def test_empty_copy_and_missing_provider_keep_configuration_without_calling_a_model():
    async def scenario():
        async with client() as http:
            source = await setup(http)
            async with dbsession.connected() as conn:
                await store.update_session(conn, source["id"], {"provider_id": None, "title": "S" * 200,
                    "preset_freeze_error": "Existing freeze error"})
            copy = await http.post(f"/api/sessions/{source['id']}/duplicate")
            assert copy.status_code == 201, copy.text
            assert len(copy.json()["title"]) == 200
            assert copy.json()["provider_id"] is None
            assert copy.json()["preset_freeze_error"] == "Existing freeze error"
            assert (await http.get(f"/api/sessions/{copy.json()['id']}/messages")).json()["items"] == []
            custom = await http.post(f"/api/sessions/{source['id']}/duplicate", json={"title": "  Independent copy  "})
            assert custom.json()["title"] == "Independent copy"
    asyncio.run(scenario())


def test_invalid_foreign_or_incomplete_branch_targets_and_active_runs_are_rejected():
    async def scenario():
        async with client() as http:
            source = await setup(http)
            other = await setup(http)
            sid, path = source["id"], f"/api/sessions/{source['id']}"
            async with dbsession.connected() as conn:
                user = await store.insert_message(conn, session_id=sid, role="user", content="Question")
                failed = await store.insert_message(conn, session_id=sid, role="assistant", content="Partial", reply_to_id=user["id"], meta={"status": "cancelled"})
                empty = await store.insert_message(conn, session_id=sid, role="assistant", content="  ", reply_to_id=user["id"])
                orphan = await store.insert_message(conn, session_id=sid, role="assistant", content="Unlinked")
                foreign = await store.insert_message(conn, session_id=other["id"], role="assistant", content="Other session")
            before = (await http.get("/api/sessions")).json()
            for ident, status in [(user["id"], 400), (failed["id"], 400), (empty["id"], 400), (orphan["id"], 400), (foreign["id"], 404), ("missing", 404)]:
                assert (await http.post(path + "/branch", json={"message_id": ident})).status_code == status
            assert (await http.post("/api/sessions/missing/duplicate", json={})).status_code == 404
            assert (await http.post(path + "/duplicate", json={"title": "  "})).status_code == 422
            assert (await http.post(path + "/branch", json={})).status_code == 422
            assert (await http.get("/api/sessions")).json() == before
            async with dbsession.connected() as conn:
                await conn.execute("INSERT INTO chat_runs(id,session_id,kind,body_json,status,created_at,updated_at) VALUES ('active',?,'chat','{}','running',0,0)", (sid,))
                await conn.commit()
            before_active = (await http.get("/api/sessions")).json()
            assert [s["id"] for s in before_active["items"]] == [s["id"] for s in before["items"]]
            assert (await http.post(path + "/duplicate", json={})).status_code == 409
            assert (await http.post(path + "/branch", json={"message_id": failed["id"]})).status_code == 409
            assert (await http.get("/api/sessions")).json() == before_active
    asyncio.run(scenario())


def test_failure_rolls_back_the_whole_copy(monkeypatch):
    async def fail(*args):
        raise sqlite3.OperationalError("copy failed")

    async def scenario():
        async with client() as http:
            source = await setup(http)
            async with dbsession.connected() as conn:
                await store.insert_message(conn, session_id=source["id"], role="user", content="Original")
            monkeypatch.setattr(session_copies, "copy_revisions", fail)
            with pytest.raises(sqlite3.OperationalError):
                await http.post(f"/api/sessions/{source['id']}/duplicate", json={})
            async with dbsession.connected() as conn:
                assert (await (await conn.execute("SELECT count(*) FROM sessions")).fetchone())[0] == 1
                assert (await (await conn.execute("SELECT count(*) FROM messages")).fetchone())[0] == 1
    asyncio.run(scenario())
