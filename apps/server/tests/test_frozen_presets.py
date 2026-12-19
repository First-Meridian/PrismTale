import asyncio
import json
import sqlite3

import pytest
from cryptography.fernet import Fernet
from httpx import ASGITransport, AsyncClient
from prompt_engine import Fragment, Injection, Layer, Pipeline, assemble
from app.db import session as dbsession, store
from app.main import create_app
from app.providers.base import Event
from app.security import crypto
from app.services import chat, frozen_presets, presets, runs
from chat_fakes import context_of, tool


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_DB", str(tmp_path / "freeze.db"))
    monkeypatch.setenv("APP_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


def template(content="{{user}}|{{char}}|{{char_profile}}|{{length}}|{{model}}|{{date}}|{{uuid}}"):
    return Pipeline(id="test", name="Frozen test", layers=[
        Layer(id="before", name="Before", injection=Injection(mode="anchor", anchor="pre_history"), collapse="never",
              fragments=[Fragment(id="one", name="Prompt", content=content)]),
    ], params={"temperature": 0.7})


async def setup(pipeline=None):
    async with dbsession.connected() as conn:
        provider = await store.insert_provider(conn, name="test", kind="openai", base_url=None, api_key_enc=None)
        preset = await store.insert_preset(conn, name="Frozen test", spec_json=(pipeline or template()).to_json(), lineage_id="lineage", version=2, is_builtin=0)
        await store.set_setting(conn, "macros", json.dumps({"length": "800"}))
        await store.set_setting(conn, "identity", json.dumps({"user_name": "Reader", "characters": [{"name": "Hero", "profile": "knows {{user}}"}]}))
    return provider["id"], preset["id"]


def client():
    return AsyncClient(transport=ASGITransport(app=create_app()), base_url="http://test")


async def create(http, provider, preset, seed=42):
    response = await http.post("/api/sessions", json={"provider_id": provider, "model": "original-model", "preset_id": preset, "seed": seed})
    assert response.status_code == 201, response.text
    return response.json()


def test_frozen_prompt_survives_global_preset_model_changes_and_regeneration(env, monkeypatch):
    async def scenario():
        provider, preset = await setup()
        async with client() as http:
            session = await create(http, provider, preset)
            sid = session["id"]
            initial = (await http.get(f"/api/sessions/{sid}/preset")).json()
            content = initial["pipeline"]["layers"][0]["fragments"][0]["content"]
            assert "Reader|Hero|knows Reader|800|original-model|" in content
            assert initial["info"]["frozen_at"][:10] in content
            assert initial["info"]["version"] == 2
            assert "{{" not in content
            async with dbsession.connected() as conn:
                await store.set_setting(conn, "macros", '{"length":"1500"}')
                await store.set_setting(conn, "identity", '{"user_name":"Other","characters":[{"name":"Other Hero","profile":"different"}]}')
                await presets.save_version(conn, preset, spec=template("NEW PRESET").to_dict())
            patched = await http.patch(f"/api/sessions/{sid}", json={"model": "next-model"})
            assert patched.status_code == 200
            assert patched.json()["frozen_preset"] == initial["info"]

            def forbidden(*args, **kwargs):
                raise AssertionError("Frozen chat must not invoke the macro engine")
            monkeypatch.setattr("prompt_engine.assembly.MacroEngine", forbidden)
            async def forbidden_load(*args):
                raise AssertionError("Frozen chat must not read global settings")
            monkeypatch.setattr(frozen_presets, "load_global_macros", forbidden_load)
            monkeypatch.setattr(frozen_presets, "load_identity", forbidden_load)
            captured = []
            class Fake:
                async def stream(self, **kwargs):
                    captured.append(kwargs)
                    yield tool("submit_reply", {"content": "answer"})
            chat.set_provider_factory(lambda *_: Fake())
            async for _ in chat.stream_chat(sid, "first"):
                pass
            async for _ in chat.stream_chat(sid, "second {{length}}"):
                pass
            async with dbsession.connected() as conn:
                replies = [m for m in await store.list_messages(conn, sid) if m["role"] == "assistant"]
                logs = await store.list_logs(conn, sid)
                assert all(json.loads(log["request_json"])["preset_snapshot"] == initial["info"] for log in logs)
            prep = await chat.prepare_turn(sid, "", regenerate_message_id=replies[0]["id"])
            assert prep.messages[0]["content"] == content
            assert prep.seed == 42
            assert prep.model == "next-model"
            assert [m["content"] for m in context_of(prep.messages)["messages"]] == ["first"]
            assert [call["messages"][0]["content"] for call in captured] == [content, content]
            assert context_of(captured[1]["messages"])["messages"][-1]["content"] == "second {{length}}"
            assert all(call["params"]["temperature"] == 0.7 for call in captured)
            exported = (await http.get(f"/api/sessions/{sid}/export?format=json")).json()
            assert exported["preset_snapshot"]["pipeline"] == initial["pipeline"]
            assert exported["session"]["frozen_preset"] == initial["info"]
    asyncio.run(scenario())


def test_compilation_order_depth_prefill_and_tools(env):
    async def scenario():
        pipeline = template("{{setvar::counter::3}}BEGIN {{roll::100}}")
        pipeline.layers += [
            Layer(id="after", name="After", injection=Injection(mode="anchor", anchor="post_history"), fragments=[Fragment(id="after", name="After", content="AFTER {{incvar::counter}}", order=2)]),
            Layer(id="depth", name="Depth", injection=Injection(mode="depth", depth=1), fragments=[Fragment(id="depth", name="Depth", content="DEPTH {{getvar::counter}}", order=1)]),
            Layer(id="off", name="Off", enabled=False, fragments=[Fragment(id="off", name="Off", content="{{undefined_in_disabled}}"), Fragment(id="locked", name="Locked", locked=True, content="{{setvar::counter::8}}", order=3)]),
        ]
        pipeline.prefill = {"enabled": True, "text": "PREFILL {{getvar::counter}} {{char}}"}
        pipeline.tools = {"mode": "native", "bindings": [{"name": "test", "description": "{{length}} {{getvar::counter}}", "parameters": {"type": "object"}}]}
        provider, preset = await setup(pipeline)
        async with client() as http:
            session = await create(http, provider, preset)
            snapshot = (await http.get(f"/api/sessions/{session['id']}/preset")).json()
            spec = snapshot["pipeline"]
            assert spec["macros"] == spec["vars"] == {}
            assert spec["layers"][1]["fragments"][0]["content"] == "AFTER 9"
            assert spec["layers"][2]["fragments"][0]["content"] == "DEPTH 9"
            assert spec["layers"][3]["fragments"][0]["content"] == ""
            assert spec["prefill"]["text"] == "PREFILL 9 Hero"
            assert spec["tools"]["bindings"][0]["description"] == "800 9"
            for count in (1, 3, 10):
                history = [{"role": "user", "content": f"message {n}"} for n in range(count)]
                messages = [m for m in assemble(Pipeline.from_dict(spec), history, literal=True).messages if "reply_instruction" not in m.source_ids]
                assert [m.content for m in messages][-(count + 3):-3] == [m["content"] for m in history]
                assert [m.content for m in messages][-3:] == ["DEPTH 9", "AFTER 9", "PREFILL 9 Hero"]
    asyncio.run(scenario())


@pytest.mark.parametrize("content,macros,match", [
    ("{{missing}}", {}, "未定义宏"),
    ("{{loop}}", {"loop": "{{other}}", "other": "{{loop}}"}, "循环引用"),
    ("{{broken", {}, "格式不完整"),
])
def test_invalid_macros_prevent_session_creation(env, content, macros, match):
    async def scenario():
        pipeline = template(content)
        pipeline.macros = macros
        pipeline.macro_mode = "strict"
        provider, preset = await setup(pipeline)
        async with client() as http:
            result = await http.post("/api/sessions", json={"provider_id": provider, "model": "m", "preset_id": preset})
            assert result.status_code == 422
            assert match in result.json()["detail"]
            assert "Prompt [one]" in result.json()["detail"]
            assert (await http.get("/api/sessions")).json()["items"] == []
    asyncio.run(scenario())


def test_snapshot_is_immutable_and_independent_of_source(env):
    async def scenario():
        provider, preset = await setup()
        async with client() as http:
            session = await create(http, provider, preset, seed=None)
            sid = session["id"]
            initial = (await http.get(f"/api/sessions/{sid}/preset")).json()
            assert isinstance(initial["info"]["seed"], int)
            assert (await http.patch(f"/api/sessions/{sid}", json={"mode": "plain"})).status_code == 409
            assert (await http.patch(f"/api/sessions/{sid}", json={"preset_id": "another"})).status_code == 422
            assert (await http.patch(f"/api/sessions/{sid}", json={"frozen_preset": {}})).status_code == 422
            async with dbsession.connected() as conn:
                with pytest.raises(sqlite3.IntegrityError, match="immutable"):
                    await conn.execute("UPDATE sessions SET preset_frozen_json=NULL WHERE id=?", (sid,))
                await conn.rollback()
                await conn.execute("DELETE FROM presets WHERE id=?", (preset,))
                await conn.commit()
            assert (await http.post(f"/api/sessions/{sid}/preset/freeze")).status_code == 200
            assert (await http.get(f"/api/sessions/{sid}/preset")).json() == initial
            assert (await http.delete(f"/api/sessions/{sid}")).status_code == 204
    asyncio.run(scenario())


def test_legacy_migration_is_once_and_preserves_original(env):
    async def scenario():
        provider, preset = await setup()
        original = template().to_json()
        async with dbsession.connected() as conn:
            created = await store.insert_session(conn, provider_id=provider, model="legacy-model", title="legacy", params={"preset_id": preset, "seed": 7, "mode": "preset_no_prefill"}, preset_snapshot=original)
        await frozen_presets.migrate_existing()
        async with dbsession.connected() as conn:
            first = await store.get_session(conn, created["id"])
            await store.set_setting(conn, "macros", '{"length":"2000"}')
        await frozen_presets.migrate_existing()
        async with dbsession.connected() as conn:
            second = await store.get_session(conn, created["id"])
        assert first["preset_frozen_json"] == second["preset_frozen_json"]
        assert second["preset_snapshot_json"] == original
        assert json.loads(second["preset_frozen_json"])["info"]["origin"] == "migrated"
        assert json.loads(second["params_json"])["mode"] == "preset_no_prefill"
    asyncio.run(scenario())


def test_failed_migration_requires_explicit_retry_and_does_not_insert_messages(env):
    async def scenario():
        provider, _ = await setup()
        async with dbsession.connected() as conn:
            strict_pipe = template("{{missing}}")
            strict_pipe.macro_mode = "strict"
            created = await store.insert_session(conn, provider_id=provider, model="m", title="legacy", preset_snapshot=strict_pipe.to_json())
        sid = created["id"]
        await frozen_presets.migrate_existing()
        async with client() as http:
            state = (await http.get(f"/api/sessions/{sid}")).json()
            assert state["has_preset"] and state["preset_freeze_error"]
            assert not state["frozen_preset"]
            response = await http.post(f"/api/sessions/{sid}/preset/freeze")
            assert response.status_code == 422
            from fastapi import HTTPException
            with pytest.raises(HTTPException) as error:
                await runs.reserve(sid, "failed-freeze", "chat", {"text": "not inserted"})
            assert error.value.status_code == 422
            async with dbsession.connected() as conn:
                assert await store.list_messages(conn, sid) == []
                await store.set_setting(conn, "macros", '{"missing":"repaired"}')
            await frozen_presets.migrate_existing()
            assert (await http.get(f"/api/sessions/{sid}")).json()["preset_freeze_error"]
            repaired = await http.post(f"/api/sessions/{sid}/preset/freeze")
            assert repaired.status_code == 200
            assert repaired.json()["preset_freeze_error"] is None
            assert (await chat.prepare_turn(sid, "new question")).messages[0]["content"] == "repaired"
    asyncio.run(scenario())
