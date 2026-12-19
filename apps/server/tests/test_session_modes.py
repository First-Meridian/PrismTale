"""M8: per-session switches — plain mode and no-prefill mode."""

import asyncio
import json
from typing import Any, Dict, List

import pytest
from cryptography.fernet import Fernet

from loom_engine import Fragment, Injection, Layer, Pipeline
from loom_server.db import session as dbsession
from loom_server.db import store
from loom_server.providers.base import Capabilities, Event
from loom_server.security import crypto
from loom_server.services import chat as chat_service
from chat_fakes import tool


def _pipeline() -> Pipeline:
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
                        name="sys",
                        role="system",
                        content="PRESET-MARKER 你是小说助手。",
                        order=0,
                    )
                ],
            )
        ],
        macros={},
        vars={},
        params={"temperature": 0.4},
        prefill={"enabled": True, "text": "<content>", "require_capability": "prefill"},
        postprocess={"rules": []},
        tools={"mode": "off", "choice": "auto", "max_rounds": 1, "bindings": []},
        requires=[],
        export={},
    )


class Capture:
    capabilities = Capabilities(stream=True)

    def __init__(self) -> None:
        self.calls: List[Dict[str, Any]] = []

    async def stream(self, *, model, messages, params=None, cancel=None, tools=None, tool_choice=None):
        self.calls.append({"messages": [dict(m) for m in messages], "params": params})
        yield tool("submit_reply", {"content": "ok"})


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "loom.db"))
    monkeypatch.setenv("LOOM_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield tmp_path
    chat_service.reset_provider_factory()


def _run(mode: str | None) -> Dict[str, Any]:
    capture = Capture()

    async def scenario():
        async with dbsession.connected() as conn:
            provider = await store.insert_provider(
                conn, name="p", kind="openai", base_url=None, api_key_enc=crypto.encrypt("sk-x")
            )
            params = {"mode": mode} if mode else {}
            session = await store.insert_session(
                conn,
                provider_id=provider["id"],
                model="m",
                title="t",
                params=params,
                preset_snapshot=_pipeline().to_json(),
            )
        chat_service.set_provider_factory(lambda row, key: capture)
        chunks = []
        async for chunk in chat_service.stream_chat(session["id"], "你好"):
            chunks.append(chunk)
        return "".join(chunks), session["id"]

    raw, session_id = asyncio.run(scenario())
    return {"raw": raw, "call": capture.calls[0], "session_id": session_id}


def test_default_mode_uses_preset_without_legacy_prefill(env):
    result = _run(None)
    messages = result["call"]["messages"]
    assert any("PRESET-MARKER" in str(m["content"]) for m in messages)
    assert all(message["content"] != "<content>" for message in messages)
    assert any(message["role"] == "tool" for message in messages)
    assert result["call"]["params"]["temperature"] == 0.4, "采样参数必须透传"


def test_plain_mode_skips_the_preset(env):
    result = _run("plain")
    messages = result["call"]["messages"]
    assert not any("PRESET-MARKER" in str(m["content"]) for m in messages)
    assert all(m["content"] != "<content>" for m in messages)
    assert "event: done" in result["raw"]


def test_no_prefill_mode_drops_the_tail(env):
    result = _run("preset_no_prefill")
    messages = result["call"]["messages"]
    assert any("PRESET-MARKER" in str(m["content"]) for m in messages), "预设仍然生效"
    assert messages[-1]["content"] != "<content>", "prefill 尾条必须移除"
    assert "event: done" in result["raw"]


def test_session_patch_switches_model_and_mode(env):
    from httpx import ASGITransport, AsyncClient

    from loom_server.main import create_app

    async def scenario():
        async with dbsession.connected() as conn:
            provider = await store.insert_provider(
                conn, name="p", kind="openai", base_url=None, api_key_enc=crypto.encrypt("sk-x")
            )
            session = await store.insert_session(
                conn, provider_id=provider["id"], model="old", title="t", params={}
            )
        transport = ASGITransport(app=create_app())
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            patched = await client.patch(
                "/api/sessions/%s" % session["id"],
                json={"model": "new-model", "mode": "plain"},
            )
            bad = await client.patch(
                "/api/sessions/%s" % session["id"], json={"mode": "nope"}
            )
            return patched, bad

    patched, bad = asyncio.run(scenario())
    assert patched.status_code == 200
    body = patched.json()
    assert body["model"] == "new-model"
    assert body["mode"] == "plain"
    assert bad.status_code == 400
