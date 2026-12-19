import asyncio
import base64
import json
import struct
import zlib

import pytest
from prompt_engine import Fragment, Injection, Layer, Pipeline, export_st

from app.db import session as dbsession, store
from app.services import chat
from chat_fakes import Model, client, frames, setup


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_DB", str(tmp_path / "cards.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


async def card(http, name="青崖", content="{{char}} 与 {{user}} 交谈。", **extra):
    response = await http.post("/api/characters", json={"name": name, "content": content, **extra})
    assert response.status_code == 201, response.text
    return response.json()


def template(layer_field=False):
    role = Fragment(id="roles", name="自定义参与者标题", order=2, fill_field="" if layer_field else "character_profiles")
    return Pipeline(id="roles", name="Role slots", layers=[
        Layer(id="base", name="Base", collapse="never", fragments=[Fragment(id="before", name="Before", content="BEFORE", order=0),
              Fragment(id="user", name="用户身份", fill_field="user_profile", order=1)]),
        Layer(id="cast", name="参与角色", collapse="never", fill_field="character_profiles" if layer_field else "",
              injection=Injection(mode="anchor", anchor="post_history"), fragments=[role]),
        Layer(id="tail", name="Tail", injection=Injection(mode="anchor", anchor="end"),
              fragments=[Fragment(id="after", name="After", content="AFTER", order=3)]),
    ], params={"temperature": 0.4})


async def preset(pipeline):
    async with dbsession.connected() as conn:
        result = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="cards", version=1)
        return result["id"]


@pytest.mark.parametrize("layer_field", [False, True])
@pytest.mark.parametrize("document_mode", [False, True])
def test_selected_cards_fill_requested_positions_and_freeze_without_touching_template(layer_field, document_mode):
    async def scenario():
        pipeline = template(layer_field)
        preset_id = await preset(pipeline)
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            user = await card(http, "读者", "用户扮演的身份")
            first = await card(http)
            second = await card(http, "货郎", "{{char}} 是商人。{{setvar::do_not_execute::1}}")
            detail = (await http.get(f"/api/presets/{preset_id}")).json()
            assert detail["fill_slots"]["user_profile"]["available"] and detail["fill_slots"]["character_profiles"]["available"]
            session = await setup(http, preset_id=preset_id, user_card_id=user["id"], character_ids=[first["id"], second["id"]], document_mode=document_mode)
            sid = session["id"]
            snapshot = (await http.get(f"/api/sessions/{sid}/preset")).json()
            spec = snapshot["pipeline"]
            cast = spec["layers"][1]["fragments"][0]["content"]
            assert "青崖 与 读者 交谈。" in cast and "货郎 是商人。" in cast
            assert "{{setvar::do_not_execute::1}}" in cast
            assert spec["layers"][0]["fragments"][1]["content"] == "用户身份资料\n【读者】\n用户扮演的身份"
            assert snapshot["character_cards"]["participants"][0]["id"] == first["id"]
            assert (await http.get(f"/api/presets/{preset_id}")).json() == detail
            await http.put(f"/api/characters/{first['id']}", json={"name": "renamed", "content": "new content", "expected_revision": 1})
            await http.delete(f"/api/characters/{second['id']}")
            response = await http.post(f"/api/sessions/{sid}/chat", json={"text": "question"})
            assert frames(response.text)[-1][0] == "done", response.text
            sent = model.calls[0]["messages"]
            contents = [item["content"] for item in sent]
            # Frozen snapshot keeps {{setvar::...}} verbatim; turn-time macro engine evaluates it on send.
            expected_sent_cast = cast.replace("{{setvar::do_not_execute::1}}", "")
            assert contents.index("BEFORE") < contents.index(expected_sent_cast) < contents.index("AFTER")
            assert next(i for i, message in enumerate(sent) if message["role"] == "tool") < contents.index(expected_sent_cast)
            assert model.contexts[0][-1]["content"] == "question"
            assert (await http.get(f"/api/sessions/{sid}/preset")).json() == snapshot
            assert model.calls[-1]["params"]["temperature"] == 0.4
    asyncio.run(scenario())


@pytest.mark.parametrize("problem", ["nonempty", "missing", "disabled", "duplicate", "unknown", "multi_block_layer"])
def test_bad_fill_destinations_block_creation_atomically(problem):
    async def scenario():
        pipeline = template(problem == "multi_block_layer")
        target = pipeline.layers[1].fragments[0]
        if problem == "nonempty": target.content = "manually edited"
        if problem == "missing": target.fill_field = ""
        if problem == "disabled": pipeline.layers[1].enabled = False
        if problem == "duplicate": pipeline.layers[2].fragments[0].fill_field = "character_profiles"
        if problem == "unknown": target.fill_field = "arbitrary_field"
        if problem == "multi_block_layer": pipeline.layers[1].fragments.append(Fragment(id="extra", name="extra"))
        preset_id = await preset(pipeline)
        async with client() as http:
            selected = await card(http)
            base = await setup(http)
            before = (await http.get("/api/sessions")).json()
            result = await http.post("/api/sessions", json={"provider_id": base["provider_id"], "model": "m", "preset_id": preset_id, "character_ids": [selected["id"]]})
            assert result.status_code == 422, result.text
            assert (await http.get("/api/sessions")).json() == before
    asyncio.run(scenario())


def test_manual_content_stays_when_no_card_selected_and_whitespace_slots_can_fill():
    async def scenario():
        pipeline = template()
        pipeline.layers[0].fragments[1].content = "手写用户身份"
        pipeline.layers[1].fragments[0].content = " \n\t"
        preset_id = await preset(pipeline)
        async with client() as http:
            selected = await card(http)
            session = await setup(http, preset_id=preset_id, character_ids=[selected["id"]])
            snap = (await http.get(f"/api/sessions/{session['id']}/preset")).json()
            assert snap["pipeline"]["layers"][0]["fragments"][1]["content"] == "手写用户身份"
            assert "青崖 与 用户 交谈" in snap["pipeline"]["layers"][1]["fragments"][0]["content"]
    asyncio.run(scenario())


def test_cards_without_preset_and_validation_of_selection():
    async def scenario():
        async with client() as http:
            selected = await card(http)
            session = await setup(http, character_ids=[selected["id"]])
            snap = (await http.get(f"/api/sessions/{session['id']}/preset")).json()
            assert snap["info"]["origin"] == "characters" and selected["name"] in str(snap["pipeline"])
            for selection in ({"character_ids": [selected["id"], selected["id"]]}, {"character_ids": ["missing"]},
                              {"user_card_id": selected["id"], "character_ids": [selected["id"]]}):
                result = await http.post("/api/sessions", json={"provider_id": session["provider_id"], "model": "m", **selection})
                assert result.status_code == 422
    asyncio.run(scenario())


def test_character_crud_revision_conflict_and_snapshot_survives_delete():
    async def scenario():
        async with client() as http:
            first = await card(http, tags=[" test ", "test", " "])
            assert first["tags"] == ["test"]
            updated = await http.put(f"/api/characters/{first['id']}", json={"name": "new", "content": "new content", "expected_revision": 1})
            assert updated.json()["revision"] == 2
            stale = await http.put(f"/api/characters/{first['id']}", json={"name": "stale", "content": "stale", "expected_revision": 1})
            assert stale.status_code == 409
            assert (await http.get("/api/characters")).json()["items"][0]["name"] == "new"
            assert (await http.delete(f"/api/characters/{first['id']}")).status_code == 204
            assert (await http.get("/api/characters")).json()["items"] == []
            assert (await http.post("/api/characters", json={"name": "  ", "content": "x"})).status_code == 422
    asyncio.run(scenario())


def png_card(raw):
    def chunk(kind, payload):
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)
    data = base64.b64encode(json.dumps(raw).encode())
    return b"\x89PNG\r\n\x1a\n" + chunk(b"tEXt", b"chara\x00" + data) + chunk(b"IEND", b"")


@pytest.mark.parametrize("format", ["json", "png"])
def test_import_card_parses_text_and_preserves_templates_without_executing_extensions(format):
    raw = {"spec": "chara_card_v2", "data": {"name": "测试角色", "description": "{{char}} meets {{user}}", "personality": "安静",
           "mes_example": "sample", "tags": ["tag"], "extensions": {"script": "never execute"}}}
    async def scenario():
        async with client() as http:
            data = json.dumps(raw).encode() if format == "json" else png_card(raw)
            result = await http.post(f"/api/characters/import?filename=card.{format}", content=data)
            assert result.status_code == 201, result.text
            parsed = result.json()
            assert "{{char}} meets {{user}}" in parsed["content"] and "安静" in parsed["content"]
            assert "never execute" not in parsed["content"]
            assert parsed["name"] == "测试角色"
            assert (await http.post("/api/characters/import?filename=bad.png", content=b"bad")).status_code == 422
    asyncio.run(scenario())


def test_field_catalog_and_server_rejects_arbitrary_binding_on_save_and_preview():
    async def scenario():
        preset_id = await preset(template())
        async with client() as http:
            fields = (await http.get("/api/presets/fields")).json()["items"]
            assert [field["value"] for field in fields] == [
                "",
                "user_profile",
                "character_profiles",
                "char_description",
                "char_personality",
                "char_scenario",
                "dialogue_examples",
                "world_background",
                "world_info_before",
                "world_info_after",
                "writing_style",
                "conversation_context",
                "reply_instruction",
                "turn_direction",
                "reply_revision",
            ]
            assert all(field["label"] and field["description"] for field in fields)
            spec = template().to_dict()
            spec["layers"][1]["fragments"][0]["fill_field"] = "made_up"
            assert (await http.post("/api/presets", json={"preset_id": preset_id, "spec": spec})).status_code == 422
            assert (await http.post("/api/presets/preview", json={"spec": spec})).status_code == 422
            exported = export_st(template())
            role = next(prompt for prompt in exported["prompts"] if prompt["identifier"] == "roles")
            role["extensions"]["pipeline"]["fill_field"] = "made_up"
            assert (await http.post("/api/presets/import/st", json=exported)).status_code == 422
    asyncio.run(scenario())
