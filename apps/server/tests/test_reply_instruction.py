import asyncio
import json

import pytest
from loom_engine import Fragment, Injection, Layer, Pipeline, build_pipeline, export_st

from loom_server.db import session as dbsession, store
from loom_server.services import chat, preset_fields, tool_chat
from chat_fakes import Model, client, context_of, frames, setup


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "reply-guide.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


async def seed():
    pipeline = Pipeline(id="p", name="Editable guide", layers=[
        Layer(id="main", name="Main", collapse="never", fragments=[
            Fragment(id="before", name="Before", content="BEFORE", order=0),
            Fragment(id="context", name="Context", fill_field="conversation_context", order=1),
        ]),
        Layer(id="tail", name="Tail", collapse="never", fragments=[
            Fragment(id="after", name="After", content="AFTER", order=2),
        ]),
    ])
    async with dbsession.connected() as conn:
        row = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="guide", version=1)
    return row["id"], pipeline


def guide_of(spec):
    return next(fragment for block in spec["layers"] for fragment in block["fragments"] if fragment.get("fill_field") == "reply_instruction")


def test_old_preset_exposes_default_editable_guide_with_a_real_preview_source():
    async def scenario():
        pid, original = await seed()
        async with client() as http:
            detail = (await http.get(f"/api/presets/{pid}")).json()
            guide = guide_of(detail["spec"])
            assert [block["id"] for block in detail["spec"]["layers"]] == [block.id for block in original.layers]
            assert detail["spec"]["layers"][-1]["id"] == "tail"
            assert guide in detail["spec"]["layers"][-1]["fragments"]
            assert guide["role"] == "system" and guide["content"] == tool_chat.GUIDE
            assert guide.get("injection") is None
            assert detail["spec"]["reply_instruction_position_version"] == 1
            assert detail["spec"]["reply_instruction_initialized"] is True
            preview = (await http.post("/api/presets/preview", json={"spec": detail["spec"]})).json()
            assert preview["messages"][-1]["source_ids"] == [guide["id"]]
            assert preview["rendered_fragments"][guide["id"]] == guide["content"]
            assert sum(guide["id"] in item["source_ids"] for item in preview["messages"]) == 1
            assert "reply_instruction" not in detail["fill_slots"]
            fields = (await http.get("/api/presets/fields")).json()["items"]
            assert next(field for field in fields if field["value"] == "reply_instruction")["default_content"] == tool_chat.GUIDE
            assert (await http.get(f"/api/presets/{pid}")).json() == detail
        async with dbsession.connected() as conn:
            assert json.loads((await store.get_preset(conn, pid))["spec_json"]) == original.to_dict()
    asyncio.run(scenario())


@pytest.mark.parametrize("kind", ["openai", "gemini"])
def test_custom_guide_position_text_and_role_are_saved_frozen_and_sent_without_hidden_tail(kind):
    async def scenario():
        pid, _ = await seed()
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            spec = (await http.get(f"/api/presets/{pid}")).json()["spec"]
            guide = guide_of(spec)
            guide.update(content="CUSTOM_GUIDE {{user}}: reply via submit_reply.", role="user",
                         injection={"mode": "anchor", "anchor": "start", "depth": 0})
            saved = (await http.post("/api/presets", json={"preset_id": pid, "spec": spec})).json()
            session = await setup(http, kind=kind, preset_id=saved["id"])
            path = f"/api/sessions/{session['id']}"
            frozen = (await http.get(path + "/preset")).json()
            frozen_guide = guide_of(frozen["pipeline"])
            assert "{{user}}" not in frozen_guide["content"]
            response = await http.post(path + "/chat", json={"text": "QUESTION"})
            assert frames(response.text)[-1][0] == "done", response.text
            sent = model.calls[0]["messages"]
            assert sent[0] == {"role": "user", "content": frozen_guide["content"]}
            assert sum("CUSTOM_GUIDE" in message["content"] for message in sent) == 1
            assert all(tool_chat.GUIDE not in message["content"] for message in sent)
            assert sent[-1]["content"] == "AFTER"
            preview = (await http.post("/api/presets/preview", json={"spec": spec, "history": context_of(sent)["messages"]})).json()
            assert preview["messages"][0]["source_ids"] == [guide["id"]]
            guide["content"] = "LATER_GUIDE"
            await http.post("/api/presets", json={"preset_id": saved["id"], "spec": spec})
            await http.post(path + "/chat", json={"text": "NEXT"})
            assert model.calls[-1]["messages"][0]["content"] == frozen_guide["content"]
            assert (await http.get(path + "/preset")).json() == frozen
    asyncio.run(scenario())


@pytest.mark.parametrize("action", ["disabled", "block_disabled", "empty", "delete", "delete_block"])
def test_disabled_empty_or_removed_guide_is_not_reinserted_on_preview_save_or_chat(action):
    async def scenario():
        pid, _ = await seed()
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            spec = (await http.get(f"/api/presets/{pid}")).json()["spec"]
            guide = guide_of(spec)
            if action == "disabled": guide["enabled"] = False
            if action == "block_disabled":
                next(block for block in spec["layers"] if guide in block["fragments"])["enabled"] = False
            if action == "empty": guide["content"] = ""
            if action == "delete":
                for block in spec["layers"]:
                    block["fragments"] = [item for item in block["fragments"] if item["id"] != guide["id"]]
            if action == "delete_block":
                spec["layers"] = [block for block in spec["layers"] if not any(item["id"] == guide["id"] for item in block["fragments"])]
            saved = (await http.post("/api/presets", json={"preset_id": pid, "spec": spec})).json()
            reopened = (await http.get(f"/api/presets/{saved['id']}")).json()["spec"]
            preview = (await http.post("/api/presets/preview", json={"spec": reopened})).json()
            assert all(tool_chat.GUIDE not in message["content"] for message in preview["messages"])
            session = await setup(http, preset_id=saved["id"])
            response = await http.post(f"/api/sessions/{session['id']}/chat", json={"text": "Q"})
            assert frames(response.text)[-1][0] == "done"
            assert all(tool_chat.GUIDE not in message["content"] for message in model.calls[0]["messages"])
            assert model.calls[0]["tools"][0]["function"]["name"] == "submit_reply"
            exported = (await http.get(f"/api/presets/{saved['id']}/export/st")).json()
            imported = (await http.post("/api/presets/import/st", json=exported)).json()
            reimported = (await http.post(f"/api/presets/{imported['id']}/preview", json={})).json()
            assert all(tool_chat.GUIDE not in message["content"] for message in reimported["messages"])
    asyncio.run(scenario())


@pytest.mark.parametrize("existing_guide", [False, True])
def test_old_frozen_snapshot_keeps_its_guide_position_or_gets_one_fallback_without_being_rewritten(existing_guide):
    async def scenario():
        _, pipeline = await seed()
        if existing_guide:
            pipeline.layers[0].fragments.append(Fragment(id="reply_instruction", name="Guide",
                fill_field="reply_instruction", content=tool_chat.GUIDE, order=3,
                injection=Injection(mode="depth", depth=0)))
            pipeline.reply_instruction_initialized = True
        async with client() as http:
            session = await setup(http)
            sid = session["id"]
        frozen = {"format": 1, "info": {"seed": 42}, "pipeline": pipeline.to_dict()}
        encoded = json.dumps(frozen)
        async with dbsession.connected() as conn:
            await store.update_session(conn, sid, {"preset_frozen_json": encoded})
        prep = await chat.prepare_turn(sid, "draft", preview=True)
        assert sum(message["content"] == tool_chat.GUIDE for message in prep.messages) == 1
        assert prep.messages[-1]["content"] == tool_chat.GUIDE
        async with dbsession.connected() as conn:
            assert (await store.get_session(conn, sid))["preset_frozen_json"] == encoded
    asyncio.run(scenario())


@pytest.mark.parametrize("enabled", [True, False])
def test_previous_generated_wrapper_is_unwrapped_without_changing_reply_content_or_activation(enabled):
    guide = Fragment(id="reply_instruction", name="Custom reply name", fill_field="reply_instruction",
                     content="CUSTOM GUIDE", role="user", order=3,
                     injection=Injection(mode="anchor", anchor="end"), collapse="never")
    pipeline = Pipeline(id="p", name="p", reply_instruction_initialized=True, layers=[
        Layer(id="existing", name="Existing", fragments=[Fragment(id="context", name="Context", fill_field="conversation_context")]),
        Layer(id="reply_instruction_block", name="回复控制", enabled=enabled,
              injection=Injection(mode="depth", depth=0), collapse="never", fragments=[guide]),
    ])
    preset_fields.ensure_chat_layers(pipeline)
    assert [block.id for block in pipeline.layers] == ["existing"]
    actual = pipeline.layers[0].fragments[-1]
    assert actual.content == "CUSTOM GUIDE" and actual.name == "Custom reply name" and actual.role == "user"
    assert actual.injection == Injection(mode="anchor", anchor="end")
    assert actual.enabled is enabled
    assert actual.order == 3
    assert sum(fragment.fill_field == "reply_instruction" for fragment in pipeline.fragments()) == 1


def test_user_named_block_with_other_content_is_not_unwrapped():
    pipeline = Pipeline(id="p", name="p", layers=[
        Layer(id="main", name="Main", fragments=[Fragment(id="ctx", name="Context", fill_field="conversation_context")]),
        Layer(id="reply_instruction_block", name="回复控制", injection=Injection(mode="depth", depth=0), collapse="never", fragments=[
            Fragment(id="reply_instruction", name="Guide", fill_field="reply_instruction", content="custom"),
            Fragment(id="custom", name="User content", content="keep me", order=2),
        ]),
    ])
    preset_fields.ensure_chat_layers(pipeline)
    assert len(pipeline.layers) == 2
    assert [fragment.id for fragment in pipeline.layers[1].fragments] == ["reply_instruction", "custom"]


def test_default_guide_can_share_legacy_material_container_without_field_conflict():
    pipeline = Pipeline(id="p", name="p", layers=[Layer(id="world", name="World", fill_field="world_background",
        fragments=[Fragment(id="world_text", name="World", content="manual world")])])
    preset_fields.ensure_chat_layers(pipeline)
    pipeline.validate()
    assert len(pipeline.layers) == 2  # Only the missing context container is added.
    assert pipeline.layers[0].fill_field == ""
    assert [fragment.fill_field for fragment in pipeline.layers[0].fragments] == ["world_background", "reply_instruction"]


@pytest.mark.parametrize("merge", ["keep", "merge"])
@pytest.mark.parametrize("mode", ["native", "simulated"])
def test_legacy_guide_reordered_into_core_matches_preview_saved_version_and_frozen_request(merge, mode):
    async def scenario():
        pipeline = Pipeline(id="p", name="Moved guide", reply_instruction_initialized=True,
            system_mode=merge, tools={"mode": mode}, layers=[
                Layer(id="core", name="Core", display_order=0,
                    injection=Injection(mode="anchor", anchor="pre_history"), fragments=[
                        Fragment(id="first", name="First", content="CORE_BEFORE", order=0),
                        Fragment(id="reply_instruction", name="Guide", content="MOVED_GUIDE{{setvar::guide_seen::in-core}}",
                            fill_field="reply_instruction", order=1, injection=Injection(mode="depth", depth=0), collapse="never"),
                        Fragment(id="next", name="Next", content="CORE_AFTER {{getvar::guide_seen}}", order=2),
                    ]),
                Layer(id="context_block", name="Context", display_order=1, fragments=[
                    Fragment(id="context", name="Context", fill_field="conversation_context", order=3),
                ]),
                Layer(id="tail", name="Tail", display_order=2,
                    injection=Injection(mode="anchor", anchor="post_history"), fragments=[
                        Fragment(id="last", name="Last", content="TAIL", order=4),
                    ]),
            ])
        async with dbsession.connected() as conn:
            row = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="moved", version=1)
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            spec = (await http.get(f"/api/presets/{row['id']}")).json()["spec"]
            assert guide_of(spec).get("injection") is None
            assert guide_of(spec)["order"] == 1
            assert spec["reply_instruction_position_version"] == 1
            draft_preview = (await http.post("/api/presets/preview", json={"spec": spec})).json()
            sources = [identifier for message in draft_preview["messages"] for identifier in message["source_ids"]]
            assert sources.index("first") < sources.index("reply_instruction") < sources.index("next") < sources.index("context") < sources.index("last")
            assert draft_preview["rendered_fragments"]["next"] == "CORE_AFTER in-core"
            saved = await http.post("/api/presets", json={"preset_id": row["id"], "spec": spec})
            assert saved.status_code == 201, saved.text
            reopened = (await http.get(f"/api/presets/{saved.json()['id']}")).json()["spec"]
            assert reopened == spec
            session = await setup(http, preset_id=saved.json()["id"])
            path = f"/api/sessions/{session['id']}"
            frozen = (await http.get(path + "/preset")).json()["pipeline"]
            assert frozen["reply_instruction_position_version"] == 1
            assert guide_of(frozen)["content"] == "MOVED_GUIDE"
            response = await http.post(path + "/chat", json={"text": "QUESTION"})
            assert frames(response.text)[-1][0] == "done", response.text
            sent = model.calls[0]["messages"]
            contents = "\n".join(message["content"] for message in sent)
            assert contents.index("CORE_BEFORE") < contents.index("MOVED_GUIDE") < contents.index("CORE_AFTER in-core") < contents.index("QUESTION") < contents.index("TAIL")
            assert contents.count("MOVED_GUIDE") == 1
            assert tool_chat.GUIDE not in contents
            if mode == "native":
                at = next(index for index, message in enumerate(sent) if message["role"] == "tool")
                assert sent[at - 1]["tool_calls"][0]["id"] == sent[at]["tool_call_id"]
                assert sent[at - 2]["role"] == "user"
            preview = (await http.post("/api/presets/preview", json={"spec": reopened, "history": context_of(sent)["messages"]})).json()
            assert [(message["role"], message["content"]) for message in preview["messages"]] == [
                (message["role"], message["content"]) for message in sent]
            assert (await http.get(path + "/preset")).json()["pipeline"] == frozen
        async with dbsession.connected() as conn:
            assert json.loads((await store.get_preset(conn, row["id"]))["spec_json"]) == pipeline.to_dict()
    asyncio.run(scenario())


def test_legacy_guide_at_end_of_core_gets_a_core_order_without_regrouping_other_content():
    pipeline = Pipeline(id="p", name="p", layers=[
        Layer(id="core", name="Core", display_order=0, fragments=[
            Fragment(id="first", name="First", content="FIRST", order=0),
            Fragment(id="second", name="Second", content="SECOND", order=2),
            Fragment(id="reply_instruction", name="Guide", fill_field="reply_instruction", content="GUIDE", order=99,
                injection=Injection(mode="depth", depth=0)),
        ]),
        Layer(id="other", name="Other", display_order=1, fragments=[
            Fragment(id="interleaved", name="Interleaved", content="INTERLEAVED", order=1),
            Fragment(id="context", name="Context", fill_field="conversation_context", order=3),
            Fragment(id="last", name="Last", content="LAST", order=4),
        ]),
    ])
    preset_fields.ensure_chat_layers(pipeline)
    assert [fragment.id for fragment in sorted(pipeline.fragments(), key=lambda item: item.order)] == [
        "first", "interleaved", "second", "reply_instruction", "context", "turn_direction", "reply_revision", "last"]
    normalized = pipeline.to_dict()
    assert preset_fields.ensure_chat_layers(pipeline).to_dict() == normalized


def test_explicit_tail_position_after_migration_survives_save_export_freeze_and_chat():
    async def scenario():
        pid, _ = await seed()
        model = Model()
        chat.set_provider_factory(lambda *_: model)
        async with client() as http:
            spec = (await http.get(f"/api/presets/{pid}")).json()["spec"]
            guide = guide_of(spec)
            guide.update(content="EXPLICIT_TAIL", injection={"mode": "depth", "anchor": "", "depth": 0})
            saved = (await http.post("/api/presets", json={"preset_id": pid, "spec": spec})).json()
            reopened = (await http.get(f"/api/presets/{saved['id']}")).json()["spec"]
            assert guide_of(reopened)["injection"] == guide["injection"]
            exported = (await http.get(f"/api/presets/{saved['id']}/export/st")).json()
            restored = preset_fields.ensure_chat_layers(build_pipeline(exported))
            assert restored.reply_instruction_position_version == 1
            assert guide_of(restored.to_dict())["injection"] == guide["injection"]
            session = await setup(http, preset_id=saved["id"])
            response = await http.post(f"/api/sessions/{session['id']}/chat", json={"text": "QUESTION"})
            assert frames(response.text)[-1][0] == "done", response.text
            assert model.calls[0]["messages"][-1]["content"] == "EXPLICIT_TAIL"
    asyncio.run(scenario())
