"""Preset library: seeding, preview determinism, layer overrides, versioning."""

import asyncio
import json

import pytest
from cryptography.fernet import Fernet
from httpx import ASGITransport, AsyncClient

from _preset_fixtures import (
    sample_base_pipeline,
    sample_default_pipeline,
    sample_full_pipeline,
    sample_gate_probe_st,
)
from app.db import session as dbsession
from app.db import store
from app.main import create_app
from app.security import crypto


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_DB", str(tmp_path / "app.db"))
    monkeypatch.setenv("APP_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()

    async def setup():
        await dbsession.migrate()
        async with dbsession.connected() as conn:
            for lineage, pipe in (
                ("lin_default", sample_default_pipeline()),
                ("lin_sample_base", sample_base_pipeline()),
                ("lin_sample_full", sample_full_pipeline()),
            ):
                await store.insert_preset(
                    conn,
                    name=pipe.name,
                    spec_json=pipe.to_json(),
                    lineage_id=lineage,
                    version=1,
                    is_builtin=1,
                )

    asyncio.run(setup())
    yield


def call(method: str, path: str, **kwargs):
    async def scenario():
        transport = ASGITransport(app=create_app())
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.request(method, path, **kwargs)

    return asyncio.run(scenario())


def _presets() -> list:
    response = call("GET", "/api/presets")
    assert response.status_code == 200
    return response.json()["items"]


def _find(name_part: str) -> dict:
    for item in _presets():
        if name_part.lower() in item["name"].lower():
            return item
    raise AssertionError("没有找到预设：%s（现有 %s）" % (name_part, [p["name"] for p in _presets()]))


def test_builtin_presets_are_seeded(env):
    items = _presets()
    names = [item["name"] for item in items]
    assert len(items) == 3, names
    assert any("Full" in name for name in names)
    assert any("Base" in name for name in names)
    assert any("Default" in name for name in names)
    assert all(item["is_builtin"] for item in items)


def test_preview_sources_use_ids_for_duplicate_names_and_merged_messages(env):
    from prompt_engine import Fragment, Injection, Layer, Pipeline

    pipeline = Pipeline(id="sources", name="sources", system_mode="merge", layers=[
        Layer(id="pre", name="Before", injection=Injection(mode="anchor", anchor="pre_history"), fragments=[
            Fragment(id="first", name="Same name", content="{{setvar::value::from earlier block}}FIRST", order=0),
            Fragment(id="second", name="Same name", content="SECOND {{getvar::value}}", order=1),
        ]),
        Layer(id="depth", name="Depth", injection=Injection(mode="depth", depth=0), fragments=[
            Fragment(id="third", name="Same name", content="THIRD", order=2),
        ]),
    ], prefill={"enabled": True, "text": "{{getvar::value}}"})
    response = call("POST", "/api/presets/preview", json={"spec": pipeline.to_dict(), "history": [{"role": "user", "content": "question"}], "include_traces": True})
    assert response.status_code == 200
    payload = response.json()
    assert payload["messages"][0]["source_ids"] == ["first", "second"]
    assert payload["messages"][0]["sources"] == ["Same name"] * 2
    assert payload["rendered_fragments"]["second"] == "SECOND from earlier block"
    assert payload["messages"][1]["source_ids"] == ["<tool_protocol>"]
    assert payload["messages"][3]["role"] == "tool"
    assert payload["messages"][4]["source_ids"] == ["third", "reply_instruction"]
    assert payload["rendered_fragments"]["reply_instruction"]


def test_preview_distinguishes_disabled_and_empty_blocks(env):
    from prompt_engine import Fragment, Layer, Pipeline

    pipeline = Pipeline(id="states", name="states", layers=[Layer(id="layer", name="layer", fragments=[
        Fragment(id="off", name="off", content="{{setvar::value::wrong}}", enabled=False),
        Fragment(id="empty", name="empty", content="{{setvar::value::right}}", order=1),
        Fragment(id="visible", name="visible", content="{{getvar::value}}", order=2),
    ])])
    payload = call("POST", "/api/presets/preview", json={"spec": pipeline.to_dict()}).json()
    assert "off" not in payload["rendered_fragments"]
    assert payload["rendered_fragments"]["empty"] == ""
    assert payload["rendered_fragments"]["visible"] == "right"
    assert payload["messages"][0]["source_ids"] == ["visible"]


def test_preview_of_full_preset(env):
    preset = _find("Full")
    response = call("POST", "/api/presets/%s/preview" % preset["id"], json={"seed": 42})
    assert response.status_code == 200
    body = response.json()

    assert body["report"]["counts"]["emitted"] == 10
    assert body["groups"] == 7
    assert body["layers"] == 10
    assert body["messages"][-1]["role"] == "system"
    assert sum(message["role"] == "tool" for message in body["messages"]) == 1
    assert body["chars"] > 100
    assert body["approx_tokens"] > 20


def test_preview_is_deterministic_per_seed(env):
    preset = _find("Full")
    first = call("POST", "/api/presets/%s/preview" % preset["id"], json={"seed": 42}).json()
    second = call("POST", "/api/presets/%s/preview" % preset["id"], json={"seed": 42}).json()
    assert first["messages"] == second["messages"]
    assert first["chars"] == second["chars"]


def test_disabling_a_layer_shrinks_the_preview_and_is_reported(env):
    preset = _find("Full")
    detail = call("GET", "/api/presets/%s" % preset["id"]).json()
    policy_layers = [
        layer for layer in detail["spec"]["layers"] if (layer.get("tags") or [""])[0] == "policy"
    ]
    assert policy_layers, "预设应该有一个规则约束层"

    before = call("POST", "/api/presets/%s/preview" % preset["id"], json={"seed": 42}).json()
    overrides = {layer["id"]: False for layer in policy_layers}
    after = call(
        "POST",
        "/api/presets/%s/preview" % preset["id"],
        json={"seed": 42, "overrides": overrides},
    ).json()

    dropped = before["chars"] - after["chars"]
    assert dropped > 0, "关掉规则层必须少字符"

    policy_ids = set(overrides)
    were_emitted = [
        row
        for row in before["report"]["items"]
        if row["layer_id"] in policy_ids and row["state"] == "emitted"
    ]
    assert were_emitted, "规则层应该本来有发射的块"
    now_emitted = {row["identifier"] for row in after["report"]["items"] if row["state"] == "emitted"}
    assert all(row["identifier"] not in now_emitted for row in were_emitted)

    counts_before = before["report"]["counts"]["emitted"]
    counts_after = after["report"]["counts"]["emitted"]
    assert counts_after == counts_before - len(were_emitted)


def test_disable_then_reenable_restores_exact_chars(env):
    preset = _find("Full")
    detail = call("GET", "/api/presets/%s" % preset["id"]).json()
    policy = [layer["id"] for layer in detail["spec"]["layers"] if (layer.get("tags") or [""])[0] == "policy"]

    base = call("POST", "/api/presets/%s/preview" % preset["id"], json={"seed": 42}).json()
    off = call(
        "POST", "/api/presets/%s/preview" % preset["id"], json={"seed": 42, "overrides": {policy[0]: False}}
    ).json()
    on = call(
        "POST", "/api/presets/%s/preview" % preset["id"], json={"seed": 42, "overrides": {policy[0]: True}}
    ).json()
    assert on["chars"] == base["chars"]
    assert off["chars"] < base["chars"]


def test_import_st_preset_from_payload(env):
    preset_json = sample_gate_probe_st()
    response = call("POST", "/api/presets/import/st", json=preset_json)
    assert response.status_code == 201
    created = response.json()
    # External ST presets default to classic_chat (source content + context + turn guidance, no reply_instruction).
    assert created["fragments"] == 8
    assert created["protocol"] == "classic_chat"
    assert created["name"]


def test_export_st_endpoint_round_trips(env):
    preset = _find("Base")
    response = call("GET", "/api/presets/%s/export/st" % preset["id"])
    assert response.status_code == 200
    body = response.json()

    assert body["prompts"], "导出的预设必须有 prompts"
    assert any(block["identifier"] == "chatHistory" for block in body["prompts"])
    assert body["squash_system_messages"] is False

    reimported = call("POST", "/api/presets/import/st", json=body)
    assert reimported.status_code == 201
    created = reimported.json()

    original = call("POST", "/api/presets/%s/preview" % preset["id"], json={"seed": 42}).json()
    again = call("POST", "/api/presets/%s/preview" % created["id"], json={"seed": 42}).json()
    assert [m["content"] for m in original["messages"]] == [m["content"] for m in again["messages"]]


def test_versioning_creates_a_new_row(env):
    preset = _find("Default")
    detail = call("GET", "/api/presets/%s" % preset["id"]).json()
    spec = detail["spec"]
    spec["name"] = spec["name"] + " v2"

    saved = call("POST", "/api/presets", json={"preset_id": preset["id"], "spec": spec})
    assert saved.status_code == 201
    assert saved.json()["version"] == 2

    versions = call("GET", "/api/presets/%s/versions" % preset["id"]).json()["items"]
    assert [item["version"] for item in versions] == [2, 1]

    latest = [item for item in _presets() if item["lineage_id"] == preset["lineage_id"]]
    assert len(latest) == 1 and latest[0]["version"] == 2


def test_preview_can_return_macro_traces(env):
    preset = _find("Full")
    plain = call("POST", "/api/presets/%s/preview" % preset["id"], json={"seed": 42}).json()
    assert plain.get("traces") is None

    traced = call(
        "POST",
        "/api/presets/%s/preview" % preset["id"],
        json={"seed": 42, "include_traces": True},
    ).json()
    traces = traced["traces"]
    assert len(traces) >= 7, len(traces)
    kinds = {trace["kind"] for trace in traces}
    assert {"roll", "random", "setvar", "getvar"} <= kinds
    first = traces[0]
    assert first["raw"].startswith("{{") and first["frag"]
    # same assembly, only the trace channel differs
    assert traced["chars"] == plain["chars"]


def test_fragment_order_drives_emission(env):
    """D-10: order lives on the fragment, so renumbering == dragging a layer."""
    preset = _find("Full")
    spec = call("GET", "/api/presets/%s" % preset["id"]).json()["spec"]

    base = call("POST", "/api/presets/preview", json={"spec": spec, "seed": 42}).json()

    reversed_spec = json.loads(json.dumps(spec))
    pairs = [(layer, fragment) for layer in reversed_spec["layers"] for fragment in layer["fragments"]]
    for index, (_layer, fragment) in enumerate(reversed(pairs)):
        fragment["order"] = index

    moved = call("POST", "/api/presets/preview", json={"spec": reversed_spec, "seed": 42}).json()

    assert moved["report"]["counts"]["emitted"] == base["report"]["counts"]["emitted"]
    base_order = [tuple(message["sources"]) for message in base["messages"]]
    moved_order = [tuple(message["sources"]) for message in moved["messages"]]
    assert moved_order != base_order, "重编号后发射顺序必须变化"
    assert moved_order[0] != base_order[0]


def test_dragging_a_layer_keeps_its_blocks_together(env):
    """Renumbering in layer order must not scramble intra-layer order."""
    preset = _find("Full")
    spec = call("GET", "/api/presets/%s" % preset["id"]).json()["spec"]

    mutated = json.loads(json.dumps(spec))
    layers = mutated["layers"]
    pre = sorted(
        [layer for layer in layers if layer["injection"]["anchor"] == "pre_history"],
        key=lambda l: min(f["order"] for f in l["fragments"]),
    )
    post = [layer for layer in layers if layer["injection"]["anchor"] != "pre_history"]
    assert len(pre) >= 2

    reordered = list(reversed(pre)) + post
    counter = 0
    for layer in reordered:
        for fragment in layer["fragments"]:
            fragment["order"] = counter
            counter += 1
    mutated["layers"] = reordered

    preview = call("POST", "/api/presets/preview", json={"spec": mutated, "seed": 42}).json()
    assert preview["messages"], "必须有消息"
    assert preview["messages"][0]["sources"][0] == reordered[0]["fragments"][0]["name"]


def test_system_mode_merge_folds_system_blocks_on_request(env):
    """Default keeps blocks apart; explicit "merge" folds them into one."""
    preset = _find("Full")
    spec = call("GET", "/api/presets/%s" % preset["id"]).json()["spec"]
    spec["system_mode"] = "merge"

    merged = call("POST", "/api/presets/preview", json={"spec": spec, "seed": 42}).json()
    default = call("POST", "/api/presets/%s/preview" % preset["id"], json={"seed": 42}).json()

    removed = len(default["messages"]) - len(merged["messages"])
    assert removed > 0 and merged["chars"] - default["chars"] == 2 * removed
    for payload in (merged, default):
        at = next(i for i, message in enumerate(payload["messages"]) if message["role"] == "tool")
        assert payload["messages"][at - 1]["tool_calls"][0]["id"] == payload["messages"][at]["tool_call_id"]


def test_duplicate_creates_an_independent_preset(env):
    preset = _find("Full")
    original = call("GET", "/api/presets/%s" % preset["id"]).json()

    response = call("POST", "/api/presets/%s/duplicate" % preset["id"], json={})
    assert response.status_code == 201
    copy = response.json()

    assert copy["id"] != preset["id"]
    assert copy["lineage_id"] != original["lineage_id"], "副本必须是一条新血脉"
    assert copy["version"] == 1
    assert copy["name"] == original["name"] + " 副本"
    assert copy["layers"] == original["layers"]

    copied = call("GET", "/api/presets/%s" % copy["id"]).json()
    assert copied["spec"] == original["spec"], "内容必须一模一样"

    # editing the copy must not touch the original
    spec = copied["spec"]
    spec["name"] = "改过的副本"
    call("POST", "/api/presets", json={"preset_id": copy["id"], "spec": spec, "name": "副本 v2"})
    assert call("GET", "/api/presets/%s" % preset["id"]).json()["spec"] == original["spec"]


def test_duplicate_accepts_a_custom_name(env):
    preset = _find("Default")
    copy = call(
        "POST", "/api/presets/%s/duplicate" % preset["id"], json={"name": "测试用预设"}
    ).json()
    assert copy["name"] == "测试用预设"


def test_duplicate_missing_preset_returns_404(env):
    assert call("POST", "/api/presets/preset_nope/duplicate", json={}).status_code == 404


def test_preview_accepts_an_unsaved_spec(env):
    preset = _find("Full")
    detail = call("GET", "/api/presets/%s" % preset["id"]).json()
    spec = detail["spec"]

    before = len(_presets())
    response = call(
        "POST", "/api/presets/preview", json={"spec": spec, "seed": 42, "include_traces": True}
    )
    assert response.status_code == 200
    body = response.json()
    assert body["report"]["counts"]["emitted"] == 10
    assert len(body["traces"]) >= 7
    assert len(_presets()) == before, "预览未保存的 spec 不应落库"

    # editing the spec is reflected immediately
    mutated = json.loads(json.dumps(spec))
    mutated["layers"] = [layer for layer in mutated["layers"] if (layer.get("tags") or [""])[0] != "policy"]
    thinner = call("POST", "/api/presets/preview", json={"spec": mutated, "seed": 42}).json()
    assert thinner["chars"] < body["chars"]
