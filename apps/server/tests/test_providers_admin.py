"""Provider admin: model catalogue probing + deletion semantics."""

import asyncio
import json

import httpx
import pytest
from cryptography.fernet import Fernet

from loom_server.db import session as dbsession
from loom_server.db import store
from loom_server.providers.catalog import ModelListError, list_models
from loom_server.security import crypto


def _client(handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


# --------------------------------------------------------------------------- #
# catalogue parsing
# --------------------------------------------------------------------------- #
def test_catalog_parses_openai_family():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/models")
        assert request.headers["authorization"] == "Bearer sk-x"
        return httpx.Response(200, json={"data": [{"id": "gpt-x"}, {"id": "gpt-y"}]})

    items = asyncio.run(list_models("openai", "sk-x", "https://example.test/v1", _client(handler)))
    assert [item["name"] for item in items] == ["gpt-x", "gpt-y"]


def test_catalog_parses_anthropic_and_keeps_display_name():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["x-api-key"] == "sk-ant"
        return httpx.Response(
            200, json={"data": [{"id": "claude-x", "display_name": "Claude X"}]}
        )

    items = asyncio.run(
        list_models("anthropic", "sk-ant", "https://example.test/v1", _client(handler))
    )
    assert items == [{"name": "claude-x", "display_name": "Claude X"}]


def test_catalog_strips_gemini_models_prefix():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["x-goog-api-key"] == "AIza"
        return httpx.Response(
            200,
            json={"models": [{"name": "models/gemini-2.0", "displayName": "Gemini 2.0"}]},
        )

    items = asyncio.run(
        list_models("gemini", "AIza", "https://example.test/v1beta", _client(handler))
    )
    assert items == [{"name": "gemini-2.0", "display_name": "Gemini 2.0"}]


def test_catalog_redacts_key_on_failure():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text="bad key sk-secret-123")

    with pytest.raises(ModelListError) as excinfo:
        asyncio.run(list_models("openai", "sk-secret-123", "https://example.test/v1", _client(handler)))
    assert "sk-secret-123" not in str(excinfo.value)
    assert excinfo.value.status == 401


# --------------------------------------------------------------------------- #
# API
# --------------------------------------------------------------------------- #
@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "loom.db"))
    monkeypatch.setenv("LOOM_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield tmp_path


@pytest.fixture()
def client(env):
    """Cheap client factory: each call gets its own app/transport."""

    def make():
        from httpx import ASGITransport, AsyncClient

        from loom_server.main import create_app

        return AsyncClient(transport=ASGITransport(app=create_app()), base_url="http://test")

    return make


def call(method: str, path: str, **kwargs):
    from httpx import ASGITransport, AsyncClient

    from loom_server.main import create_app

    async def scenario():
        transport = ASGITransport(app=create_app())
        async with AsyncClient(transport=transport, base_url="http://test") as http:
            return await http.request(method, path, **kwargs)

    return asyncio.run(scenario())


def test_create_provider_stores_models_and_default(env):
    created = call(
        "POST",
        "/api/providers",
        json={
            "name": "p",
            "kind": "openai",
            "api_key": "sk-test",
            "models": ["gpt-4o-mini", "gpt-4o"],
            "default_model": "gpt-4o",
        },
    )
    assert created.status_code == 201
    body = created.json()
    assert body["models"] == ["gpt-4o", "gpt-4o-mini"]
    assert body["default_model"] == "gpt-4o"

    listed = call("GET", "/api/providers").json()["items"][0]
    assert listed["models"] == ["gpt-4o", "gpt-4o-mini"]


def test_create_provider_defaults_to_first_model(env):
    body = call(
        "POST",
        "/api/providers",
        json={"name": "p", "kind": "openai", "api_key": "k", "models": ["a", "b"]},
    ).json()
    assert body["default_model"] == "a"


def test_probe_models_reuses_saved_key(env):
    created = call(
        "POST", "/api/providers", json={"name": "p", "kind": "openai", "api_key": "sk-saved"}
    ).json()

    seen = {}

    async def fake_list(kind, api_key, base_url=None, client=None):
        seen["key"] = api_key
        return [{"name": "m1", "display_name": "m1"}]

    import loom_server.api.providers as api_providers

    original = api_providers.list_models
    api_providers.list_models = fake_list
    try:
        response = call("POST", "/api/providers/models", json={"provider_id": created["id"]})
    finally:
        api_providers.list_models = original

    assert response.status_code == 200
    assert response.json()["items"][0]["name"] == "m1"
    assert seen["key"] == "sk-saved"


@pytest.mark.parametrize("kind", ["openai", "anthropic", "gemini"])
def test_refresh_models_previews_then_adds_only_selected_models(env, monkeypatch, kind):
    created = call("POST", "/api/providers", json={
        "name": "p", "kind": kind, "api_key": "sk-saved",
        "base_url": "https://example.test/v1", "models": ["existing", "retired"],
        "default_model": "retired",
    }).json()
    path = "/api/providers/%s/models" % created["id"]

    async def fake_list(kind, api_key, base_url=None, client=None):
        assert kind == created["kind"]
        assert api_key == "sk-saved"
        assert base_url == "https://example.test/v1"
        return [
            {"name": "existing", "display_name": "Existing"},
            {"name": "fresh", "display_name": "Fresh"},
            {"name": "unselected", "display_name": "Unselected"},
        ]

    import loom_server.api.providers as api_providers

    monkeypatch.setattr(api_providers, "list_models", fake_list)
    response = call("GET", path + "?refresh=true")
    assert response.status_code == 200
    assert [item["name"] for item in response.json()["items"]] == ["existing", "fresh", "unselected"]
    # Refresh and cancellation must leave the saved selection untouched.
    assert call("GET", "/api/providers").json()["items"][0] == created
    assert [item["name"] for item in call("GET", path).json()["items"]] == ["existing", "retired"]

    added = call("POST", path, json={"models": ["fresh"]})
    assert added.status_code == 200
    assert added.json()["models"] == ["existing", "fresh", "retired"]
    assert added.json()["default_model"] == "retired"
    assert "sk-saved" not in added.text
    assert call("GET", "/api/providers").json()["items"][0] == added.json()

    call("GET", path + "?refresh=true")
    assert call("GET", "/api/providers").json()["items"][0] == added.json()


def test_add_models_deduplicates_and_preserves_existing_metadata(env):
    created = call("POST", "/api/providers", json={"name": "p", "models": ["existing"]}).json()

    async def setup():
        async with dbsession.connected() as conn:
            await store.replace_models(conn, created["id"], [{"name": "existing", "display_name": "Keep me"}])
            return (await store.list_models(conn, created["id"]))[0]

    original = asyncio.run(setup())
    path = "/api/providers/%s/models" % created["id"]
    for _ in range(2):
        response = call("POST", path, json={"models": [" existing ", " new/Model ", "new/Model"]})
        assert response.status_code == 200
        assert response.json()["models"] == ["existing", "new/Model"]
        assert response.json()["default_model"] == "existing"

    async def read():
        async with dbsession.connected() as conn:
            return (await store.list_models(conn, created["id"]))[0]

    assert asyncio.run(read()) == original


def test_add_first_models_sets_default(env):
    created = call("POST", "/api/providers", json={"name": "p"}).json()
    response = call("POST", "/api/providers/%s/models" % created["id"], json={"models": ["z", "a"]})
    assert response.status_code == 200
    assert response.json()["models"] == ["a", "z"]
    assert response.json()["default_model"] == "z"


@pytest.mark.parametrize("models", [[], [""], ["valid", "  "], [None]])
def test_add_models_rejects_invalid_selection_without_changes(env, models):
    created = call("POST", "/api/providers", json={"name": "p", "models": ["existing"]}).json()
    response = call("POST", "/api/providers/%s/models" % created["id"], json={"models": models})
    assert response.status_code == 422
    assert call("GET", "/api/providers").json()["items"][0] == created


def test_models_missing_provider_returns_404(env):
    assert call("GET", "/api/providers/missing/models?refresh=true").status_code == 404
    assert call("POST", "/api/providers/missing/models", json={"models": ["m"]}).status_code == 404
    assert call("PUT", "/api/providers/missing/models", json={"models": []}).status_code == 404


def test_update_model_selection_adds_and_removes_without_changing_sessions(env):
    created = call("POST", "/api/providers", json={
        "name": "p", "models": ["keep", "remove"], "default_model": "keep",
    }).json()

    async def setup():
        async with dbsession.connected() as conn:
            await store.insert_session(conn, provider_id=created["id"], model="remove", title="t", params={})
            await conn.execute("UPDATE models SET display_name = 'Keep me' WHERE name = 'keep'")
            await conn.commit()
            return (await store.list_models(conn, created["id"]))[0]

    original = asyncio.run(setup())
    sessions = call("GET", "/api/sessions").json()
    path = "/api/providers/%s/models" % created["id"]
    for _ in range(2):
        response = call("PUT", path, json={"models": [" keep ", "new/Model", "new/Model"]})
        assert response.status_code == 200
        assert response.json()["models"] == ["keep", "new/Model"]
        assert response.json()["default_model"] == "keep"
    assert call("GET", "/api/providers").json()["items"][0] == response.json()
    assert call("GET", "/api/sessions").json() == sessions

    async def read():
        async with dbsession.connected() as conn:
            return (await store.list_models(conn, created["id"]))[0]

    assert asyncio.run(read()) == original


@pytest.mark.parametrize("models,default", [(["z", "a"], "z"), ([], None)])
def test_update_selection_replaces_removed_default_or_clears_it(env, models, default):
    created = call("POST", "/api/providers", json={"name": "p", "models": ["old"]}).json()
    response = call("PUT", "/api/providers/%s/models" % created["id"], json={"models": models})
    assert response.status_code == 200
    assert response.json()["models"] == sorted(models)
    assert response.json()["default_model"] == default
    assert call("GET", "/api/providers").json()["items"][0] == response.json()


@pytest.mark.parametrize("body", [{}, {"models": None}, {"models": ["keep", " "]}])
def test_update_selection_rejects_invalid_input_without_changes(env, body):
    created = call("POST", "/api/providers", json={"name": "p", "models": ["keep"]}).json()
    response = call("PUT", "/api/providers/%s/models" % created["id"], json=body)
    assert response.status_code == 422
    assert call("GET", "/api/providers").json()["items"][0] == created


def test_update_selection_rolls_back_removals_if_saving_fails(env, monkeypatch):
    created = call("POST", "/api/providers", json={"name": "p", "models": ["old"]}).json()
    add_models = store.add_models

    async def fail_after_insert(conn, provider_id, items, **kwargs):
        await add_models(conn, provider_id, items, **kwargs)
        raise RuntimeError("save failed")

    monkeypatch.setattr(store, "add_models", fail_after_insert)
    with pytest.raises(RuntimeError, match="save failed"):
        call("PUT", "/api/providers/%s/models" % created["id"], json={"models": ["new"]})
    assert call("GET", "/api/providers").json()["items"][0] == created


@pytest.mark.parametrize("result", [[], ModelListError("upstream unavailable")])
def test_refresh_empty_or_failed_preserves_selection(env, monkeypatch, result):
    created = call("POST", "/api/providers", json={"name": "p", "models": ["existing"]}).json()

    async def fake_list(*args):
        if isinstance(result, ModelListError):
            raise result
        return result

    import loom_server.api.providers as api_providers

    monkeypatch.setattr(api_providers, "list_models", fake_list)
    response = call("GET", "/api/providers/%s/models?refresh=true" % created["id"])
    assert response.status_code == (502 if isinstance(result, ModelListError) else 200)
    assert call("GET", "/api/providers").json()["items"][0] == created


def test_delete_provider_without_sessions(env):
    created = call("POST", "/api/providers", json={"name": "p", "kind": "openai"}).json()
    assert call("DELETE", "/api/providers/%s" % created["id"]).status_code == 204
    assert call("GET", "/api/providers").json()["items"] == []


def test_delete_provider_keeps_sessions_and_detaches_connection(env):
    created = call("POST", "/api/providers", json={"name": "p", "kind": "openai"}).json()

    async def setup():
        async with dbsession.connected() as conn:
            await store.insert_session(
                conn, provider_id=created["id"], model="m", title="t", params={}
            )

    asyncio.run(setup())

    removed = call("DELETE", "/api/providers/%s?force=true" % created["id"])
    assert removed.status_code == 204
    assert call("GET", "/api/providers").json()["items"] == []
    sessions = call("GET", "/api/sessions").json()["items"]
    assert len(sessions) == 1
    assert sessions[0]["provider_id"] is None
