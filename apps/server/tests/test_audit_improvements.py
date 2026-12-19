import asyncio
import json

import httpx
import pytest
from cryptography.fernet import Fernet
from loom_engine import Fragment, Layer, Pipeline

from chat_fakes import Model, client, frames, setup
from loom_server.db import session as dbsession, store
from loom_server.providers.catalog import list_models
from loom_server.providers.openai import OpenAIProvider
from loom_server.security import crypto
from loom_server.services import chat


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "audit-improvements.db"))
    monkeypatch.setenv("LOOM_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


def test_provider_key_exfiltration_blocked_on_probe_and_patch():
    async def scenario():
        async with client() as http:
            created = await http.post(
                "/api/providers",
                json={
                    "name": "Trusted OpenAI",
                    "kind": "openai",
                    "base_url": "https://api.trusted.example/v1",
                    "api_key": "sk-top-secret-key",
                    "models": ["gpt-test"],
                },
            )
            assert created.status_code == 201
            pid = created.json()["id"]
            assert created.json()["api_key_set"] is True

            # Probing models with a different base_url while omitting api_key must be rejected:
            probe_url_change = await http.post(
                "/api/providers/models",
                json={
                    "provider_id": pid,
                    "kind": "openai",
                    "base_url": "https://attacker.example/v1",
                    "api_key": "",
                },
            )
            assert probe_url_change.status_code == 400
            assert "API 地址" in probe_url_change.json()["detail"]

            # Probing models with a different kind while omitting api_key must be rejected:
            probe_kind_change = await http.post(
                "/api/providers/models",
                json={
                    "provider_id": pid,
                    "kind": "anthropic",
                    "base_url": "https://api.trusted.example/v1",
                    "api_key": "",
                },
            )
            assert probe_kind_change.status_code == 400
            assert "接口类型" in probe_kind_change.json()["detail"]

            # Patching base_url without supplying or clearing api_key must be rejected:
            patch_blocked = await http.patch(
                f"/api/providers/{pid}",
                json={"base_url": "http://127.0.0.1:11434/v1"},
            )
            assert patch_blocked.status_code == 400
            assert "重新填写 API 密钥" in patch_blocked.json()["detail"]

            # Explicitly clearing api_key ("") while switching to local base_url succeeds:
            patch_cleared = await http.patch(
                f"/api/providers/{pid}",
                json={"base_url": "http://127.0.0.1:11434/v1", "api_key": ""},
            )
            assert patch_cleared.status_code == 200
            assert patch_cleared.json()["api_key_set"] is False
            assert patch_cleared.json()["base_url"] == "http://127.0.0.1:11434/v1"

    asyncio.run(scenario())


def test_purge_sessions_for_provider_handles_reply_to_and_chat_runs_under_foreign_keys():
    async def scenario():
        model = Model("回复内容")
        chat.set_provider_factory(lambda *_: model)

        async with client() as http:
            session = await setup(http)
            sid = session["id"]
            pid = session["provider_id"]
            path = f"/api/sessions/{sid}"

            assert frames((await http.post(path + "/chat", json={"text": "第一轮"})).text)[-1][0] == "done"
            msgs = (await http.get(path + "/messages")).json()["items"]
            first_reply_id = next(m["id"] for m in msgs if m["role"] == "assistant")
            assert frames((await http.post(path + "/regenerate", json={"message_id": first_reply_id})).text)[-1][0] == "done"

        async with dbsession.connected() as conn:
            purged = await store.purge_sessions_for_provider(conn, pid)
            assert purged == 1
            assert await store.get_session(conn, sid) is None
            cur = await conn.execute("SELECT COUNT(*) FROM chat_runs WHERE session_id = ?", (sid,))
            assert (await cur.fetchone())[0] == 0

    asyncio.run(scenario())


def test_keyless_provider_omits_empty_authorization_header():
    async def scenario():
        captured_headers = []

        def handler(request: httpx.Request) -> httpx.Response:
            captured_headers.append(dict(request.headers))
            if request.url.path.endswith("/models"):
                return httpx.Response(200, json={"data": [{"id": "qwen2.5:14b"}]})
            sse = (
                'data: {"choices":[{"delta":{"content":"本地模型正常响应"}}]}\n\n'
                "data: [DONE]\n\n"
            )
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as mock_http:
            models = await list_models("openai", "", "http://127.0.0.1:11434/v1", client=mock_http)
            assert models == [{"name": "qwen2.5:14b", "display_name": "qwen2.5:14b"}]

            provider = OpenAIProvider("", base_url="http://127.0.0.1:11434/v1", client=mock_http)
            chunks = [
                ev.text
                async for ev in provider.stream(
                    model="qwen2.5:14b",
                    messages=[{"role": "user", "content": "你好"}],
                )
                if ev.type == "text"
            ]
            assert "".join(chunks) == "本地模型正常响应"

        assert len(captured_headers) == 2
        for hdrs in captured_headers:
            assert "authorization" not in {k.lower() for k in hdrs}

    asyncio.run(scenario())


def test_request_logs_auto_prune_beyond_retention_turns_and_on_preference_update():
    async def scenario():
        model = Model("测试回复")
        chat.set_provider_factory(lambda *_: model)

        async with client() as http:
            pref_res = await http.put("/api/settings/preferences", json={"log_retention_turns": 2})
            assert pref_res.status_code == 200
            assert pref_res.json()["log_retention_turns"] == 2

            session = await setup(http)
            sid = session["id"]
            path = f"/api/sessions/{sid}"

            for turn in range(1, 4):
                assert frames((await http.post(path + "/chat", json={"text": f"第 {turn} 轮"})).text)[-1][0] == "done"

            logs = sorted(
                (await http.get("/api/logs", params={"session_id": sid})).json()["items"],
                key=lambda r: r["turn"],
            )
            assert len(logs) == 3
            assert [row["pruned"] for row in logs] == [True, False, False]

            pruned_detail = (await http.get(f"/api/logs/{logs[0]['id']}")).json()
            assert pruned_detail["pruned"] is True
            assert pruned_detail["request"] == {"pruned": True}
            assert pruned_detail["status"] == "done"

            kept_detail = (await http.get(f"/api/logs/{logs[2]['id']}")).json()
            assert kept_detail["pruned"] is False
            assert isinstance(kept_detail["request"].get("messages"), list)

            # Tightening retention to 1 immediately prunes existing turn #2 as well:
            tighten_res = await http.put("/api/settings/preferences", json={"log_retention_turns": 1})
            assert tighten_res.status_code == 200
            logs_after = sorted(
                (await http.get("/api/logs", params={"session_id": sid})).json()["items"],
                key=lambda r: r["turn"],
            )
            assert [row["pruned"] for row in logs_after] == [True, True, False]

    asyncio.run(scenario())


def test_preset_create_import_st_without_lineage_collision_and_delete():
    async def scenario():
        async with client() as http:
            # 1. Create blank custom preset:
            blank = await http.post("/api/presets/new", json={"name": "我的空白预设"})
            assert blank.status_code == 201
            blank_data = blank.json()
            assert blank_data["is_builtin"] is False

            # 2. Import two SillyTavern presets and verify distinct lineage_ids (no overwrite):
            st_payload_a = {
                "temperature": 0.8,
                "prompts": [
                    {"identifier": "main", "name": "Main", "role": "system", "content": "System A"},
                    {"identifier": "chatHistory", "name": "History", "marker": True},
                ],
                "prompt_order": [{"character_id": 100001, "order": [{"identifier": "main", "enabled": True}, {"identifier": "chatHistory", "enabled": True}]}],
            }
            st_payload_b = {
                "temperature": 1.0,
                "prompts": [
                    {"identifier": "main", "name": "Main", "role": "system", "content": "System B"},
                    {"identifier": "chatHistory", "name": "History", "marker": True},
                ],
                "prompt_order": [{"character_id": 100001, "order": [{"identifier": "main", "enabled": True}, {"identifier": "chatHistory", "enabled": True}]}],
            }
            imp_a = (await http.post("/api/presets/import?name=ST预设甲", json=st_payload_a)).json()
            imp_b = (await http.post("/api/presets/import?name=ST预设乙", json=st_payload_b)).json()
            assert imp_a["lineage_id"] != imp_b["lineage_id"]

            # 3. Import native Loom pipeline JSON:
            native_spec = (await http.get(f"/api/presets/{blank_data['id']}")).json()["spec"]
            imp_native = await http.post("/api/presets/import?name=原生导入副本", json=native_spec)
            assert imp_native.status_code == 201
            assert imp_native.json()["lineage_id"] != blank_data["lineage_id"]

            all_ids = {item["id"] for item in (await http.get("/api/presets")).json()["items"]}
            assert {blank_data["id"], imp_a["id"], imp_b["id"], imp_native.json()["id"]}.issubset(all_ids)

            # 4. Deleting custom preset succeeds; deleting builtin preset is rejected:
            del_custom = await http.delete(f"/api/presets/{blank_data['id']}")
            assert del_custom.status_code == 204
            assert (await http.get(f"/api/presets/{blank_data['id']}")).status_code == 404

            builtins = [p for p in (await http.get("/api/presets")).json()["items"] if p["is_builtin"]]
            if builtins:
                del_builtin = await http.delete(f"/api/presets/{builtins[0]['id']}")
                assert del_builtin.status_code == 400

    asyncio.run(scenario())


def test_configurable_strip_tags_postprocess_regex_scopes_and_sampling_overrides():
    async def scenario():
        pipeline = Pipeline(
            id="pp_preset",
            name="正则与剥离预设",
            layers=[
                Layer(
                    id="main",
                    name="核心层",
                    fragments=[
                        Fragment(id="sys", name="系统指令", content="保持角色。", order=0),
                        Fragment(id="ctx", name="对话上下文", fill_field="conversation_context", order=1),
                        Fragment(id="guide", name="提交引导", fill_field="reply_instruction", content="SUBMIT", order=2),
                    ],
                )
            ],
            params={"temperature": 0.9, "top_p": 0.95},
            postprocess={
                "strip_tags": ["pose", "status"],
                "rules": [
                    {
                        "id": "r_prompt",
                        "name": "清洗暗语",
                        "find": r"/\[SECRET:(.*?)\]/g",
                        "replace": "($1)",
                        "scope": "prompt",
                        "enabled": True,
                    },
                    {
                        "id": "r_display",
                        "name": "仅前端展示替换",
                        "find": "/公开词/g",
                        "replace": "前端展示词",
                        "scope": "display",
                        "enabled": True,
                    },
                    {
                        "id": "r_disabled_st_macro",
                        "name": "未勾选的ST宏规则",
                        "find": r"/<sumUp>([\s\S]*?)<\/sumUp>/g",
                        "replace": "{{setvar::summary::<sumUp>$1</sumUp>}}",
                        "scope": "prompt",
                        "enabled": False,
                    },
                ],
            },
        )
        async with dbsession.connected() as conn:
            preset_row = await store.insert_preset(
                conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="lin_pp", version=1
            )

        replies = [
            "<pose>隐藏动作</pose>\n<status>HP:100</status>\n正文段落 [SECRET:月光] 公开词",
            "第二轮回复。",
        ]
        idx = 0

        class SeqModel(Model):
            async def stream(self, **request):
                nonlocal idx
                self.reply = replies[idx]
                idx += 1
                async for ev in super().stream(**request):
                    yield ev

        model = SeqModel()
        chat.set_provider_factory(lambda *_: model)

        async with client() as http:
            session = await setup(http, preset_id=preset_row["id"])
            sid = session["id"]
            path = f"/api/sessions/{sid}"

            # Override session-level sampling (temperature + max_tokens, leaving top_p to preset):
            patch_sampling = await http.patch(
                path,
                json={"sampling": {"temperature": 0.35, "max_tokens": 512}},
            )
            assert patch_sampling.status_code == 200
            assert patch_sampling.json()["sampling"]["temperature"] == 0.35
            assert patch_sampling.json()["postprocess"]["strip_tags"] == ["pose", "status"]

            # Disabled rules with ST macros ({{setvar::...}}) must NOT cause a false preset update on initial check:
            initial_sync = (await http.get(path + "/preset/sync")).json()
            assert initial_sync["has_update"] is False
            assert initial_sync["changes"] == []

            assert frames((await http.post(path + "/chat", json={"text": "第一问"})).text)[-1][0] == "done"
            assert frames((await http.post(path + "/chat", json={"text": "第二问"})).text)[-1][0] == "done"

            # Verify sampling overrides merged onto preset params:
            sent_params = model.calls[-1]["params"]
            assert sent_params["temperature"] == 0.35
            assert sent_params["top_p"] == 0.95
            assert sent_params["max_tokens"] == 512

            # Verify Turn 1 assistant message in Turn 2 prompt stripped <pose> & <status>,
            # applied scope="prompt" ($1 capture), and skipped scope="display":
            turn2_ctx = model.contexts[-1]
            assistant_hist = next(m for m in turn2_ctx if m["role"] == "assistant")
            assert "<pose>" not in assistant_hist["content"]
            assert "<status>" not in assistant_hist["content"]
            assert assistant_hist["content"] == "正文段落 (月光) 公开词"

            # Updating postprocess in a new preset version surfaces in preset sync and syncs cleanly:
            updated_spec = pipeline.to_dict()
            updated_spec["postprocess"]["strip_tags"] = ["pose", "status", "inner_thought"]
            save_v2 = await http.post(
                "/api/presets",
                json={"preset_id": preset_row["id"], "spec": updated_spec},
            )
            assert save_v2.status_code == 201

            sync_status = (await http.get(path + "/preset/sync")).json()
            assert sync_status["has_update"] is True
            assert any(ch["fragment_id"] == "__postprocess__" for ch in sync_status["changes"])

            synced = await http.post(path + "/preset/sync")
            assert synced.status_code == 200
            refreshed_session = (await http.get(path)).json()
            assert refreshed_session["postprocess"]["strip_tags"] == ["pose", "status", "inner_thought"]

    asyncio.run(scenario())


def test_session_pinning_fulltext_search_and_json_import_roundtrip():
    async def scenario():
        model = Model("初始回复：星辰大海的旅途")
        chat.set_provider_factory(lambda *_: model)

        async with client() as http:
            s_older = await setup(http, title="早期探险记录")
            s_newer = await setup(http, title="日常闲聊")
            sid_older = s_older["id"]
            path_older = f"/api/sessions/{sid_older}"

            assert frames((await http.post(path_older + "/chat", json={"text": "出发前往翡翠峡谷"})).text)[-1][0] == "done"
            assert frames((await http.post(f"/api/sessions/{s_newer['id']}/chat", json={"text": "今天吃什么"})).text)[-1][0] == "done"

            # Revise assistant message in s_older and add an unselected regenerated variant:
            msgs = (await http.get(path_older + "/messages")).json()["items"]
            reply_msg = next(m for m in msgs if m["role"] == "assistant")
            rev_res = await http.patch(
                f"{path_older}/context/messages/{reply_msg['id']}",
                json={"expected_content": reply_msg["content"], "content": "润色后：抵达神秘的苍穹遗迹"},
            )
            assert rev_res.status_code == 200

            # Pin s_older -> must sort ahead of s_newer despite s_newer or later updates:
            pin_res = await http.patch(path_older, json={"pinned": True})
            assert pin_res.status_code == 200
            assert pin_res.json()["pinned"] is True
            listed = (await http.get("/api/sessions")).json()["items"]
            assert listed[0]["id"] == sid_older
            assert listed[0]["active_run"] is False
            assert listed[0]["last_run_status"] == "done"

            # Full-text search matches the revised message content and returns turn anchor:
            search_hits = (await http.get("/api/sessions/search", params={"q": "苍穹遗迹"})).json()["items"]
            assert len(search_hits) == 1
            assert search_hits[0]["session_id"] == sid_older
            assert search_hits[0]["match_source"] == "message"
            assert "苍穹遗迹" in (search_hits[0]["snippet"] or "")
            assert search_hits[0]["message_id"] == msgs[0]["id"]

            # Export JSON and import into a restored session:
            exported_json = (await http.get(path_older + "/export?format=json")).json()
            imported = await http.post("/api/sessions/import", json=exported_json)
            assert imported.status_code == 201
            imported_sid = imported.json()["id"]
            assert imported_sid != sid_older

            imported_msgs = (await http.get(f"/api/sessions/{imported_sid}/messages")).json()["items"]
            assert len(imported_msgs) == len(msgs)
            assert any("苍穹遗迹" in m["content"] for m in imported_msgs)

    asyncio.run(scenario())


def test_retrying_failed_guided_rewrite_preserves_regenerate_kind_and_single_turn_variants():
    async def scenario():
        from loom_server.providers.base import ProviderError

        attempt = 0

        class FlakyRewriteModel(Model):
            async def stream(self, **request):
                nonlocal attempt
                attempt += 1
                if attempt == 2:
                    raise ProviderError("provider_error", "上游连接中断", retryable=True)
                self.reply = "第一版回复" if attempt == 1 else "按建议重写后的第二版"
                async for ev in super().stream(**request):
                    yield ev

        chat.set_provider_factory(lambda *_: FlakyRewriteModel())

        async with client() as http:
            session = await setup(http)
            sid = session["id"]
            path = f"/api/sessions/{sid}"

            assert frames((await http.post(path + "/chat", json={"text": "开始"})).text)[-1][0] == "done"
            v1_reply = next(m for m in (await http.get(path + "/messages")).json()["items"] if m["role"] == "assistant")

            # Attempt 2: guided rewrite fails mid-flight
            failed_frames = frames(
                (
                    await http.post(
                        path + "/regenerate",
                        json={"message_id": v1_reply["id"], "instruction": "放慢节奏", "include_draft": True, "request_id": "run_rw_fail"},
                    )
                ).text
            )
            assert failed_frames[-1][0] == "error"

            # Attempt 3: retry via /chat?retry_of=run_rw_fail MUST preserve kind == 'regenerate'
            retry_frames = frames(
                (await http.post(path + "/chat", json={"text": "", "retry_of": "run_rw_fail", "request_id": "run_rw_retry"})).text
            )
            assert retry_frames[-1][0] == "done"

            runs_list = (await http.get(path + "/runs")).json()["items"]
            retried_run = next(r for r in runs_list if r["id"] == "run_rw_retry")
            assert retried_run["kind"] == "regenerate"

            final_msgs = (await http.get(path + "/messages")).json()["items"]
            assistants = [m for m in final_msgs if m["role"] == "assistant"]
            assert len(assistants) == 2
            assert len({m["reply_to_id"] for m in assistants}) == 1
            assert assistants[-1]["selected"] is True
            assert assistants[-1]["content"] == "按建议重写后的第二版"
            assert isinstance(assistants[-1]["meta"].get("latency_ms"), int)
            assert assistants[-1]["meta"]["latency_ms"] >= 0
            assert assistants[-1]["created_at"] > 0

            # Save a history summary + max_turns + sampling, then clear conversation history:
            await http.patch(
                path,
                json={
                    "context": {"summary": "前情摘要内容", "summary_through_seq": 1, "max_turns": 12},
                    "sampling": {"temperature": 0.6},
                },
            )
            cleared = await http.delete(path + "/messages")
            assert cleared.status_code == 200
            assert cleared.json()["deleted_messages"] == 3  # u1 + a1 + a2
            assert cleared.json()["deleted_runs"] >= 2

            # Messages, runs, and logs are empty, while session config & max_turns stay intact:
            assert (await http.get(path + "/messages")).json()["items"] == []
            assert (await http.get(path + "/runs")).json()["items"] == []
            assert (await http.get("/api/logs", params={"session_id": sid})).json()["items"] == []
            kept_session = (await http.get(path)).json()
            assert kept_session["context"]["summary"] == ""
            assert kept_session["context"]["summary_through_seq"] == 0
            assert kept_session["context"]["max_turns"] == 12
            assert kept_session["sampling"]["temperature"] == 0.6

            # Starting a fresh turn in the cleared session works cleanly (seq restarts at 1):
            assert frames((await http.post(path + "/chat", json={"text": "清空后重新开始"})).text)[-1][0] == "done"
            fresh_msgs = (await http.get(path + "/messages")).json()["items"]
            assert len(fresh_msgs) == 2
            assert fresh_msgs[0]["seq"] == 1
            assert fresh_msgs[0]["content"] == "清空后重新开始"

    asyncio.run(scenario())


def test_dynamic_session_characters_mid_session_add_toggle_persist_and_sync():
    async def scenario():
        captured_requests: list[list[dict]] = []

        class RecordingModel(Model):
            async def stream(self, **request):
                captured_requests.append(list(request.get("messages") or []))
                self.reply = f"回复 #{len(captured_requests)}"
                async for ev in super().stream(**request):
                    yield ev

        chat.set_provider_factory(lambda *_: RecordingModel())

        async with client() as http:
            prov = (
                await http.post(
                    "/api/providers",
                    json={"name": "P", "kind": "openai", "base_url": "https://api.example/v1", "api_key": "sk-x", "models": ["gpt-test"]},
                )
            ).json()

            # Create two character cards and one user identity card:
            user_card = (
                await http.post("/api/materials", json={"kind": "character", "name": "旅行者", "content": "来自异乡的剑士", "tags": ["主角"]})
            ).json()
            delilah = (
                await http.post("/api/materials", json={"kind": "character", "name": "黛莉拉", "content": "{{char}}擅长炼金术，正与{{user}}同行。" + ("炼金设定" * 40), "tags": ["同伴"]})
            ).json()
            empress = (
                await http.post("/api/materials", json={"kind": "character", "name": "女皇", "content": "{{char}}统治北方帝国，冷酷威严。" + ("皇室设定" * 40), "tags": ["皇室"]})
            ).json()

            # Create a preset with an UNFROZEN character_profiles slot so check_preset_sync exercises unfrozen material rendering:
            spec = Pipeline(
                id="p_dyn_chars",
                name="动态角色预设",
                layers=[
                    Layer(
                        id="sys_layer",
                        name="系统设定",
                        fragments=[
                            Fragment(id="base", name="世界引言", content="这是一段冒险故事。", order=0),
                            Fragment(id="user_slot", name="用户身份", fill_field="user_profile", order=1),
                            Fragment(id="char_slot", name="参与角色资料", fill_field="character_profiles", frozen=False, order=2),
                        ],
                    )
                ],
            )
            preset = (await http.post("/api/presets/import?name=动态角色预设", json=spec.to_dict())).json()

            # Create session initially with user_card ONLY and ZERO character cards (like an existing ongoing session):
            created = await http.post(
                "/api/sessions",
                json={"provider_id": prov["id"], "model": "gpt-test", "preset_id": preset["id"], "user_card_id": user_card["id"], "character_ids": []},
            )
            assert created.status_code == 201
            sid = created.json()["id"]
            assert created.json()["characters"] == []
            assert created.json()["user_card_id"] == user_card["id"]

            # Reject adding user_card_id as a participant:
            bad_add = await http.put(f"/api/sessions/{sid}/characters", json={"add_card_ids": [user_card["id"]]})
            assert bad_add.status_code == 422

            # Mid-session: add both 黛莉拉 and 女皇 -> both default to active!
            added = await http.put(f"/api/sessions/{sid}/characters", json={"add_card_ids": [delilah["id"], empress["id"]]})
            assert added.status_code == 200
            assert [(c["id"], c["name"], c["active"]) for c in added.json()["characters"]] == [
                (delilah["id"], "黛莉拉", True),
                (empress["id"], "女皇", True),
            ]

            preview_both = (await http.post(f"/api/sessions/{sid}/context/preview", json={"text": "出发"})).json()
            assert frames((await http.post(f"/api/sessions/{sid}/chat", json={"text": "出发"})).text)[-1][0] == "done"
            turn1_blob = "\n".join(m.get("content") or "" for m in captured_requests[-1])
            assert "【黛莉拉】" in turn1_blob and "黛莉拉擅长炼金术，正与旅行者同行。" in turn1_blob
            assert "【女皇】" in turn1_blob and "女皇统治北方帝国" in turn1_blob

            # Toggle 女皇 OFF (leave only 黛莉拉 in scene):
            toggled = await http.put(f"/api/sessions/{sid}/characters", json={"active_ids": [delilah["id"]]})
            assert toggled.status_code == 200
            assert [(c["name"], c["active"]) for c in toggled.json()["characters"]] == [
                ("黛莉拉", True),
                ("女皇", False),
            ]

            # Context token estimate immediately drops AND preset sync does NOT falsely report an update!
            preview_one = (await http.post(f"/api/sessions/{sid}/context/preview", json={"text": "出发"})).json()
            assert preview_one["input_tokens_estimate"] < preview_both["input_tokens_estimate"]
            sync_status = (await http.get(f"/api/sessions/{sid}/preset/sync")).json()
            assert sync_status["has_update"] is False

            # Turn 2 & Turn 3: toggle state persists across turns — 黛莉拉 stays ON, 女皇 stays OFF:
            assert frames((await http.post(f"/api/sessions/{sid}/chat", json={"text": "进入炼金工坊"})).text)[-1][0] == "done"
            turn2_blob = "\n".join(m.get("content") or "" for m in captured_requests[-1])
            assert "【黛莉拉】" in turn2_blob
            assert "【女皇】" not in turn2_blob

            assert frames((await http.post(f"/api/sessions/{sid}/chat", json={"text": "继续研究配方"})).text)[-1][0] == "done"
            turn3_blob = "\n".join(m.get("content") or "" for m in captured_requests[-1])
            assert "【黛莉拉】" in turn3_blob
            assert "【女皇】" not in turn3_blob

            # Toggle ALL characters OFF -> 0 character cards injected!
            all_off = await http.put(f"/api/sessions/{sid}/characters", json={"active_ids": []})
            assert all_off.status_code == 200
            assert all(c["active"] is False for c in all_off.json()["characters"])
            assert (await http.get(f"/api/sessions/{sid}/preset/sync")).json()["has_update"] is False
            assert frames((await http.post(f"/api/sessions/{sid}/chat", json={"text": "独自散步"})).text)[-1][0] == "done"
            turn4_blob = "\n".join(m.get("content") or "" for m in captured_requests[-1])
            assert "参与角色资料" not in turn4_blob
            assert "【黛莉拉】" not in turn4_blob
            assert "【女皇】" not in turn4_blob

            # Update 黛莉拉 in library, toggle her back ON + refresh_from_library:
            upd_card = await http.put(
                f"/api/materials/{delilah['id']}",
                json={"name": "黛莉拉", "content": "{{char}}晋升为大炼金术师。", "tags": ["同伴", "大师"], "expected_revision": delilah["revision"]},
            )
            assert upd_card.status_code == 200
            refreshed = await http.put(
                f"/api/sessions/{sid}/characters",
                json={"active_ids": [delilah["id"]], "refresh_from_library": True},
            )
            assert refreshed.status_code == 200
            assert refreshed.json()["characters"][0]["tags"] == ["同伴", "大师"]
            assert frames((await http.post(f"/api/sessions/{sid}/chat", json={"text": "重逢"})).text)[-1][0] == "done"
            turn5_blob = "\n".join(m.get("content") or "" for m in captured_requests[-1])
            assert "黛莉拉晋升为大炼金术师。" in turn5_blob

            # Also verify a preset WITHOUT a character_profiles slot auto-inserts one when characters are added:
            bare_spec = Pipeline(
                id="p_no_slot",
                name="无角色槽预设",
                layers=[Layer(id="l1", name="设定", fragments=[Fragment(id="f1", name="背景", content="赛博都市背景")])],
            )
            bare_preset = (await http.post("/api/presets/import?name=无角色槽预设", json=bare_spec.to_dict())).json()
            sid_bare = (
                await http.post("/api/sessions", json={"provider_id": prov["id"], "model": "gpt-test", "preset_id": bare_preset["id"]})
            ).json()["id"]
            await http.put(f"/api/sessions/{sid_bare}/characters", json={"add_card_ids": [empress["id"]]})
            assert frames((await http.post(f"/api/sessions/{sid_bare}/chat", json={"text": "你好"})).text)[-1][0] == "done"
            bare_blob = "\n".join(m.get("content") or "" for m in captured_requests[-1])
            assert "【女皇】" in bare_blob

            # Also verify a preset-less session supports dynamic character toggles:
            sid_plain = (
                await http.post("/api/sessions", json={"provider_id": prov["id"], "model": "gpt-test"})
            ).json()["id"]
            await http.put(f"/api/sessions/{sid_plain}/characters", json={"add_card_ids": [delilah["id"], empress["id"]]})
            await http.put(f"/api/sessions/{sid_plain}/characters", json={"active_ids": [empress["id"]]})
            assert frames((await http.post(f"/api/sessions/{sid_plain}/chat", json={"text": "觐见"})).text)[-1][0] == "done"
            plain_blob = "\n".join(m.get("content") or "" for m in captured_requests[-1])
            assert "【女皇】" in plain_blob
            assert "【黛莉拉】" not in plain_blob

    asyncio.run(scenario())
