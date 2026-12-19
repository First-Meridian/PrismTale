import asyncio
import json

import pytest

from loom_server.db import documents, session as dbsession, store
from loom_server.providers.base import Event, ToolCallDelta
from loom_server.services import chat, runs
from loom_server.services.reply_normalization import normalize_reply_newlines
from chat_fakes import Model, client, document, frames, setup


@pytest.mark.parametrize(("raw", "expected", "count"), [
    (r"first\nsecond\n\nthird", "first\nsecond\n\nthird", 3),
    (r"first\\nsecond\\\nthird", "first\nsecond\nthird", 2),
    (r"first\r\nsecond\\r\\nthird", "first\nsecond\nthird", 2),
    ("first\nsecond\\nthird\r\nfourth", "first\nsecond\nthird\r\nfourth", 1),
    (r"标题：\n正文 🌱\n<choices>\n1. 【继续】向前\n</choices>", "标题：\n正文 🌱\n<choices>\n1. 【继续】向前\n</choices>", 4),
    (r"Note:\nnext", "Note:\nnext", 1),
    (r"Use `\n` here.\nNext", "Use `\\n` here.\nNext", 1),
    (r"Use ``print('\n')`` here.\nNext", "Use ``print('\\n')`` here.\nNext", 1),
    (r"Literal '\n' or \"\n\"; next\nline", "Literal '\\n' or \\\"\\n\\\"; next\nline", 1),
    ("Before\\ncode:\n```python\nprint('\\n')\n```\nAfter\\nend", "Before\ncode:\n```python\nprint('\\n')\n```\nAfter\nend", 2),
    ("~~~txt\nfirst\\nsecond\n~~~\nAfter\\nend", "~~~txt\nfirst\\nsecond\n~~~\nAfter\nend", 1),
    ("> ```txt\n> first\\nsecond\n> ```\nAfter\\nend", "> ```txt\n> first\\nsecond\n> ```\nAfter\nend", 1),
    ("    print('\\n')\n\tprint('\\n')\nAfter\\nend", "    print('\\n')\n\tprint('\\n')\nAfter\nend", 1),
    ("first\\\nsecond", "first\nsecond", 1),
    ("first\\\\\nsecond", "first\nsecond", 1),
    ("first\\\r\nsecond", "first\nsecond", 1),
    ("first\\\n\\\nsecond\\nthird", "first\n\nsecond\nthird", 3),
    ("before\\\n```sh\nprintf x \\\n  y\n```\nafter\\\nend", "before\n```sh\nprintf x \\\n  y\n```\nafter\nend", 2),
])
def test_normalizes_only_prose_line_breaks(raw, expected, count):
    result = normalize_reply_newlines(raw)
    assert (result.content, result.count) == (expected, count)
    second = normalize_reply_newlines(expected)
    assert (second.content, second.count) == (expected, 0)


@pytest.mark.parametrize("content", [
    "ordinary\nline\r\nnext",
    r"C:\new\notes.txt", r"D:\tools\node.exe", r"\\nas\new\notes", r".\new\name", r"https://example.invalid/\new",
    r"`\n`", r"``\n``", r"'\n'", r'"\n"', r"'\\n'", r"\t\u4e2d\path",
    "```python\nprint('\\n')\n```", "```python\nprint('\\n')", "inline `unfinished\\ncode",
    "```sh\nprintf x \\\n  y\n```", "`inline \\\ncode`", "    printf x \\\n    y",
])
def test_normal_code_paths_other_escapes_and_real_linebreaks_are_unchanged(content):
    result = normalize_reply_newlines(content)
    assert (result.content, result.count) == (content, 0)


@pytest.mark.parametrize(("encoded", "escaped", "backslash"), [
    (r'{"content":"first\nsecond"}', 0, 0),
    (r'{"content":"first\\nsecond"}', 1, 0),
    (r'{"content":"first\\\nsecond"}', 0, 1),
    (r'{"content":"first\\\r\nsecond"}', 0, 1),
])
def test_json_source_and_decoded_linebreak_forms_are_distinguished(encoded, escaped, backslash):
    decoded = json.loads(encoded)["content"]
    result = normalize_reply_newlines(decoded)
    assert result.content == "first\nsecond"
    assert (result.escaped_newlines, result.backslash_linebreaks) == (escaped, backslash)
    assert json.dumps({"content": result.content}, separators=(",", ":")) == r'{"content":"first\nsecond"}'


@pytest.fixture
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "newlines.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


@pytest.mark.parametrize("simulated", [False, True])
def test_repaired_reply_metadata_stream_replay_context_export_and_versions_agree(database, simulated):
    async def scenario():
        raw = r"First\n\nSecond 🌱" + "\\\nThird\n```python\nprint('\\n')\n```"
        expected = "First\n\nSecond 🌱\nThird\n```python\nprint('\\n')\n```"
        class StreamingModel(Model):
            async def stream(self, **request):
                if request.get("tools"):
                    encoded = json.dumps({"content": self.reply})
                    for char in encoded:
                        yield Event(type="tool_delta", tool_deltas=[ToolCallDelta(0, "id_submit_reply", "submit_reply", char)])
                async for event in super().stream(**request):
                    yield event

        model = StreamingModel(raw)
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            session = await setup(http, kind="anthropic" if simulated else "openai")
            sid, path = session["id"], f"/api/sessions/{session['id']}"
            question = r"Keep the user's literal \n unchanged"
            result = await http.post(path + "/chat", json={"text": question, "request_id": "normalized"})
            events = frames(result.text)
            assert events[-1][0] == "done", result.text
            assert "".join(data["text"] for event, data in events if event == "delta") == expected
            messages = (await http.get(path + "/messages")).json()["items"]
            assert messages[0]["content"] == question
            reply = messages[1]
            assert reply["content"] == expected
            assert reply["meta"]["newline_normalization"] == {"kind": "escaped_newlines", "version": 2, "count": 3,
                "escaped_newlines": 2, "backslash_linebreaks": 1, "applied_on": "save"}
            assert (await document(http, sid))[-1]["content"] == expected
            exported = (await http.get(path + "/export?format=json")).json()
            assert exported["messages"][-1]["content"] == expected
            assert exported["all_messages"][-1]["meta"] == reply["meta"]
            assert expected in (await http.get(path + "/export?format=markdown")).text
            replay = frames((await http.get(path + "/runs/normalized/events")).text)
            assert "".join(data["text"] for event, data in replay if event == "delta") == expected
            assert next(data for event, data in replay if event == "tool_call")["newline_normalization"]["count"] == 3
            model.reply = "normal next answer"
            await http.post(path + "/chat", json={"text": "Continue"})
            assert model.contexts[-1][1]["content"] == expected
            assert "newline_normalization" not in (await http.get(path + "/messages")).json()["items"][-1]["meta"]
            await http.post(path + "/regenerate", json={"message_id": reply["id"]})
            variants = (await http.get(path + "/messages")).json()["items"]
            assert next(item for item in variants if item["id"] == reply["id"])["meta"]["newline_normalization"]["count"] == 3
            assert all("newline_normalization" not in item["meta"] for item in variants if item["id"] != reply["id"])
    asyncio.run(scenario())


def test_only_escaped_whitespace_is_rejected_without_saving_empty_reply(database):
    async def scenario():
        chat.set_provider_factory(lambda *_: Model(r"\n\n"))
        async with client() as http:
            sid = (await setup(http))["id"]
            response = await http.post(f"/api/sessions/{sid}/chat", json={"text": "Question"})
            assert frames(response.text)[-1][1]["code"] == "reply_protocol"
            assert len(await document(http, sid)) == 1
    asyncio.run(scenario())


def test_code_and_normal_newlines_do_not_add_a_processing_note(database):
    async def scenario():
        content = "Normal\nreply:\n```python\nprint('\\n')\n```"
        chat.set_provider_factory(lambda *_: Model(content))
        async with client() as http:
            sid = (await setup(http))["id"]
            response = await http.post(f"/api/sessions/{sid}/chat", json={"text": "Question"})
            assert frames(response.text)[-1][0] == "done"
            saved = (await http.get(f"/api/sessions/{sid}/messages")).json()["items"][-1]
            assert saved["content"] == content
            assert "newline_normalization" not in saved["meta"]
    asyncio.run(scenario())


@pytest.mark.parametrize("legacy_document", [False, True])
def test_old_reply_reads_are_normalized_without_rewriting_originals_edits_or_historical_traces(database, legacy_document):
    async def scenario():
        raw = r"First\nSecond" + "\\\nThird"
        expected = "First\nSecond\nThird"
        question = r"User literal \n"
        model = Model("Next answer")
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            sid = (await setup(http))["id"]
            path = f"/api/sessions/{sid}"
            async with dbsession.connected() as conn:
                user = await store.insert_message(conn, session_id=sid, role="user", content=question)
                reply = await store.insert_message(conn, session_id=sid, role="assistant", content=raw, reply_to_id=user["id"])
                if legacy_document:
                    await documents.enable(conn, sid)
                await conn.execute("INSERT INTO chat_runs(id,session_id,kind,body_json,user_message_id,message_id,status,created_at,updated_at) "
                    "VALUES ('old',?,'chat','{}',?,?,'done',0,0)", (sid, user["id"], reply["id"]))
                await runs.emit(conn, "old", "context_prepared", {"message_ids": [user["id"], reply["id"]],
                    "message_revisions": {user["id"]: 0, reply["id"]: 0}, "summary": ""})
                await runs.emit(conn, "old", "done", {"message_id": reply["id"], "cancelled": False}, committed_reply=True)
            trace = (await http.get(path + "/runs/old/trace")).json()
            old_url = path + f"/runs/old/trace/{trace['events'][0]['id']}"
            old_snapshot = (await http.get(old_url)).json()
            assert json.loads(old_snapshot["data"]["output"])["messages"][-1]["content"] == raw
            for _ in range(2):
                shown = (await http.get(path + "/messages")).json()["items"]
                assert shown[0]["content"] == question
                assert shown[1]["content"] == expected
                assert shown[1]["meta"]["newline_normalization"] == {"kind": "escaped_newlines", "version": 2,
                    "count": 2, "escaped_newlines": 1, "backslash_linebreaks": 1, "applied_on": "read"}
                assert (await http.get(path + "/context/messages")).json()["messages"][-1]["content"] == expected
                assert (await document(http, sid))[-1]["content"] == expected
            assert (await http.get(path + "/export?format=json")).json()["messages"][-1]["content"] == expected
            await http.post(path + "/chat", json={"text": "Continue", "request_id": "new"})
            assert model.contexts[-1][1]["content"] == expected
            new_trace = (await http.get(path + "/runs/new/trace")).json()
            prepared = next(item for item in new_trace["events"] if item["event"] == "context_prepared")
            assert prepared["data"]["newline_normalization_version"] == 2
            new_url = path + f"/runs/new/trace/{prepared['id']}"
            new_snapshot = (await http.get(new_url)).json()
            assert json.loads(new_snapshot["data"]["output"])["messages"] == model.contexts[-1]
            async with dbsession.connected() as conn:
                original = await store.get_message(conn, reply["id"])
                assert original["content"] == raw
                assert "newline_normalization" not in json.loads(original["meta_json"])
                assert not await (await conn.execute("SELECT 1 FROM document_message_revisions")).fetchone()
            edited_text = r"My explicit \n" + "\\\nkept as edited"
            edit = await http.patch(path + f"/context/messages/{reply['id']}", json={"content": edited_text, "expected_content": expected})
            assert edit.status_code == 200, edit.text
            revised = next(item for item in (await http.get(path + "/messages")).json()["items"] if item["id"] == reply["id"])
            assert revised["content"] == edited_text and "newline_normalization" not in revised["meta"]
            assert (await http.get(old_url)).json() == old_snapshot
            assert (await http.get(new_url)).json() == new_snapshot
            replay = frames((await http.get(path + "/runs/old/events")).text)
            assert "".join(data["text"] for event, data in replay if event == "delta") == raw
    asyncio.run(scenario())
