import asyncio

import pytest
from loom_engine import Fragment, Injection, Layer, Pipeline

from loom_server.db import session as dbsession, store
from loom_server.services import chat, tool_chat
from chat_fakes import Model, client, frames, setup


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "blocks.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


def test_block_contains_three_material_layers_that_fill_freeze_and_assemble_independently():
    async def scenario():
        pipeline = Pipeline(id="materials", name="Materials", layers=[Layer(id="block", name="Creative settings", display_order=0,
            collapse="system", fragments=[
                Fragment(id="roles", name="Roles", fill_field="character_profiles", order=0, collapse="never",
                         injection=Injection(mode="anchor", anchor="start")),
                Fragment(id="context", name="Context", fill_field="conversation_context", order=1),
                Fragment(id="world", name="World", fill_field="world_background", order=2, collapse="never",
                         injection=Injection(mode="anchor", anchor="end")),
                Fragment(id="style", name="Style", fill_field="writing_style", order=3, collapse="never",
                         injection=Injection(mode="depth", depth=0)),
            ])])
        async with dbsession.connected() as conn:
            saved = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="materials", version=1)
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            choices = {}
            for kind, arg, text in [("character", "character_ids", "CHARACTER_MARKER"),
                                    ("world_background", "world_card_id", "WORLD_MARKER"),
                                    ("writing_style", "style_card_id", "STYLE_MARKER")]:
                card = (await http.post("/api/materials", json={"kind": kind, "name": kind, "content": text})).json()
                choices[arg] = [card["id"]] if kind == "character" else card["id"]
            session = await setup(http, preset_id=saved["id"], **choices)
            path = f"/api/sessions/{session['id']}"
            snapshot = (await http.get(path + "/preset")).json()["pipeline"]
            assert len(snapshot["layers"]) == 1 and "fill_field" not in snapshot["layers"][0]
            assert len(snapshot["layers"][0]["fragments"]) == 7
            response = await http.post(path + "/chat", json={"text": "QUESTION"})
            assert frames(response.text)[-1][0] == "done", response.text
            messages = model.calls[0]["messages"]
            assert "CHARACTER_MARKER" in messages[0]["content"]
            assert messages[1]["role"] == "user"
            assert messages[3]["role"] == "tool"
            assert messages[4]["content"] == tool_chat.GUIDE
            assert "WORLD_MARKER" in messages[5]["content"]
            assert "STYLE_MARKER" in messages[6]["content"]
            assert all(message.get("content") != "QUESTION" for message in messages)
            assert (await http.get(path + "/preset")).json()["pipeline"] == snapshot
    asyncio.run(scenario())


def test_legacy_container_field_becomes_a_layer_field_and_accepts_more_layers():
    async def scenario():
        pipeline = Pipeline(id="p", name="p", layers=[Layer(id="world", name="World", fill_field="world_background",
            fragments=[Fragment(id="world_text", name="World", content="Manual world")])])
        async with dbsession.connected() as conn:
            row = await store.insert_preset(conn, name="p", spec_json=pipeline.to_json(), lineage_id="p", version=1)
        async with client() as http:
            detail = (await http.get(f"/api/presets/{row['id']}")).json()
            spec = detail["spec"]
            block = spec["layers"][0]
            assert "fill_field" not in block
            assert block["fragments"][0]["fill_field"] == "world_background"
            assert block["fragments"][0]["content"] == "Manual world"
            block["fragments"].append({"id": "style", "name": "Style", "fill_field": "writing_style", "content": "", "order": 10})
            spec["layers"].append({"id": "empty", "name": "Empty", "fragments": [], "display_order": 5})
            saved = await http.post("/api/presets", json={"preset_id": row["id"], "spec": spec})
            assert saved.status_code == 201, saved.text
            restored = (await http.get(f"/api/presets/{saved.json()['id']}")).json()
            assert {fragment["fill_field"] for fragment in restored["spec"]["layers"][0]["fragments"]} == {
                "world_background", "reply_instruction", "writing_style"}
            assert next(block for block in restored["spec"]["layers"] if block["id"] == "empty")["fragments"] == []
            assert not restored["fill_slots"]["world_background"]["available"]
            assert restored["fill_slots"]["writing_style"]["available"]
    asyncio.run(scenario())
