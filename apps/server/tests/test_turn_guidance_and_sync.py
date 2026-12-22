import asyncio
import json

import pytest
from cryptography.fernet import Fernet
from prompt_engine import Fragment, Injection, Layer, Pipeline

from app.db import session as dbsession, store
from app.providers.base import Event
from app.security import crypto
from app.services import chat, presets, tool_chat
from chat_fakes import Model, client, context_of, frames, setup, tool


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_DB", str(tmp_path / "guidance-sync.db"))
    monkeypatch.setenv("APP_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


def workflow_preset() -> Pipeline:
    """Multi-block preset where post-context blocks form a strict closing sequence."""
    return Pipeline(
        id="story_flow",
        name="Story Flow",
        turn_guidance_initialized=True,
        reply_instruction_initialized=True,
        reply_instruction_position_version=1,
        layers=[
            Layer(
                id="transcript",
                name="Transcript",
                collapse="never",
                fragments=[
                    Fragment(id="open_tx", name="Open", role="user", content="<transcript>", order=0),
                    Fragment(id="ctx", name="Context", fill_field="conversation_context", order=1),
                    Fragment(
                        id="dir",
                        name="本轮回复指导",
                        role="user",
                        fill_field="turn_direction",
                        content="[DIRECTOR {{char}}]: {{guidance}}",
                        collapse="never",
                        order=2,
                    ),
                    Fragment(
                        id="rev",
                        name="改稿重写引导",
                        role="user",
                        fill_field="reply_revision",
                        content="[EDITOR {{char}}]\nDRAFT:\n{{draft}}\nFIX:\n{{guidance}}",
                        collapse="never",
                        order=3,
                    ),
                    Fragment(id="close_tx", name="Close", role="user", content="</transcript>", order=4),
                ],
            ),
            Layer(
                id="dispatch",
                name="IDE Dispatch",
                injection=Injection(mode="anchor", anchor="post_history"),
                collapse="never",
                fragments=[
                    Fragment(id="rule", name="Style Rule", role="system", content="FROZEN_RULE {{roll::1000}}", order=5),
                    Fragment(id="patchable", name="Patchable Rule", role="system", content="UNFROZEN_V1 {{user}}", order=6, frozen=False),
                    Fragment(id="reply_instruction", name="Submit Guide", role="system", fill_field="reply_instruction", content="SUBMIT_V1", order=7),
                ],
            ),
        ],
    )


class SeqModel(Model):
    def __init__(self, replies: list[str]):
        super().__init__()
        self._queue = list(replies)

    async def stream(self, **request):
        self.reply = self._queue.pop(0) if self._queue else "fallback"
        async for event in super().stream(**request):
            yield event


def test_turn_direction_and_guided_regeneration_respect_preset_position_and_keep_history_clean():
    async def scenario():
        pipeline = workflow_preset()
        async with dbsession.connected() as conn:
            await store.set_setting(conn, "identity", json.dumps({"user_name": "Reader", "characters": [{"name": "Story", "profile": ""}]}))
            preset_row = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="lin_story", version=1)
        model = SeqModel(["First misty answer", "Blind reroll answer", "Revised second version", "Rewritten without draft", "Second turn answer"])
        chat.set_provider_factory(lambda *_: model)

        async with client() as http:
            session = await setup(http, preset_id=preset_row["id"])
            sid = session["id"]
            path = f"/api/sessions/{sid}"

            # 1. Send message with turn direction: positioned inside <transcript> before </transcript>, NOT at tail!
            res1 = await http.post(path + "/chat", json={"text": "山道上有什么？", "direction": "重点写雨后青苔与寒意"})
            assert frames(res1.text)[-1][0] == "done", res1.text
            sent1 = model.calls[0]["messages"]
            joined1 = "\n".join(m.get("content") or "" for m in sent1)
            assert joined1.index("<transcript>") < joined1.index("[DIRECTOR Story]: 重点写雨后青苔与寒意") < joined1.index("</transcript>") < joined1.index("SUBMIT_V1")
            assert "[EDITOR Story]" not in joined1
            assert context_of(sent1)["messages"] == [{"id": context_of(sent1)["messages"][0]["id"], "role": "user", "content": "山道上有什么？"}]

            msgs = (await http.get(path + "/messages")).json()["items"]
            u1 = next(m for m in msgs if m["role"] == "user")
            a1 = next(m for m in msgs if m["role"] == "assistant")
            assert u1["content"] == "山道上有什么？"
            assert u1["meta"]["direction"] == "重点写雨后青苔与寒意"
            assert a1["meta"]["guidance"] == {"kind": "user_direction", "text": "重点写雨后青苔与寒意"}

            # 2. Blind regenerate inherits u1's turn direction automatically:
            res2 = await http.post(path + "/regenerate", json={"message_id": a1["id"]})
            assert frames(res2.text)[-1][0] == "done", res2.text
            sent2 = model.calls[1]["messages"]
            assert any("[DIRECTOR Story]: 重点写雨后青苔与寒意" in (m.get("content") or "") for m in sent2)
            msgs = (await http.get(path + "/messages")).json()["items"]
            a2 = [m for m in msgs if m["role"] == "assistant"][-1]
            assert a2["meta"]["guidance"] == {"kind": "user_direction", "text": "重点写雨后青苔与寒意"}

            # 3. Guided regenerate WITH draft (based on version 1 = a1): activates reply_revision, NOT turn_direction!
            res3 = await http.post(
                path + "/regenerate",
                json={"message_id": a1["id"], "instruction": "保留寒意，在结尾加一声鸦鸣", "include_draft": True},
            )
            assert frames(res3.text)[-1][0] == "done", res3.text
            sent3 = model.calls[2]["messages"]
            joined3 = "\n".join(m.get("content") or "" for m in sent3)
            assert "[DIRECTOR Story]" not in joined3
            assert joined3.index("<transcript>") < joined3.index("[EDITOR Story]\nDRAFT:\nFirst misty answer\nFIX:\n保留寒意，在结尾加一声鸦鸣") < joined3.index("</transcript>")
            msgs = (await http.get(path + "/messages")).json()["items"]
            a3 = [m for m in msgs if m["role"] == "assistant"][-1]
            assert a3["meta"]["guidance"] == {
                "kind": "revision",
                "text": "保留寒意，在结尾加一声鸦鸣",
                "include_draft": True,
                "based_on_message_id": a1["id"],
                "based_on_version": 1,
            }

            # 4. Guided regenerate WITHOUT draft (include_draft=False): activates turn_direction with new instruction, omits draft!
            res4 = await http.post(
                path + "/regenerate",
                json={"message_id": a3["id"], "instruction": "完全换个视角，写山下客栈", "include_draft": False},
            )
            assert frames(res4.text)[-1][0] == "done", res4.text
            sent4 = model.calls[3]["messages"]
            joined4 = "\n".join(m.get("content") or "" for m in sent4)
            assert "[EDITOR Story]" not in joined4
            assert "First misty answer" not in joined4 and "Revised second version" not in joined4
            assert "[DIRECTOR Story]: 完全换个视角，写山下客栈" in joined4
            msgs = (await http.get(path + "/messages")).json()["items"]
            a4 = [m for m in msgs if m["role"] == "assistant"][-1]
            assert a4["meta"]["guidance"] == {
                "kind": "rewrite",
                "text": "完全换个视角，写山下客栈",
                "include_draft": False,
                "based_on_message_id": a3["id"],
            }

            # 5. Next normal turn (u2 without direction): NO guidance/revision layers emitted, and u1's direction is NOT in context!
            res5 = await http.post(path + "/chat", json={"text": "继续往下走"})
            assert frames(res5.text)[-1][0] == "done", res5.text
            sent5 = model.calls[4]["messages"]
            joined5 = "\n".join(m.get("content") or "" for m in sent5)
            assert "[DIRECTOR" not in joined5 and "[EDITOR" not in joined5
            assert "重点写雨后青苔与寒意" not in joined5
            assert "保留寒意" not in joined5 and "完全换个视角" not in joined5
            ctx5 = context_of(sent5)["messages"]
            assert [(m["role"], m["content"]) for m in ctx5] == [
                ("user", "山道上有什么？"),
                ("assistant", "Rewritten without draft"),
                ("user", "继续往下走"),
            ]

            # 6. Session branch remaps based_on_message_id cleanly:
            branched = (await http.post(path + "/branch", json={"message_id": a3["id"]})).json()
            branch_msgs = (await http.get(f"/api/sessions/{branched['id']}/messages")).json()["items"]
            branch_replies = [m for m in branch_msgs if m["role"] == "assistant"]
            assert len(branch_replies) == 1
            assert branch_replies[0]["meta"]["guidance"]["kind"] == "revision"
    asyncio.run(scenario())


def test_unfrozen_layer_sync_detects_added_and_modified_layers_while_preserving_frozen_snapshot():
    async def scenario():
        # Start with a pre-feature legacy preset (no turn_direction / reply_revision yet)
        legacy = Pipeline(
            id="legacy",
            name="Legacy Preset",
            reply_instruction_initialized=True,
            reply_instruction_position_version=1,
            layers=[
                Layer(
                    id="main",
                    name="Main",
                    collapse="never",
                    fragments=[
                        Fragment(id="frozen_lore", name="Lore", role="system", content="LORE_V1 {{roll::100000}}", order=0),
                        Fragment(id="ctx", name="Context", fill_field="conversation_context", order=1),
                        Fragment(id="hot_rule", name="Hot Rule", role="system", content="HOT_V1 {{user}}", order=2, frozen=False),
                        Fragment(id="reply_instruction", name="Guide", role="system", fill_field="reply_instruction", content="GUIDE_V1", order=3),
                    ],
                )
            ],
        )
        async with dbsession.connected() as conn:
            await store.set_setting(conn, "identity", json.dumps({"user_name": "Alice", "characters": [{"name": "Bob", "profile": ""}]}))
            p_v1 = await store.insert_preset(conn, name=legacy.name, spec_json=legacy.to_json(), lineage_id="lin_sync", version=1)

        model = SeqModel(["Reply 1", "Reply 2"])
        chat.set_provider_factory(lambda *_: model)

        async with client() as http:
            # Simulate an old frozen session whose snapshot was compiled BEFORE turn_direction / reply_revision existed
            session = await setup(http, preset_id=p_v1["id"])
            sid = session["id"]
            async with dbsession.connected() as conn:
                row = await store.get_session(conn, sid)
                raw_frozen = json.loads(row["preset_frozen_json"])
                # Strip turn_direction & reply_revision to mimic a pre-upgrade frozen snapshot
                raw_frozen["pipeline"]["layers"][0]["fragments"] = [
                    f for f in raw_frozen["pipeline"]["layers"][0]["fragments"]
                    if f.get("fill_field") not in ("turn_direction", "reply_revision")
                ]
                raw_frozen["pipeline"].pop("turn_guidance_initialized", None)
                # Recreate session with pre-upgrade frozen JSON
                old_sess = await store.insert_session(
                    conn,
                    provider_id=session["provider_id"],
                    model="test-model",
                    title="Old Frozen Chat",
                    params={"preset_id": p_v1["id"], "seed": 42},
                    preset_frozen=json.dumps(raw_frozen, ensure_ascii=False),
                )
                old_sid = old_sess["id"]
                original_frozen_col = (await store.get_session(conn, old_sid))["preset_frozen_json"]

            frozen_lore_text = raw_frozen["pipeline"]["layers"][0]["fragments"][0]["content"]
            assert frozen_lore_text.startswith("LORE_V1 ")

            # 1. Opening old session does NOT mutate DB, and sync check detects the 2 newly added unfrozen guidance layers!
            sync_check_1 = (await http.get(f"/api/sessions/{old_sid}/preset/sync")).json()
            assert sync_check_1["has_update"] is True
            assert [c["fill_field"] for c in sync_check_1["changes"] if c["kind"] == "added"] == ["turn_direction", "reply_revision"]
            async with dbsession.connected() as conn:
                assert (await store.get_session(conn, old_sid))["preset_frozen_json"] == original_frozen_col
                assert (await store.get_session(conn, old_sid))["preset_synced_json"] is None

            # Even BEFORE clicking sync, using turn direction on the old session still works via in-memory fallback!
            r1 = await http.post(f"/api/sessions/{old_sid}/chat", json={"text": "Hello", "direction": "Fallback guidance works"})
            assert frames(r1.text)[-1][0] == "done"
            assert any("Fallback guidance works" in (m.get("content") or "") for m in model.calls[0]["messages"])

            # 2. Now save Preset v2 modifying BOTH frozen_lore (frozen=True) AND hot_rule / turn_direction (frozen=False):
            v2_spec = (await http.get(f"/api/presets/{p_v1['id']}")).json()["spec"]
            for frag in v2_spec["layers"][0]["fragments"]:
                if frag["id"] == "frozen_lore":
                    frag["content"] = "COMPLETELY_DIFFERENT_LORE_V2"
                elif frag["id"] == "hot_rule":
                    frag["content"] = "HOT_V2 {{user}}"
                elif frag.get("fill_field") == "turn_direction":
                    frag["content"] = "CUSTOM_DIR_V2: {{guidance}}"
            saved_v2 = (await http.post("/api/presets", json={"preset_id": p_v1["id"], "spec": v2_spec})).json()
            assert saved_v2["version"] == 2

            sync_check_2 = (await http.get(f"/api/sessions/{old_sid}/preset/sync")).json()
            assert sync_check_2["has_update"] is True
            assert sync_check_2["latest_version"] == 2
            kinds = {(c["name"], c["kind"]) for c in sync_check_2["changes"]}
            assert ("Hot Rule", "updated") in kinds
            assert ("本轮回复指导", "added") in kinds
            assert all(c["fragment_id"] != "frozen_lore" for c in sync_check_2["changes"])

            # 3. Apply sync: frozen_lore stays v1 (with original roll!), unfrozen layers update to v2, and re-check is idempotent!
            applied = await http.post(f"/api/sessions/{old_sid}/preset/sync")
            assert applied.status_code == 200, applied.text
            assert applied.json()["preset_sync"]["version"] == 2

            sync_check_after = (await http.get(f"/api/sessions/{old_sid}/preset/sync")).json()
            assert sync_check_after["has_update"] is False
            assert sync_check_after["changes"] == []

            async with dbsession.connected() as conn:
                # Original preset_frozen_json column remains strictly immutable!
                assert (await store.get_session(conn, old_sid))["preset_frozen_json"] == original_frozen_col

            r2 = await http.post(f"/api/sessions/{old_sid}/chat", json={"text": "Next", "direction": "Use v2 template"})
            assert frames(r2.text)[-1][0] == "done"
            sent_after = "\n".join(m.get("content") or "" for m in model.calls[1]["messages"])
            assert frozen_lore_text in sent_after
            assert "COMPLETELY_DIFFERENT_LORE_V2" not in sent_after
            assert "HOT_V2 Alice" in sent_after
            assert "CUSTOM_DIR_V2: Use v2 template" in sent_after
    asyncio.run(scenario())


def test_unfrozen_material_layers_detect_and_sync_library_card_edits_without_wiping_deleted_cards():
    async def scenario():
        pipeline = Pipeline(
            id="mat_sync",
            name="Material Sync Preset",
            turn_guidance_initialized=True,
            reply_instruction_initialized=True,
            reply_instruction_position_version=1,
            layers=[
                Layer(
                    id="settings",
                    name="Settings",
                    collapse="never",
                    fragments=[
                        Fragment(id="u_prof", name="用户身份", fill_field="user_profile", order=0, frozen=False),
                        Fragment(id="c_prof", name="参与角色", fill_field="character_profiles", order=1, frozen=False),
                        Fragment(id="world", name="世界观", fill_field="world_background", order=2, frozen=False),
                        Fragment(id="style", name="文风", fill_field="writing_style", order=3, frozen=True),
                        Fragment(id="ctx", name="对话上下文", fill_field="conversation_context", order=4),
                        Fragment(id="guide", name="提交引导", fill_field="reply_instruction", content="SUBMIT_GUIDE", order=5),
                    ],
                )
            ],
        )
        async with dbsession.connected() as conn:
            preset_row = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="lin_mat", version=1)

        model = SeqModel(["Turn 1", "Turn 2"])
        chat.set_provider_factory(lambda *_: model)

        async with client() as http:
            user_card = (await http.post("/api/materials", json={"kind": "character", "name": "旧旅人", "content": "来自北境"})).json()
            hero_card = (await http.post("/api/materials", json={"kind": "character", "name": "青衣客", "content": "认得 {{user}}，佩长剑"})).json()
            world_card = (await http.post("/api/materials", json={"kind": "world_background", "name": "云境", "content": "WORLD_V1 灵气初生"})).json()
            style_card = (await http.post("/api/materials", json={"kind": "writing_style", "name": "古典白描", "content": "STYLE_V1 克制留白"})).json()

            session = await setup(
                http,
                preset_id=preset_row["id"],
                user_card_id=user_card["id"],
                character_ids=[hero_card["id"]],
                world_card_id=world_card["id"],
                style_card_id=style_card["id"],
            )
            sid = session["id"]

            # Initially in sync (and unfrozen empty-template material slots are NOT misdetected as empty!)
            initial_sync = (await http.get(f"/api/sessions/{sid}/preset/sync")).json()
            assert initial_sync["has_update"] is False
            assert initial_sync["changes"] == []

            # Edit BOTH unfrozen cards (user_card, world_card) AND frozen card (style_card) in the library, WITHOUT editing the preset!
            await http.put(
                f"/api/materials/{user_card['id']}",
                json={"kind": "character", "name": "新旅人", "content": "来自南疆", "tags": [], "expected_revision": 1},
            )
            await http.put(
                f"/api/materials/{world_card['id']}",
                json={"kind": "world_background", "name": "云境", "content": "WORLD_V2 裂隙开启 {{not_a_macro}}", "tags": [], "expected_revision": 1},
            )
            await http.put(
                f"/api/materials/{style_card['id']}",
                json={"kind": "writing_style", "name": "古典白描", "content": "STYLE_V2 浓墨重彩", "tags": [], "expected_revision": 1},
            )

            # Sync check detects user_profile, character_profiles (because {{user}} resolved to 新旅人!), and world_background,
            # while ignoring frozen writing_style!
            check = (await http.get(f"/api/sessions/{sid}/preset/sync")).json()
            assert check["has_update"] is True
            changed_fields = {c["fill_field"] for c in check["changes"]}
            assert changed_fields == {"user_profile", "character_profiles", "world_background"}

            # Apply sync and verify snapshot materials + chat payload:
            sync_res = await http.post(f"/api/sessions/{sid}/preset/sync")
            assert sync_res.status_code == 200, sync_res.text
            assert (await http.get(f"/api/sessions/{sid}/preset/sync")).json()["has_update"] is False

            snap = (await http.get(f"/api/sessions/{sid}/preset")).json()
            assert snap["materials"]["world_background"]["revision"] == 2
            assert snap["materials"]["writing_style"]["revision"] == 1  # Frozen slot keeps v1!

            res1 = await http.post(f"/api/sessions/{sid}/chat", json={"text": "出发"})
            assert frames(res1.text)[-1][0] == "done"
            sent1 = "\n".join(m.get("content") or "" for m in model.calls[0]["messages"])
            assert "【新旅人】\n来自南疆" in sent1
            assert "认得 新旅人，佩长剑" in sent1
            assert "WORLD_V2 裂隙开启 {{not_a_macro}}" in sent1
            assert "STYLE_V1 克制留白" in sent1
            assert "STYLE_V2" not in sent1

            # Deleting an unfrozen card from the library must NOT wipe out the session's existing material content!
            assert (await http.delete(f"/api/materials/{world_card['id']}")).status_code == 204
            after_delete_check = (await http.get(f"/api/sessions/{sid}/preset/sync")).json()
            assert after_delete_check["has_update"] is False
    asyncio.run(scenario())


def test_guidance_material_kind_supports_crud_import_and_rejects_session_card_slot_misuse():
    async def scenario():
        async with dbsession.connected() as conn:
            provider = await store.insert_provider(conn, name="openai", kind="openai", base_url=None, api_key_enc=None)
        async with client() as http:
            created = await http.post(
                "/api/materials",
                json={"kind": "guidance", "name": "放慢节奏", "content": "多写环境氛围，不要急着推进剧情", "tags": ["本轮指导", "节奏"]},
            )
            assert created.status_code == 201, created.text
            snippet = created.json()
            assert snippet["kind"] == "guidance"
            assert snippet["tags"] == ["本轮指导", "节奏"]

            imported = await http.post(
                "/api/materials/import?filename=concise.md&kind=guidance",
                content="删除空洞抒情，每段控制在三句以内。".encode("utf-8"),
            )
            assert imported.status_code == 201, imported.text
            assert imported.json()["name"] == "concise"

            listed = (await http.get("/api/materials?kind=guidance")).json()["items"]
            assert {item["name"] for item in listed} == {"放慢节奏", "concise"}
            assert (await http.get("/api/materials?kind=character")).json()["items"] == []

            updated = await http.put(
                f"/api/materials/{snippet['id']}",
                json={"kind": "guidance", "name": "放慢叙事节奏", "content": "放慢叙事节奏，重点写五感细节", "tags": ["通用"], "expected_revision": 1},
            )
            assert updated.status_code == 200
            assert updated.json()["revision"] == 2

            # Guidance snippets cannot be misused as character/world/style session cards:
            for slot_arg in (
                {"user_card_id": snippet["id"]},
                {"character_ids": [snippet["id"]]},
                {"world_card_id": snippet["id"]},
                {"style_card_id": snippet["id"]},
            ):
                bad = await http.post("/api/sessions", json={"provider_id": provider["id"], "model": "test", **slot_arg})
                assert bad.status_code == 422

            assert (await http.delete(f"/api/materials/{snippet['id']}")).status_code == 204
            assert len((await http.get("/api/materials?kind=guidance")).json()["items"]) == 1

            # Create two more items and verify custom sort_order persists across content edits:
            extra_a = (await http.post("/api/materials", json={"kind": "guidance", "name": "增加对话", "content": "多用人物对白推进"})).json()
            extra_b = (await http.post("/api/materials", json={"kind": "guidance", "name": "环境渲染", "content": "先写光影与声音"})).json()
            initial_ids = [item["id"] for item in (await http.get("/api/materials?kind=guidance")).json()["items"]]
            assert initial_ids == [imported.json()["id"], extra_a["id"], extra_b["id"]]

            reordered_target = [extra_b["id"], imported.json()["id"], extra_a["id"]]
            reorder_res = await http.put("/api/materials/reorder", json={"kind": "guidance", "ids": reordered_target})
            assert reorder_res.status_code == 200, reorder_res.text
            assert [item["id"] for item in reorder_res.json()["items"]] == reordered_target
            assert [item["sort_order"] for item in reorder_res.json()["items"]] == [1, 2, 3]

            # Updating content of the last item must NOT scramble the user-configured display order:
            await http.put(
                f"/api/materials/{extra_a['id']}",
                json={"kind": "guidance", "name": "增加对手戏对话", "content": "多用交锋对白推进", "tags": [], "expected_revision": 1},
            )
            after_edit = (await http.get("/api/materials?kind=guidance")).json()["items"]
            assert [item["id"] for item in after_edit] == reordered_target

            # Reject duplicate IDs (422) and unknown IDs (404):
            assert (await http.put("/api/materials/reorder", json={"kind": "guidance", "ids": [extra_a["id"], extra_a["id"]]})).status_code == 422
            assert (await http.put("/api/materials/reorder", json={"kind": "guidance", "ids": ["missing_id"]})).status_code == 404
    asyncio.run(scenario())


def test_pose_and_choices_stripped_for_model_context_summary_and_revision_draft_only():
    # 1. Direct parser checks for Markdown code blocks, inline code, escapes, and unclosed tags:
    assert tool_chat.strip_assistant_ui_tags("Plain text without tags") == "Plain text without tags"
    assert (
        tool_chat.strip_assistant_ui_tags(
            "<pose>\n开场姿态\n</pose>\n\n第一段。\n\n<POSE>中间姿态</POSE>\n\n第二段。\n\n<choices>\n1. 【甲】前进\n</choices>"
        )
        == "第一段。\n\n第二段。"
    )
    code_and_escape = (
        "保留行内 `<pose>inline</pose>` 与转义 \\<choices>escaped\\</choices>\n"
        "```xml\n<pose>fenced pose</pose>\n<choices>fenced choices</choices>\n```\n"
        "<pose>real pose to strip</pose>\n"
        "<choices>1. 【真选项】剥离</choices>"
    )
    stripped_code = tool_chat.strip_assistant_ui_tags(code_and_escape)
    assert "`<pose>inline</pose>`" in stripped_code
    assert "\\<choices>escaped\\</choices>" in stripped_code
    assert "<pose>fenced pose</pose>" in stripped_code
    assert "<choices>fenced choices</choices>" in stripped_code
    assert "real pose to strip" not in stripped_code
    assert "真选项" not in stripped_code
    assert tool_chat.strip_assistant_ui_tags("<pose>only pose</pose>\n<choices>1. 【仅选项】测试</choices>") == ""
    assert tool_chat.strip_assistant_ui_tags("正文保留\n<pose>unclosed trailing pose") == "正文保留"

    # 2. End-to-end check across conversation_context, reply_revision (<original_draft>), summarize, and stored/exported data:
    async def scenario():
        pipeline = Pipeline(
            id="strip_preset",
            name="剥离测试预设",
            layers=[
                Layer(
                    id="l1",
                    name="主层",
                    fragments=[
                        Fragment(id="sys", name="设定", content="SYS", order=0),
                        Fragment(id="ctx", name="对话上下文", fill_field="conversation_context", order=1),
                        Fragment(
                            id="rev",
                            name="按建议改稿",
                            fill_field="reply_revision",
                            role="user",
                            content=tool_chat.REVISION_GUIDE,
                            order=2,
                            frozen=False,
                        ),
                        Fragment(
                            id="dir",
                            name="本轮指导",
                            fill_field="turn_direction",
                            role="user",
                            content=tool_chat.DIRECTION_GUIDE,
                            order=3,
                            frozen=False,
                        ),
                        Fragment(id="guide", name="提交引导", fill_field="reply_instruction", content="SUBMIT_GUIDE", order=4),
                    ],
                )
            ],
        )
        async with dbsession.connected() as conn:
            preset_row = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="lin_strip", version=1)

        rich_reply_1 = (
            "<pose>HIDDEN_POSE_1</pose>\n\n"
            "第一轮正式正文，代码示例：\n"
            "```xml\n<pose>KEEP_CODE_POSE</pose>\n```\n\n"
            "<choices>\n1. 【选项A】HIDDEN_CHOICE_1\n</choices>"
        )
        revised_reply_1 = (
            "第一轮改稿后正文。\n"
            "<pose>HIDDEN_POSE_REVISED</pose>\n"
            "<choices>\n1. 【选项B】HIDDEN_CHOICE_REVISED\n</choices>"
        )
        reply_2 = "第二轮正文。\n<pose>HIDDEN_POSE_2</pose>"

        class DualModeModel(SeqModel):
            async def stream(self, **request):
                tool_names = [t["function"]["name"] for t in (request.get("tools") or [])]
                if "submit_summary" in tool_names:
                    self.calls.append(request)
                    yield tool("submit_summary", {"summary": "压缩后的历史摘要"})
                    return
                async for event in super().stream(**request):
                    yield event

        model = DualModeModel([rich_reply_1, revised_reply_1, reply_2])
        chat.set_provider_factory(lambda *_: model)

        async with client() as http:
            session = await setup(http, preset_id=preset_row["id"])
            sid = session["id"]

            # User message intentionally includes literal <pose> tag — user messages must NOT be stripped!
            user_text_1 = "用户输入保留 <pose>USER_LITERAL_POSE</pose>"
            r1 = await http.post(f"/api/sessions/{sid}/chat", json={"text": user_text_1})
            assert frames(r1.text)[-1][0] == "done"

            # Stored messages and exports MUST keep <pose> and <choices> intact for UI rendering:
            stored_items = (await http.get(f"/api/sessions/{sid}/messages")).json()["items"]
            assistant_1 = next(m for m in stored_items if m["role"] == "assistant")
            assert "HIDDEN_POSE_1" in assistant_1["content"]
            assert "HIDDEN_CHOICE_1" in assistant_1["content"]
            exported_md = (await http.get(f"/api/sessions/{sid}/export?format=markdown")).text
            assert "HIDDEN_POSE_1" in exported_md and "HIDDEN_CHOICE_1" in exported_md

            # Context endpoint MUST strip assistant <pose>/<choices>, keep code block <pose>, and keep user <pose>:
            ctx_json = (await http.get(f"/api/sessions/{sid}/context/messages")).json()
            assert ctx_json["messages"][0]["content"] == user_text_1
            assert "HIDDEN_POSE_1" not in ctx_json["messages"][1]["content"]
            assert "HIDDEN_CHOICE_1" not in ctx_json["messages"][1]["content"]
            assert "<pose>KEEP_CODE_POSE</pose>" in ctx_json["messages"][1]["content"]
            assert "第一轮正式正文" in ctx_json["messages"][1]["content"]

            # Guided revision (<original_draft>) MUST also strip <pose> and <choices> from the draft sent to model:
            r_rev = await http.post(
                f"/api/sessions/{sid}/regenerate",
                json={"message_id": assistant_1["id"], "instruction": "精简叙事", "include_draft": True},
            )
            assert frames(r_rev.text)[-1][0] == "done"
            rev_sent = "\n".join(m.get("content") or "" for m in model.calls[1]["messages"])
            assert "<original_draft>" in rev_sent
            assert "第一轮正式正文" in rev_sent
            assert "<pose>KEEP_CODE_POSE</pose>" in rev_sent
            assert "HIDDEN_POSE_1" not in rev_sent
            assert "HIDDEN_CHOICE_1" not in rev_sent

            # Next turn conversation_context strips revised_reply_1's <pose> and <choices>:
            r2 = await http.post(f"/api/sessions/{sid}/chat", json={"text": "继续第二轮"})
            assert frames(r2.text)[-1][0] == "done"
            turn2_ctx = model.contexts[2]
            assert turn2_ctx[0]["content"] == user_text_1
            assert turn2_ctx[1]["content"] == "第一轮改稿后正文。"
            assert "HIDDEN_POSE_REVISED" not in json.dumps(turn2_ctx, ensure_ascii=False)
            assert "HIDDEN_CHOICE_REVISED" not in json.dumps(turn2_ctx, ensure_ascii=False)

            # Summary generation transcript also strips assistant <pose>/<choices> while keeping user literal tags:
            sum_run = (await http.post(f"/api/sessions/{sid}/context/summarize", json={"keep_turns": 1})).json()
            sum_events = await http.get(f"/api/sessions/{sid}/runs/{sum_run['id']}/events")
            assert frames(sum_events.text)[-1][0] == "done"
            summary_tool_msg = next(m for m in model.calls[3]["messages"] if m.get("role") == "tool")
            summary_prompt = summary_tool_msg["content"]
            assert "USER_LITERAL_POSE" in summary_prompt
            assert "第一轮改稿后正文。" in summary_prompt
            assert "HIDDEN_POSE_REVISED" not in summary_prompt
            assert "HIDDEN_CHOICE_REVISED" not in summary_prompt
    asyncio.run(scenario())
