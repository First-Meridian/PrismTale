import asyncio

import pytest
from loom_engine import Fragment, Layer

from loom_server.db import session as dbsession
from loom_server.services import chat
from test_character_cards import card, preset, template
from chat_fakes import Model, client, frames, setup


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "materials.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


async def material(http, kind, content="literal {{char}} {{user}} {{roll::99}}"):
    response = await http.post("/api/materials", json={"kind": kind, "name": kind, "content": content})
    assert response.status_code == 201, response.text
    return response.json()


def test_three_material_types_remain_separate_and_wrong_kind_cannot_be_bound():
    async def scenario():
        async with client() as http:
            role = await card(http)
            world = await material(http, "world_background")
            style = await material(http, "writing_style")
            assert (await http.get("/api/characters")).json()["items"] == [role]
            for item in (world, style):
                assert (await http.get(f"/api/materials?kind={item['kind']}")).json()["items"] == [item]
            assert (await http.get("/api/materials?kind=arbitrary")).status_code == 422
            base = await setup(http)
            for selection in ({"character_ids": [world["id"]]}, {"world_card_id": style["id"]}, {"style_card_id": role["id"]}):
                result = await http.post("/api/sessions", json={"provider_id": base["provider_id"], "model": "test", **selection})
                assert result.status_code == 422
            change_type = await http.put(f"/api/materials/{world['id']}", json={"kind": "writing_style", "name": "new", "content": "content", "expected_revision": 1})
            assert change_type.status_code == 409
    asyncio.run(scenario())


@pytest.mark.parametrize("document_mode", [False, True])
def test_materials_fill_once_as_literal_blocks_and_remain_frozen(document_mode):
    async def scenario():
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            world = await material(http, "world_background", "WORLD {{char}} {{user}}")
            style = await material(http, "writing_style", "STYLE {{roll::99}}\nuser: sample\nassistant: example")
            pipeline = template()
            pipeline.layers.append(Layer(id="world", name="world", fill_field="world_background", collapse="never",
                fragments=[Fragment(id="world_content", name="world content", order=5)]))
            pipeline.layers.append(Layer(id="style", name="style", collapse="never",
                fragments=[Fragment(id="style_content", name="style content", fill_field="writing_style", order=6)]))
            preset_id = await preset(pipeline)
            before = (await http.get(f"/api/presets/{preset_id}")).json()
            session = await setup(http, preset_id=preset_id, world_card_id=world["id"], style_card_id=style["id"], document_mode=document_mode)
            path = f"/api/sessions/{session['id']}"
            frozen = (await http.get(path + "/preset")).json()
            assert frozen["materials"]["world_background"]["id"] == world["id"]
            assert frozen["materials"]["writing_style"]["revision"] == 1
            assert (await http.get(f"/api/presets/{preset_id}")).json() == before
            await http.put(f"/api/materials/{world['id']}", json={"kind": "world_background", "name": "new", "content": "new world", "expected_revision": 1})
            await http.delete(f"/api/materials/{style['id']}")
            response = await http.post(path + "/chat", json={"text": "question"})
            assert frames(response.text)[-1][0] == "done"
            contents = [m["content"] for m in model.calls[0]["messages"]]
            assert sum("WORLD {{char}} {{user}}" in text for text in contents) == 1
            assert sum("STYLE {{roll::99}}" in text for text in contents) == 1
            assert "sample" not in [m["content"] for m in model.calls[0]["messages"] if m["role"] == "user"]
            assert (await http.get(path + "/preset")).json() == frozen
    asyncio.run(scenario())


@pytest.mark.parametrize("kind,argument", [("world_background", "world_card_id"), ("writing_style", "style_card_id")])
def test_material_fills_default_or_requires_an_empty_enabled_preset_slot(kind, argument):
    async def scenario():
        async with client() as http:
            item = await material(http, kind)
            session = await setup(http, **{argument: item["id"]})
            frozen = (await http.get(f"/api/sessions/{session['id']}/preset")).json()
            assert frozen["materials"][kind]["id"] == item["id"]
            pipeline = template()
            pipeline.layers.append(Layer(id="material", name="material", fragments=[Fragment(id="material_content", name="manual", fill_field=kind, content="handwritten")]))
            preset_id = await preset(pipeline)
            info = (await http.get(f"/api/presets/{preset_id}")).json()
            assert not info["fill_slots"][kind]["available"]
            response = await http.post("/api/sessions", json={"provider_id": session["provider_id"], "model": "test", "preset_id": preset_id, argument: item["id"]})
            assert response.status_code == 422 and "已有正文" in response.json()["detail"]
    asyncio.run(scenario())


@pytest.mark.parametrize("kind", ["world_background", "writing_style"])
def test_plain_text_import_keeps_material_literal_and_does_not_use_role_card_parser(kind):
    async def scenario():
        async with client() as http:
            text = "# material\n{{char}} <START>\nline two"
            result = await http.post(f"/api/materials/import?kind={kind}&filename=setting.md", content=text.encode())
            assert result.status_code == 201
            assert result.json()["content"] == text and result.json()["kind"] == kind
            assert result.json()["name"] == "setting"
            assert (await http.post(f"/api/materials/import?kind={kind}&filename=card.png", content=b"png")).status_code == 422
    asyncio.run(scenario())
