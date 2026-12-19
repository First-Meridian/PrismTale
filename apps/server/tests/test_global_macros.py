"""M7: global macros must actually reach the payload, and stay visible when they don't."""

import asyncio
import json
from typing import Any, Dict, List

import pytest
from cryptography.fernet import Fernet

from loom_engine import Pipeline, assemble
from loom_server.db import session as dbsession
from loom_server.db import store
from loom_server.security import crypto
from loom_server.services import chat as chat_service
from loom_server.services import presets as preset_service
from loom_server.services.settings import load_global_macros, merge_global_macros, save_global_macros


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "loom.db"))
    monkeypatch.setenv("LOOM_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield tmp_path
    chat_service.reset_provider_factory()


def call(method: str, path: str, **kwargs):
    from httpx import ASGITransport, AsyncClient

    from loom_server.main import create_app

    async def scenario():
        transport = ASGITransport(app=create_app())
        async with AsyncClient(transport=transport, base_url="http://test") as http:
            return await http.request(method, path, **kwargs)

    return asyncio.run(scenario())


def _pipeline_with_macro(name: str) -> Pipeline:
    from loom_engine import Fragment, Injection, Layer

    return Pipeline(
        id="p",
        name="p",
        layers=[
            Layer(
                id="layer_core",
                name="core",
                injection=Injection(mode="anchor", anchor="pre_history"),
                collapse="never",
                fragments=[
                    Fragment(
                        id="f1",
                        name="body",
                        role="system",
                        content="长度={{target_length}} 文件={{current_chapter_file}}",
                        order=0,
                    )
                ],
            )
        ],
        macros={},
        vars={},
        params={},
        prefill={"enabled": False, "text": ""},
        postprocess={"rules": []},
        tools={"mode": "off", "choice": "auto", "max_rounds": 1, "bindings": []},
        requires=[],
        export={},
    )


def test_macro_hints_cover_common_writing_macros(env):
    response = call("GET", "/api/settings/macro-hints")
    assert response.status_code == 200
    hints = {item["name"]: item for item in response.json()["items"]}
    for name in (
        "current_chapter_file",
        "target_length",
        "conversation_id",
        "perspective_rules",
        "ipc_pipe_name",
    ):
        assert name in hints, name
        assert hints[name]["description"], "字典必须带说明"
        assert hints[name]["example"], "字典必须带示例值"


def test_global_macros_are_stored_and_returned(env):
    saved = call("PUT", "/api/settings/macros", json={"macros": {"target_length": "3000"}})
    assert saved.status_code == 200
    assert saved.json()["macros"] == {"target_length": "3000"}

    fetched = call("GET", "/api/settings/macros")
    assert fetched.json()["macros"] == {"target_length": "3000"}


def test_preset_value_wins_over_global(env):
    pipeline = _pipeline_with_macro("x")
    pipeline.macros = {"target_length": "本地"}
    merged = merge_global_macros(pipeline, {"target_length": "全局", "current_chapter_file": "a.md"})
    assert merged.macros["target_length"] == "本地"
    assert merged.macros["current_chapter_file"] == "a.md"


def test_merge_is_what_removes_the_unknown(env):
    pipeline = _pipeline_with_macro("x")
    before = assemble(pipeline, [], 42)
    assert before.unknown == {"{{target_length}}": 1, "{{current_chapter_file}}": 1}

    merge_global_macros(
        pipeline, {"target_length": "3000", "current_chapter_file": "chapter_01.md"}
    )
    after = assemble(pipeline, [], 42)
    assert after.unknown == {}
    assert "3000" in after.messages[0].content
    assert "chapter_01.md" in after.messages[0].content


def test_preview_uses_global_macros(env):
    call("PUT", "/api/settings/macros", json={"macros": {"target_length": "1800"}})

    async def setup() -> str:
        async with dbsession.connected() as conn:
            created = await store.insert_preset(
                conn,
                name="macro probe",
                spec_json=json.dumps(_pipeline_with_macro("x").to_dict(), ensure_ascii=False),
                lineage_id="lin_probe",
                version=1,
                is_builtin=0,
            )
        return created["id"]

    preset_id = asyncio.run(setup())
    preview = call("POST", "/api/presets/%s/preview" % preset_id, json={"seed": 42}).json()
    assert preview["report"]["unknown"] == {"{{current_chapter_file}}": 1}
    assert "1800" in preview["messages"][0]["content"]


def test_legacy_chat_blocks_residual_macros(env):
    """An unresolved template must not reach the provider or insert a question."""
    from loom_server.providers.base import Capabilities, Event

    class Fake:
        capabilities = Capabilities(stream=True)

        async def stream(self, *, model, messages, params=None, cancel=None, tools=None, tool_choice=None):
            yield Event(type="text", text="ok")

    async def scenario():
        async with dbsession.connected() as conn:
            provider = await store.insert_provider(
                conn, name="p", kind="openai", base_url=None, api_key_enc=crypto.encrypt("sk-x")
            )
            session = await store.insert_session(
                conn,
                provider_id=provider["id"],
                model="m",
                title="t",
                params={},
                preset_snapshot=_pipeline_with_macro("x").to_json(),
            )
        chat_service.set_provider_factory(lambda row, key: Fake())
        from loom_server.providers.base import ProviderError
        with pytest.raises(ProviderError, match="未定义宏"):
            await chat_service.prepare_turn(session["id"], "hi")
        async with dbsession.connected() as conn:
            assert not await store.list_messages(conn, session["id"])
            assert (await store.get_session(conn, session["id"]))["preset_freeze_error"]

    asyncio.run(scenario())


def test_identity_defaults(env):
    response = call("GET", "/api/settings/identity")
    assert response.status_code == 200
    assert response.json() == {
        "user_name": "User",
        "characters": [{"name": "Assistant", "profile": ""}],
        "char_names": ["Assistant"],
    }


def test_identity_reaches_the_preview(env):
    from loom_engine import Fragment, Injection, Layer

    pipeline = Pipeline(
        id="p",
        name="cast probe",
        layers=[
            Layer(
                id="layer_core",
                name="core",
                injection=Injection(mode="anchor", anchor="pre_history"),
                collapse="never",
                fragments=[
                    Fragment(
                        id="f1",
                        name="cast",
                        role="system",
                        content=(
                            "读者={{user}} 主角={{char}} 配角={{char2}} 名单={{char_list}}\n"
                            "主角设定={{char_profile}}\n配角设定={{char2_profile}}\n"
                            "全部设定={{char_profiles}}"
                        ),
                        order=0,
                    )
                ],
            )
        ],
    )

    saved = call(
        "PUT",
        "/api/settings/identity",
        json={
            "user_name": "小明",
            "characters": [
                {"name": "甲", "profile": "剑客，寡言"},
                {"name": "乙", "profile": "商人，怕死"},
            ],
        },
    )
    assert saved.status_code == 200
    assert saved.json()["char_names"] == ["甲", "乙"]

    preview = call(
        "POST", "/api/presets/preview", json={"spec": pipeline.to_dict(), "seed": 42}
    ).json()
    rendered = preview["messages"][0]["content"]
    assert "读者=小明" in rendered
    assert "主角=甲" in rendered
    assert "配角=乙" in rendered
    assert "名单=甲、乙" in rendered
    assert "主角设定=剑客，寡言" in rendered
    assert "配角设定=商人，怕死" in rendered
    assert "【甲】\n剑客，寡言" in rendered


def test_identity_blank_input_falls_back_to_defaults(env):
    saved = call(
        "PUT",
        "/api/settings/identity",
        json={"user_name": "  ", "characters": [{"name": "   ", "profile": "x"}]},
    )
    assert saved.json()["user_name"] == "User"
    assert saved.json()["char_names"] == ["Assistant"]


def test_identity_accepts_the_legacy_char_names_shape(env):
    """Old saved settings stored a plain list; loading must still work."""
    import asyncio as _asyncio

    from loom_server.db import session as _dbsession
    from loom_server.db import store as _store

    async def seed():
        async with _dbsession.connected() as conn:
            await _store.set_setting(
                conn, "identity", '{"user_name": "老用户", "char_names": ["甲"]}'
            )

    _asyncio.run(seed())
    loaded = call("GET", "/api/settings/identity").json()
    assert loaded["user_name"] == "老用户"
    assert loaded["characters"] == [{"name": "甲", "profile": ""}]
