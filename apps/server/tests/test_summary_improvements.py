import asyncio
import json

import pytest

from app.db import session as dbsession, store
from app.providers.base import Event, ToolCall
from app.services import chat
from app.services.context import DEFAULT_SUMMARY_PROMPT, SUMMARY_PROMPT_TEMPLATES
from chat_fakes import client, frames, setup, tool


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_DB", str(tmp_path / "summary_improvements.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


def _tool_names(request: dict) -> list[str]:
    return [t["function"]["name"] for t in (request.get("tools") or [])]


def _summary_tool_payload(request: dict) -> dict:
    msg = next(m for m in request["messages"] if m.get("role") == "tool")
    return json.loads(msg["content"])


class RecordingProvider:
    def __init__(self, provider_row: dict, records: list[dict], *, reply_text: str = "常规回复", summary_text: str = "滚动摘要结果"):
        self.provider_row = provider_row
        self.records = records
        self.reply_text = reply_text
        self.summary_text = summary_text

    async def stream(self, **request):
        self.records.append({"provider_id": self.provider_row["id"], "provider_name": self.provider_row["name"], **request})
        names = _tool_names(request)
        if "submit_reply" in names:
            yield Event(type="usage", usage={"prompt_tokens": 50, "completion_tokens": 20})
            yield tool("submit_reply", {"content": self.reply_text})
        elif "submit_summary" in names:
            yield Event(type="usage", usage={"prompt_tokens": 120, "completion_tokens": 45})
            yield tool("submit_summary", {"summary": self.summary_text})
        else:
            yield Event(type="text", text=self.summary_text)
            yield Event(type="usage", usage={"prompt_tokens": 120, "completion_tokens": 45})


def test_independent_summary_provider_prompt_params_nonstream_regex_and_audit_log():
    async def scenario():
        calls: list[dict] = []

        def factory(provider_row, _api_key):
            return RecordingProvider(
                provider_row,
                calls,
                reply_text="正文内容。<thought>INTERNAL_NOISE_SHOULD_BE_STRIPPED</thought>",
                summary_text="压缩后的剧情摘要 v1",
            )

        chat.set_provider_factory(factory)

        async with client() as http:
            # Create three providers: chat provider + dedicated fast summary provider + third provider
            async with dbsession.connected() as conn:
                chat_p = await store.insert_provider(
                    conn,
                    name="主聊天供应商",
                    kind="openai",
                    base_url=None,
                    api_key_enc=None,
                    default_model="chat-main",
                )
                sum_p = await store.insert_provider(
                    conn,
                    name="轻量摘要供应商",
                    kind="openai",
                    base_url=None,
                    api_key_enc=None,
                    default_model="fast-summary-model",
                )
                third_p = await store.insert_provider(
                    conn,
                    name="第三供应商",
                    kind="openai",
                    base_url=None,
                    api_key_enc=None,
                    default_model="third-default",
                )

            # Register a global prompt-channel regex rule stripping <thought>...</thought>
            r_rule = await http.post(
                "/api/regex-rules",
                json={
                    "name": "剥离思考标签",
                    "owner_kind": "global",
                    "find_regex": r"<thought>[\s\S]*?</thought>",
                    "replace_string": "",
                    "placement": [2],
                    "markdown_only": False,
                    "prompt_only": True,
                },
            )
            assert r_rule.status_code == 201, r_rule.text

            # Verify default preferences expose built-in templates (story default)
            prefs0 = (await http.get("/api/settings/preferences")).json()
            assert prefs0["summary_prompt_templates"] == SUMMARY_PROMPT_TEMPLATES
            assert DEFAULT_SUMMARY_PROMPT == SUMMARY_PROMPT_TEMPLATES["story"]

            # Configure global default summary settings
            prefs1 = (
                await http.put(
                    "/api/settings/preferences",
                    json={
                        "summary_provider_id": sum_p["id"],
                        "summary_model": "fast-summary-model",
                        "summary_prompt": "GLOBAL_SUMMARY_PROMPT",
                        "summary_max_tokens": 1024,
                        "summary_temperature": 0.25,
                    },
                )
            ).json()
            assert prefs1["summary_provider_id"] == sum_p["id"]
            assert prefs1["summary_model"] == "fast-summary-model"
            assert prefs1["summary_prompt"] == "GLOBAL_SUMMARY_PROMPT"
            assert prefs1["summary_max_tokens"] == 1024
            assert prefs1["summary_temperature"] == 0.25

            # Create session with stream=False to ensure summary respects non-stream preference
            session = (
                await http.post(
                    "/api/sessions",
                    json={"provider_id": chat_p["id"], "model": "chat-main", "stream": False},
                )
            ).json()
            sid = session["id"]

            for idx in range(1, 4):
                resp = await http.post(f"/api/sessions/{sid}/chat", json={"text": f"剧情第 {idx} 轮"})
                assert frames(resp.text)[-1][0] == "done"

            # Trigger summary -> should use global summary provider/model/prompt/params, stream=False, and apply prompt regex!
            sum_run = (await http.post(f"/api/sessions/{sid}/context/summarize", json={"keep_turns": 1})).json()
            sum_events = await http.get(f"/api/sessions/{sid}/runs/{sum_run['id']}/events")
            assert frames(sum_events.text)[-1][0] == "done"

            sum_call = calls[-1]
            assert sum_call["provider_id"] == sum_p["id"]
            assert sum_call["model"] == "fast-summary-model"
            assert sum_call["stream"] is False
            assert sum_call["params"] == {"max_tokens": 1024, "temperature": 0.25}
            assert sum_call["messages"][0]["content"].startswith("GLOBAL_SUMMARY_PROMPT")
            assert _tool_names(sum_call) == ["submit_summary"]
            assert sum_call["tool_choice"] == {"type": "function", "function": {"name": "submit_summary"}}
            sum_payload_str = json.dumps(_summary_tool_payload(sum_call), ensure_ascii=False)
            assert "正文内容。" in sum_payload_str
            assert "INTERNAL_NOISE_SHOULD_BE_STRIPPED" not in sum_payload_str

            # Audit log MUST record the summary request with kind="summary", usage, and exact messages
            logs = (await http.get(f"/api/logs?session_id={sid}")).json()["items"]
            summary_logs = [item for item in logs if item.get("kind") == "summary"]
            assert len(summary_logs) == 1
            slog = summary_logs[0]
            assert slog["status"] == "done"
            assert slog["prompt_tokens"] == 120
            assert slog["completion_tokens"] == 45
            detail = (await http.get(f"/api/logs/{slog['id']}")).json()
            assert detail["kind"] == "summary"
            assert detail["request"]["model"] == "fast-summary-model"
            assert detail["request"]["summary_protocol"] == "tool"
            assert detail["request"]["tools_mode"] == "native"
            assert detail["request"]["messages"][0]["content"].startswith("GLOBAL_SUMMARY_PROMPT")
            assert detail["assemble_report"]["kind"] == "summary"

            # Add one more turn and test session-level override:
            # Switching ONLY summary_provider_id to third_p must use third_p's default_model (NOT global fast-summary-model!)
            resp4 = await http.post(f"/api/sessions/{sid}/chat", json={"text": "剧情第 4 轮"})
            assert frames(resp4.text)[-1][0] == "done"

            sess_now = (await http.get(f"/api/sessions/{sid}")).json()
            ctx_patch = {
                **sess_now["context"],
                "summary_provider_id": third_p["id"],
                "summary_model": None,
                "summary_prompt": "SESSION_OVERRIDE_PROMPT",
                "summary_max_tokens": 1536,
                "summary_temperature": 0.6,
            }
            patched = await http.patch(f"/api/sessions/{sid}", json={"context": ctx_patch})
            assert patched.status_code == 200, patched.text

            sum_run2 = (await http.post(f"/api/sessions/{sid}/context/summarize", json={"keep_turns": 1})).json()
            sum_events2 = await http.get(f"/api/sessions/{sid}/runs/{sum_run2['id']}/events")
            assert frames(sum_events2.text)[-1][0] == "done"

            sum_call2 = calls[-1]
            assert sum_call2["provider_id"] == third_p["id"]
            assert sum_call2["model"] == "third-default"
            assert sum_call2["params"] == {"max_tokens": 1536, "temperature": 0.6}
            assert sum_call2["messages"][0]["content"].startswith("SESSION_OVERRIDE_PROMPT")

            # Previous summary MUST have been backed up into summary_history with reason="before_summarize"
            after_sess = (await http.get(f"/api/sessions/{sid}")).json()
            history = after_sess["context"]["summary_history"]
            assert len(history) == 1
            assert history[0]["reason"] == "before_summarize"
            assert history[0]["summary"] == "压缩后的剧情摘要 v1"

            # Verify default summary_max_tokens=None omits max_tokens from rolling summary params
            r_extra = await http.post(f"/api/sessions/{sid}/chat", json={"text": "剧情第 5 轮"})
            assert frames(r_extra.text)[-1][0] == "done"
            await http.put("/api/settings/preferences", json={"summary_max_tokens": None, "summary_temperature": None})
            sess_clear = (await http.get(f"/api/sessions/{sid}")).json()
            await http.patch(
                f"/api/sessions/{sid}",
                json={"context": {**sess_clear["context"], "summary_max_tokens": None, "summary_temperature": None}},
            )
            sum_run3 = (await http.post(f"/api/sessions/{sid}/context/summarize", json={"keep_turns": 1})).json()
            assert frames((await http.get(f"/api/sessions/{sid}/runs/{sum_run3['id']}/events")).text)[-1][0] == "done"
            assert "max_tokens" not in (calls[-1].get("params") or {})

    asyncio.run(scenario())


def test_range_aware_invalidation_and_summary_snapshot_restore_and_branch():
    async def scenario():
        calls: list[dict] = []
        chat.set_provider_factory(
            lambda row, _key: RecordingProvider(row, calls, reply_text="回复正文", summary_text="第1轮前情摘要")
        )

        async with client() as http:
            session = await setup(http)
            sid = session["id"]
            path = f"/api/sessions/{sid}"

            for idx in range(1, 4):
                r = await http.post(f"{path}/chat", json={"text": f"问题 {idx}"})
                assert frames(r.text)[-1][0] == "done"

            # Create a second reply variant on Turn 1 and Turn 3 so we can test switching & deleting unselected variants
            msgs = (await http.get(f"{path}/messages")).json()["items"]
            u1, a1, u2, a2, u3, a3 = msgs
            r_reg1 = await http.post(f"{path}/regenerate", json={"message_id": a1["id"]})
            assert frames(r_reg1.text)[-1][0] == "done"
            r_reg3 = await http.post(f"{path}/regenerate", json={"message_id": a3["id"]})
            assert frames(r_reg3.text)[-1][0] == "done"

            # Summarize covering only Turn 1 (keep_turns=2 keeps Turn 2 & Turn 3)
            srun = (await http.post(f"{path}/context/summarize", json={"keep_turns": 2})).json()
            assert frames((await http.get(f"{path}/runs/{srun['id']}/events")).text)[-1][0] == "done"
            s_after_sum = (await http.get(path)).json()
            assert s_after_sum["context"]["summary"] == "第1轮前情摘要"
            assert s_after_sum["context"]["summary_through_seq"] == u1["seq"]

            # 1) Mutating Turn 3 (AFTER summary_through_seq) must NOT invalidate the summary:
            # 1a) Edit Turn 3 user message
            edit3 = await http.patch(
                f"{path}/context/messages/{u3['id']}",
                json={"content": "问题 3（已编辑）", "expected_content": u3["content"]},
            )
            assert edit3.status_code == 200
            assert (await http.get(path)).json()["context"]["summary"] == "第1轮前情摘要"

            # 1b) Switch assistant version on Turn 3
            sw3 = await http.patch(f"{path}/messages/{a3['id']}", json={"selected": True})
            assert sw3.status_code == 200
            assert (await http.get(path)).json()["context"]["summary"] == "第1轮前情摘要"

            # 1c) Hide/unhide Turn 3
            ex3 = await http.patch(f"{path}/messages/{u3['id']}", json={"excluded": True})
            assert ex3.status_code == 200
            assert (await http.get(path)).json()["context"]["summary"] == "第1轮前情摘要"

            # 1d) Delete unselected variant on Turn 1 (a1 was superseded by r_reg1) -> must NOT invalidate!
            del_unselected = (await http.delete(f"{path}/messages/{a1['id']}")).json()
            assert del_unselected["summary_invalidated"] is False
            assert (await http.get(path)).json()["context"]["summary"] == "第1轮前情摘要"

            # 1e) Branch from Turn 3 (cutoff > summary_through_seq) -> branch safely keeps Turn 1's summary!
            branch_late = (await http.post(f"{path}/branch", json={"message_id": a3["id"]})).json()
            assert branch_late["context"]["summary"] == "第1轮前情摘要"
            assert branch_late["context"]["summary_through_seq"] == u1["seq"]

            # 1f) Delete Turn 3 entirely -> must NOT invalidate Turn 1's summary!
            del3 = (await http.delete(f"{path}/messages/{u3['id']}")).json()
            assert del3["summary_invalidated"] is False
            assert (await http.get(path)).json()["context"]["summary"] == "第1轮前情摘要"

            # 2) Editing Turn 1 (WITHIN summary_through_seq) MUST invalidate and snapshot to summary_history!
            edit1 = await http.patch(
                f"{path}/context/messages/{u1['id']}",
                json={"content": "问题 1（已修改）", "expected_content": u1["content"]},
            )
            assert edit1.status_code == 200
            invalidated_sess = (await http.get(path)).json()
            assert invalidated_sess["context"]["summary"] == ""
            assert invalidated_sess["context"]["summary_through_seq"] == 0
            hist = invalidated_sess["context"]["summary_history"]
            assert len(hist) == 1
            assert hist[0]["reason"] == "before_invalidation"
            assert hist[0]["summary"] == "第1轮前情摘要"
            assert hist[0]["summary_through_seq"] == u1["seq"]

            # 3) Restore snapshot while Turn 1 still exists -> restores both summary and summary_through_seq!
            restored = (
                await http.post(f"{path}/context/summary-history/{hist[0]['id']}/restore")
            ).json()
            assert restored["range_reset"] is False
            assert restored["session"]["context"]["summary"] == "第1轮前情摘要"
            assert restored["session"]["context"]["summary_through_seq"] == u1["seq"]

            # 4) Delete Turn 1 -> invalidates summary (summary_invalidated=True) AND removes u1.seq
            del1 = (await http.delete(f"{path}/messages/{u1['id']}")).json()
            assert del1["summary_invalidated"] is True
            after_del1 = (await http.get(path)).json()
            assert after_del1["context"]["summary"] == ""
            assert after_del1["context"]["summary_through_seq"] == 0
            snap_id = after_del1["context"]["summary_history"][0]["id"]

            # 5) Restore snapshot after Turn 1 was deleted -> restores text, resets range to 0 with range_reset=True!
            restored_fallback = (
                await http.post(f"{path}/context/summary-history/{snap_id}/restore")
            ).json()
            assert restored_fallback["range_reset"] is True
            assert restored_fallback["session"]["context"]["summary"] == "第1轮前情摘要"
            assert restored_fallback["session"]["context"]["summary_through_seq"] == 0

            # 6) Delete snapshot from history
            after_del_snap = (
                await http.delete(f"{path}/context/summary-history/{snap_id}")
            ).json()
            assert all(item["id"] != snap_id for item in after_del_snap["context"]["summary_history"])

    asyncio.run(scenario())


def test_custom_summary_injection_template_positions_depth_role_and_lorebook_scan():
    from prompt_engine import Fragment, Layer, Pipeline

    async def scenario():
        calls: list[dict] = []

        class InspectProvider:
            async def stream(self, **request):
                calls.append(request)
                if request.get("tools"):
                    yield tool("submit_reply", {"content": "收到回复"})
                else:
                    yield Event(type="text", text="收到回复")

        chat.set_provider_factory(lambda *_: InspectProvider())

        # Preset with explicit character_profiles + conversation_context slots
        pipeline = Pipeline(
            id="sum_inj_preset",
            name="摘要注入测试预设",
            protocol="classic_chat",
            layers=[
                Layer(
                    id="main",
                    name="主层",
                    fragments=[
                        Fragment(id="sys", name="系统", role="system", content="SYS_HEAD", order=0),
                        Fragment(id="char", name="角色", fill_field="character_profiles", role="system", content="CHAR_BODY", order=1),
                        Fragment(id="ctx", name="历史", fill_field="conversation_context", order=2),
                    ],
                )
            ],
        )
        async with dbsession.connected() as conn:
            preset_row = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="lin_sum_inj", version=1)

        async with client() as http:
            # Create a green-light lorebook triggered ONLY by keyword "翡翠钥匙"
            lb = (await http.post("/api/lorebooks", json={"name": "道具词条", "scope": "global"})).json()
            ent = await http.post(
                f"/api/lorebooks/{lb['id']}/entries",
                json={
                    "comment": "翡翠钥匙秘密",
                    "keys": ["翡翠钥匙"],
                    "content": "LORE_JADE_KEY_SECRET",
                    "constant": False,
                    "position": 1,
                },
            )
            assert ent.status_code == 201, ent.text

            session = await setup(http, preset_id=preset_row["id"], protocol="classic_chat", lorebook_ids=[lb["id"]])
            sid = session["id"]
            path = f"/api/sessions/{sid}"

            # Seed 2 turns
            for idx in (1, 2):
                r = await http.post(f"{path}/chat", json={"text": f"普通对话第 {idx} 轮"})
                assert frames(r.text)[-1][0] == "done"

            msgs = (await http.get(f"{path}/messages")).json()["items"]
            u1 = msgs[0]

            # 1) before_char + custom template + user role + scan_lorebooks=False
            await http.patch(
                path,
                json={
                    "context": {
                        "summary": "主角在古塔拾获翡翠钥匙。",
                        "summary_through_seq": u1["seq"],
                        "summary_inject_position": "before_char",
                        "summary_inject_role": "user",
                        "summary_inject_template": "[前情回顾]\n{{summary}}\n[/前情回顾]",
                        "summary_scan_lorebooks": False,
                    }
                },
            )
            r3 = await http.post(f"{path}/chat", json={"text": "继续前行"})
            assert frames(r3.text)[-1][0] == "done"
            sent = calls[-1]["messages"]
            sum_idx = next(i for i, m in enumerate(sent) if "[前情回顾]" in m["content"])
            char_idx = next(i for i, m in enumerate(sent) if "CHAR_BODY" in m["content"])
            assert sent[sum_idx]["role"] == "user"
            assert "主角在古塔拾获翡翠钥匙。" in sent[sum_idx]["content"]
            assert sum_idx < char_idx
            # Lorebook must NOT trigger because summary_scan_lorebooks=False
            assert "LORE_JADE_KEY_SECRET" not in json.dumps(sent, ensure_ascii=False)

            # 2) after_char + scan_lorebooks=True -> summary placed AFTER CHAR_BODY and triggers lorebook!
            cur = (await http.get(path)).json()["context"]
            await http.patch(
                path,
                json={"context": {**cur, "summary_inject_position": "after_char", "summary_scan_lorebooks": True}},
            )
            r4 = await http.post(f"{path}/chat", json={"text": "推开石门"})
            assert frames(r4.text)[-1][0] == "done"
            sent2 = calls[-1]["messages"]
            sum_idx2 = next(i for i, m in enumerate(sent2) if "[前情回顾]" in m["content"])
            char_idx2 = next(i for i, m in enumerate(sent2) if "CHAR_BODY" in m["content"])
            assert sum_idx2 > char_idx2
            assert "LORE_JADE_KEY_SECRET" in json.dumps(sent2, ensure_ascii=False)

            # 3) depth @D=1 -> inserted right before the latest message
            cur = (await http.get(path)).json()["context"]
            await http.patch(
                path,
                json={"context": {**cur, "summary_inject_position": "depth", "summary_inject_depth": 1, "summary_inject_role": "system"}},
            )
            r5 = await http.post(f"{path}/chat", json={"text": "点亮火把"})
            assert frames(r5.text)[-1][0] == "done"
            sent3 = calls[-1]["messages"]
            assert sent3[-2]["role"] == "system"
            assert "[前情回顾]" in sent3[-2]["content"]
            assert sent3[-1]["content"] == "点亮火把"

            # 4) tool_context + after_char -> standalone message injected, NOT duplicated inside conversation_context JSON!
            await http.patch(path, json={"protocol": "tool_context"})
            cur = (await http.get(path)).json()["context"]
            await http.patch(path, json={"context": {**cur, "summary_inject_position": "after_char"}})
            r6 = await http.post(f"{path}/chat", json={"text": "观察壁画"})
            assert frames(r6.text)[-1][0] == "done"
            sent4 = calls[-1]["messages"]
            tool_msg = next(m for m in sent4 if m.get("role") == "tool")
            tool_json = json.loads(tool_msg["content"])
            assert "summary" not in tool_json
            assert any("[前情回顾]" in str(m.get("content") or "") and m.get("role") != "tool" for m in sent4)

    asyncio.run(scenario())


def test_nonblocking_concurrent_summary_conflict_merge_and_independent_stop():
    async def scenario():
        summary_started = asyncio.Event()
        summary_release = asyncio.Event()
        summary_reply = ["后台摘要结果 A"]

        class GatedModel:
            async def stream(self, **request):
                names = _tool_names(request)
                if "submit_reply" in names:
                    yield tool("submit_reply", {"content": "主对话并发回复"})
                else:
                    summary_started.set()
                    cancel_evt = request.get("cancel")
                    while not summary_release.is_set():
                        if cancel_evt and cancel_evt.is_set():
                            return
                        await asyncio.sleep(0.02)
                    if "submit_summary" in names:
                        yield tool("submit_summary", {"summary": summary_reply[0]})
                    else:
                        yield Event(type="text", text=summary_reply[0])

        chat.set_provider_factory(lambda *_: GatedModel())

        async with client() as http:
            session = await setup(http)
            sid = session["id"]
            path = f"/api/sessions/{sid}"

            for idx in (1, 2):
                r = await http.post(f"{path}/chat", json={"text": f"消息 {idx}"})
                assert frames(r.text)[-1][0] == "done"

            # Start slow background summary (keep_turns=1 covers Turn 1)
            srun = (await http.post(f"{path}/context/summarize", json={"keep_turns": 1})).json()
            await asyncio.wait_for(summary_started.wait(), timeout=5)

            # Duplicate summary must be rejected with 409, while normal chat MUST succeed concurrently!
            dup = await http.post(f"{path}/context/summarize", json={"keep_turns": 1})
            assert dup.status_code == 409

            sess_during = (await http.get(path)).json()
            assert sess_during["active_summary_run"] is True
            assert sess_during["active_run"] is False

            # Send Turn 3 WHILE background summary is running!
            r3 = await http.post(f"{path}/chat", json={"text": "并发发送的第 3 轮"})
            assert r3.status_code == 200
            assert frames(r3.text)[-1][0] == "done"

            # Release summary and verify clean merge (Turn 3 stays AND summary updates!)
            summary_release.set()
            assert frames((await http.get(f"{path}/runs/{srun['id']}/events")).text)[-1][0] == "done"
            after_merge = (await http.get(path)).json()
            assert after_merge["context"]["summary"] == "后台摘要结果 A"
            assert len((await http.get(f"{path}/messages")).json()["items"]) == 6

            # Now test optimistic conflict protection: user edits summary while background summary runs
            summary_started.clear()
            summary_release.clear()
            summary_reply[0] = "后台摘要候选 B"
            srun2 = (await http.post(f"{path}/context/summarize", json={"keep_turns": 1})).json()
            await asyncio.wait_for(summary_started.wait(), timeout=5)

            cur = (await http.get(path)).json()["context"]
            await http.patch(path, json={"context": {**cur, "summary": "用户手动精修后的摘要"}})

            summary_release.set()
            assert frames((await http.get(f"{path}/runs/{srun2['id']}/events")).text)[-1][0] == "done"
            after_conflict = (await http.get(path)).json()
            # Manual edit MUST win, and background candidate B is safely stored in summary_history!
            assert after_conflict["context"]["summary"] == "用户手动精修后的摘要"
            assert any(
                snap["summary"] == "后台摘要候选 B" and snap["reason"] == "background_conflict"
                for snap in after_conflict["context"]["summary_history"]
            )

            # Test independent /context/summarize/stop endpoint
            r4 = await http.post(f"{path}/chat", json={"text": "第 4 轮"})
            assert frames(r4.text)[-1][0] == "done"
            summary_started.clear()
            summary_release.clear()
            srun3 = (await http.post(f"{path}/context/summarize", json={"keep_turns": 1})).json()
            await asyncio.wait_for(summary_started.wait(), timeout=5)
            stop_resp = await http.post(f"{path}/context/summarize/stop")
            assert stop_resp.status_code == 202 and stop_resp.json()["cancelling"] is True
            done_frames = frames((await http.get(f"{path}/runs/{srun3['id']}/events")).text)
            assert done_frames[-1][0] == "done" and done_frames[-1][1]["cancelled"] is True

    asyncio.run(scenario())


def test_auto_summarize_turns_ratio_and_lock_toggle():
    async def scenario():
        calls: list[dict] = []
        chat.set_provider_factory(
            lambda row, _key: RecordingProvider(row, calls, reply_text="正常回复内容", summary_text="自动生成的后台摘要")
        )

        async with client() as http:
            session = await setup(http)
            sid = session["id"]
            path = f"/api/sessions/{sid}"

            # Enable auto_summarize: keep 1 recent turn, trigger when >= 2 new older turns accumulate
            await http.patch(
                path,
                json={
                    "context": {
                        "auto_summarize": True,
                        "summary_keep_turns": 1,
                        "auto_summarize_turns": 2,
                        "auto_summarize_token_ratio": None,
                    }
                },
            )

            # Turn 1 & Turn 2 -> at most 1 older turn (< 2), no auto summary yet
            for idx in (1, 2):
                r = await http.post(f"{path}/chat", json={"text": f"自动测试第 {idx} 轮"})
                assert frames(r.text)[-1][0] == "done"
            runs_after_2 = (await http.get(f"{path}/runs")).json()["items"]
            assert not any(r["kind"] == "summary" for r in runs_after_2)

            # Turn 3 -> 2 older turns (Turn 1 & Turn 2) >= threshold 2 -> auto summary fires!
            r3 = await http.post(f"{path}/chat", json={"text": "自动测试第 3 轮"})
            assert frames(r3.text)[-1][0] == "done"
            runs_after_3 = (await http.get(f"{path}/runs")).json()["items"]
            auto_run = next((r for r in runs_after_3 if r["kind"] == "summary"), None)
            assert auto_run is not None
            assert auto_run["auto"] is True
            assert frames((await http.get(f"{path}/runs/{auto_run['id']}/events")).text)[-1][0] == "done"
            assert (await http.get(path)).json()["context"]["summary"] == "自动生成的后台摘要"

            # Lock summary -> manual trigger blocked with 409 AND auto-trigger paused!
            cur = (await http.get(path)).json()["context"]
            await http.patch(path, json={"context": {**cur, "summary_locked": True}})
            manual_blocked = await http.post(f"{path}/context/summarize", json={"keep_turns": 1})
            assert manual_blocked.status_code == 409

            for idx in (4, 5):
                r = await http.post(f"{path}/chat", json={"text": f"锁定期间第 {idx} 轮"})
                assert frames(r.text)[-1][0] == "done"
            summary_runs_locked = [r for r in (await http.get(f"{path}/runs")).json()["items"] if r["kind"] == "summary"]
            assert len(summary_runs_locked) == 1

            # Unlock + test token ratio trigger (high turn threshold, low ratio threshold with context_window)
            cur = (await http.get(path)).json()["context"]
            await http.patch(
                path,
                json={
                    "context": {
                        **cur,
                        "summary_locked": False,
                        "auto_summarize_turns": 99,
                        "context_window": 4000,
                        "output_reserve": 500,
                        "auto_summarize_token_ratio": 0.2,
                    }
                },
            )
            r6 = await http.post(f"{path}/chat", json={"text": "占比触发测试 " + ("长文本剧情描写" * 80)})
            assert frames(r6.text)[-1][0] == "done"
            summary_runs_ratio = [r for r in (await http.get(f"{path}/runs")).json()["items"] if r["kind"] == "summary"]
            assert len(summary_runs_ratio) == 2
            latest_auto = summary_runs_ratio[0]
            assert latest_auto["auto"] is True
            assert frames((await http.get(f"{path}/runs/{latest_auto['id']}/events")).text)[-1][0] == "done"

    asyncio.run(scenario())


def test_layered_chunk_generation_configurable_context_chunks_and_single_card_recompute():
    async def scenario():
        calls: list[dict] = []
        chunk_counter = {"n": 0}

        class LayeredFakeProvider:
            def __init__(self, provider_row: dict):
                self.provider_row = provider_row

            async def stream(self, **request):
                calls.append(request)
                names = _tool_names(request)
                if "submit_reply" in names:
                    yield Event(type="usage", usage={"prompt_tokens": 40, "completion_tokens": 15})
                    yield tool("submit_reply", {"content": f"剧情回复 #{len(calls)}"})
                    return
                chunk_counter["n"] += 1
                idx = chunk_counter["n"]
                if "submit_chunk_summary" in names:
                    yield tool(
                        "submit_chunk_summary",
                        {
                            "title": f"第{idx}阶段事件",
                            "summary": f"小卡片{idx}正文：包含独有线索K{idx}与暗号OLDWORD。",
                        },
                    )
                else:
                    yield Event(
                        type="text",
                        text=f"标题：第{idx}阶段事件\n\n小卡片{idx}正文：包含独有线索K{idx}与暗号OLDWORD。",
                    )
                yield Event(type="usage", usage={"prompt_tokens": 100, "completion_tokens": 30})

        chat.set_provider_factory(lambda row, _key: LayeredFakeProvider(row))

        async with client() as http:
            # Verify global layered defaults round-trip via settings API
            prefs = (
                await http.put(
                    "/api/settings/preferences",
                    json={
                        "summary_mode": "layered",
                        "summary_chunk_turns": 2,
                        "summary_context_chunks": 2,
                        "summary_active_chunks": 4,
                        "summary_auto_archive": False,
                        "summary_memory_token_budget": 1800,
                    },
                )
            ).json()
            assert prefs["summary_mode"] == "layered"
            assert prefs["summary_chunk_turns"] == 2
            assert prefs["summary_context_chunks"] == 2
            assert prefs["summary_active_chunks"] == 4
            assert prefs["summary_auto_archive"] is False
            assert prefs["summary_memory_token_budget"] == 1800

            session = await setup(http)
            path = f"/api/sessions/{session['id']}"
            cur = (await http.get(path)).json()["context"]
            await http.patch(
                path,
                json={
                    "context": {
                        **cur,
                        "summary_mode": "layered",
                        "summary_chunk_turns": 2,
                        "summary_context_chunks": 1,
                        "summary_keep_turns": 1,
                    }
                },
            )

            # Generate 7 turns so we can slice 3 chunks of 2 turns each while keeping Turn 7 raw
            for turn_no in range(1, 8):
                r = await http.post(f"{path}/chat", json={"text": f"分层剧情第 {turn_no} 轮"})
                assert frames(r.text)[-1][0] == "done"

            # Chunk 1 (Turns 1-2): no previous cards
            run1 = (await http.post(f"{path}/context/summarize", json={"action": "chunk", "keep_turns": 1})).json()
            assert frames((await http.get(f"{path}/runs/{run1['id']}/events")).text)[-1][0] == "done"

            # Chunk 2 (Turns 3-4): receives Chunk 1 as read-only reference
            run2 = (await http.post(f"{path}/context/summarize", json={"action": "chunk", "keep_turns": 1})).json()
            assert frames((await http.get(f"{path}/runs/{run2['id']}/events")).text)[-1][0] == "done"

            # Chunk 3 (Turns 5-6) with summary_context_chunks=1: receives ONLY Chunk 2 (NOT Chunk 1)
            run3 = (await http.post(f"{path}/context/summarize", json={"action": "chunk", "keep_turns": 1})).json()
            assert frames((await http.get(f"{path}/runs/{run3['id']}/events")).text)[-1][0] == "done"

            session_after_3 = (await http.get(path)).json()
            chunks = session_after_3["context"]["summary_chunks"]
            assert len(chunks) == 3
            assert [c["turn_count"] for c in chunks] == [2, 2, 2]
            assert [c["title"] for c in chunks] == ["第1阶段事件", "第2阶段事件", "第3阶段事件"]
            assert all(c["status"] == "active" and not c["dirty"] for c in chunks)

            summary_calls = [c for c in calls if "submit_chunk_summary" in _tool_names(c)]
            assert len(summary_calls) == 3
            p0 = _summary_tool_payload(summary_calls[0])
            p1 = _summary_tool_payload(summary_calls[1])
            p2 = _summary_tool_payload(summary_calls[2])
            # Chunk 1 has no prior reference block
            assert "reference_only" not in p0
            # Chunk 2 references Chunk 1
            assert len(p1["reference_only"]["adjacent_chunks"]) == 1
            assert "小卡片1正文" in p1["reference_only"]["adjacent_chunks"][0]["summary"]
            # Chunk 3 with summary_context_chunks=1 references ONLY Chunk 2, NOT Chunk 1
            assert len(p2["reference_only"]["adjacent_chunks"]) == 1
            assert "小卡片2正文" in p2["reference_only"]["adjacent_chunks"][0]["summary"]
            assert "小卡片1正文" not in json.dumps(p2, ensure_ascii=False)

            # Verify ConversationDocument /context/messages includes all 3 active chunks and hides turns <= chunk3.to_seq
            doc = json.loads((await http.get(f"{path}/context/messages")).text)
            assert "第1阶段事件" in doc["summary"]
            assert "第3阶段事件" in doc["summary"]
            assert [m["content"] for m in doc["messages"] if m["role"] == "user"] == ["分层剧情第 7 轮"]

            # Edit Turn 1 (inside Chunk 1) -> ONLY Chunk 1 becomes dirty!
            msgs = (await http.get(f"{path}/messages")).json()["items"]
            turn1_user = next(m for m in msgs if m["role"] == "user" and "第 1 轮" in m["content"])
            edit_res = await http.patch(
                f"{path}/context/messages/{turn1_user['id']}",
                json={"content": "分层剧情第 1 轮（已改写）", "expected_content": turn1_user["content"]},
            )
            assert edit_res.status_code == 200
            chunks_dirty = (await http.get(path)).json()["context"]["summary_chunks"]
            assert [c["dirty"] for c in chunks_dirty] == [True, False, False]

            # Set summary_context_chunks=0 and recompute Chunk 2 -> zero reference cards submitted!
            cur = (await http.get(path)).json()["context"]
            await http.patch(path, json={"context": {**cur, "summary_context_chunks": 0}})
            recomp2 = (await http.post(f"{path}/context/chunks/{chunks_dirty[1]['id']}/recompute")).json()
            assert frames((await http.get(f"{path}/runs/{recomp2['id']}/events")).text)[-1][0] == "done"
            recomp2_call = [c for c in calls if "submit_chunk_summary" in _tool_names(c)][-1]
            recomp2_payload = _summary_tool_payload(recomp2_call)
            assert "reference_only" not in recomp2_payload
            assert "小卡片1正文" not in json.dumps(recomp2_payload, ensure_ascii=False)

            # Recompute Chunk 1 -> clears dirty=False in-place
            recomp1 = (await http.post(f"{path}/context/chunks/{chunks_dirty[0]['id']}/recompute")).json()
            assert frames((await http.get(f"{path}/runs/{recomp1['id']}/events")).text)[-1][0] == "done"
            chunks_clean = (await http.get(path)).json()["context"]["summary_chunks"]
            assert len(chunks_clean) == 3
            assert chunks_clean[0]["id"] == chunks_dirty[0]["id"]
            assert chunks_clean[0]["dirty"] is False

            # Manual PATCH chunk + session_replace inside chunk summaries + DELETE chunk
            patched = (
                await http.patch(
                    f"{path}/context/chunks/{chunks_clean[2]['id']}",
                    json={"title": "手动标题3", "status": "archived"},
                )
            ).json()
            assert patched["context"]["summary_chunks"][2]["title"] == "手动标题3"
            assert patched["context"]["summary_chunks"][2]["status"] == "archived"

            rep = (
                await http.post(
                    f"{path}/replace",
                    json={"find_text": "OLDWORD", "replace_text": "NEWWORD", "include_summary": True},
                )
            ).json()
            assert rep["summary_occurrences"] >= 3
            after_rep = (await http.get(path)).json()["context"]["summary_chunks"]
            assert all("NEWWORD" in c["summary"] and "OLDWORD" not in c["summary"] for c in after_rep)

            after_del = (await http.delete(f"{path}/context/chunks/{after_rep[2]['id']}")).json()
            assert len(after_del["context"]["summary_chunks"]) == 2

    asyncio.run(scenario())


def test_layered_chunk_archive_preview_split_commit_auto_archive_and_branch_isolation():
    async def scenario():
        calls: list[dict] = []
        chunk_idx = {"n": 0}

        class ArchiveFakeProvider:
            def __init__(self, provider_row: dict):
                self.provider_row = provider_row

            async def stream(self, **request):
                calls.append(request)
                names = _tool_names(request)
                if "submit_reply" in names:
                    yield Event(type="usage", usage={"prompt_tokens": 50, "completion_tokens": 20})
                    yield tool("submit_reply", {"content": "世界书测试回复"})
                    return
                if "submit_lore_entries" in names:
                    payload_in = _summary_tool_payload(request)
                    if payload_in.get("split_topics"):
                        entries = [
                            {
                                "comment": "星辰祭坛密约",
                                "keys": ["星辰祭坛", "银月吊坠"],
                                "secondary_keys": [],
                                "content": "两人在星辰祭坛立下契约，交换了银月吊坠作为信物。",
                                "constant": False,
                            },
                            {
                                "comment": "灰鸦商人情报",
                                "keys": ["灰鸦商人", "北塔地窖"],
                                "secondary_keys": [],
                                "content": "灰鸦商人透露北塔地窖藏有旧时代的封印钥匙。",
                                "constant": False,
                            },
                        ]
                    else:
                        entries = [
                            {
                                "comment": "单条章节归档",
                                "keys": ["星辰祭坛", "翡翠钥匙", "古塔遗迹"],
                                "secondary_keys": [],
                                "content": "本阶段探索古塔遗迹并获取翡翠钥匙，在星辰祭坛留下线索。",
                                "constant": False,
                            }
                        ]
                    yield tool("submit_lore_entries", {"entries": entries})
                elif "submit_outline" in names:
                    yield tool(
                        "submit_outline",
                        {"outline": "主线大纲：已探明古塔与星辰祭坛线索，正前往北境追查封印钥匙。"},
                    )
                elif "submit_chunk_summary" in names:
                    chunk_idx["n"] += 1
                    n = chunk_idx["n"]
                    yield tool(
                        "submit_chunk_summary",
                        {"title": f"阶段{n}探索", "summary": f"阶段{n}详细过程：触发关键物事#{n}。"},
                    )
                yield Event(type="usage", usage={"prompt_tokens": 90, "completion_tokens": 35})

        chat.set_provider_factory(lambda row, _key: ArchiveFakeProvider(row))

        async with client() as http:
            session = await setup(http)
            path = f"/api/sessions/{session['id']}"
            cur = (await http.get(path)).json()["context"]
            await http.patch(
                path,
                json={
                    "context": {
                        **cur,
                        "summary_mode": "layered",
                        "summary_chunk_turns": 2,
                        "summary_keep_turns": 1,
                        "summary_active_chunks": 2,
                        "summary_auto_archive": False,
                        "summary_memory_token_budget": 1500,
                    }
                },
            )

            # Play 5 turns and create Chunk 1 (Turns 1-2) and Chunk 2 (Turns 3-4)
            for idx in range(1, 6):
                r = await http.post(f"{path}/chat", json={"text": f"探索剧情第 {idx} 轮"})
                assert frames(r.text)[-1][0] == "done"

            for _ in range(2):
                run = (await http.post(f"{path}/context/summarize", json={"action": "chunk", "keep_turns": 1})).json()
                assert frames((await http.get(f"{path}/runs/{run['id']}/events")).text)[-1][0] == "done"

            chunks = (await http.get(path)).json()["context"]["summary_chunks"]
            assert len(chunks) == 2
            chunk1_id, chunk2_id = chunks[0]["id"], chunks[1]["id"]

            # 1) Archive preview: default 1:1 vs split_topics=True
            prev_1to1 = (
                await http.post(f"{path}/context/chunks/{chunk1_id}/archive/preview", json={"split_topics": False})
            ).json()
            assert prev_1to1["split_topics"] is False
            assert len(prev_1to1["entries"]) == 1

            prev_split = (
                await http.post(f"{path}/context/chunks/{chunk1_id}/archive/preview", json={"split_topics": True})
            ).json()
            assert prev_split["split_topics"] is True
            assert len(prev_split["entries"]) == 2

            # 2) Commit split entries to Memory Lorebook + fold into L2 outline + mark archived
            commit_res = (
                await http.post(
                    f"{path}/context/chunks/{chunk1_id}/archive/commit",
                    json={
                        "entries": prev_split["entries"],
                        "update_outline": True,
                        "mark_archived": True,
                    },
                )
            ).json()
            assert commit_res["outline_updated"] is True
            assert len(commit_res["created_entry_ids"]) == 2
            mem_book_id = commit_res["lorebook_id"]
            assert mem_book_id
            assert commit_res["session"]["context"]["summary_memory_lorebook_id"] == mem_book_id
            assert "主线大纲：" in commit_res["session"]["context"]["summary"]
            c1_after = commit_res["session"]["context"]["summary_chunks"][0]
            assert c1_after["status"] == "archived"
            assert c1_after["lore_entry_ids"] == commit_res["created_entry_ids"]

            # Verify session memory lorebook exists with scope="session" & token_budget=1500 and is bound
            book_detail = (await http.get(f"/api/lorebooks/{mem_book_id}")).json()
            assert book_detail["scope"] == "session"
            assert book_detail["config"]["token_budget"] == 1500
            assert len(book_detail["entries"]) == 2

            bound_books = (await http.get(f"{path}/lorebooks")).json()["items"]
            assert any(b["id"] == mem_book_id for b in bound_books)

            # 3) Next chat turn mentioning "星辰祭坛" activates the green-light memory entry
            #    while archived Chunk 1 body is NOT injected as an active L1 chunk!
            calls_before = len(calls)
            r_lore = await http.post(f"{path}/chat", json={"text": "我再次回想起星辰祭坛上的往事。"})
            assert frames(r_lore.text)[-1][0] == "done"
            chat_call = next(c for c in calls[calls_before:] if "submit_reply" in _tool_names(c))
            prompt_blob = "\n".join(str(m.get("content") or "") for m in chat_call["messages"])
            assert "两人在星辰祭坛立下契约" in prompt_blob
            assert "阶段1详细过程" not in prompt_blob
            assert "阶段2详细过程" in prompt_blob
            assert "主线大纲：" in prompt_blob

            # 4) Enable summary_auto_archive=True with summary_active_chunks=1 -> generating Chunk 3 auto-archives Chunk 2!
            r7 = await http.post(f"{path}/chat", json={"text": "继续探索第 7 轮"})
            assert frames(r7.text)[-1][0] == "done"
            r8 = await http.post(f"{path}/chat", json={"text": "继续探索第 8 轮"})
            assert frames(r8.text)[-1][0] == "done"
            cur = (await http.get(path)).json()["context"]
            await http.patch(
                path,
                json={"context": {**cur, "summary_active_chunks": 1, "summary_auto_archive": True}},
            )
            run3 = (await http.post(f"{path}/context/summarize", json={"action": "chunk", "keep_turns": 1})).json()
            assert frames((await http.get(f"{path}/runs/{run3['id']}/events")).text)[-1][0] == "done"
            after_auto = (await http.get(path)).json()["context"]
            assert len(after_auto["summary_chunks"]) == 3
            assert [c["status"] for c in after_auto["summary_chunks"]] == ["archived", "archived", "active"]
            assert len(after_auto["summary_chunks"][1]["lore_entry_ids"]) == 1
            book_after_auto = (await http.get(f"/api/lorebooks/{mem_book_id}")).json()
            assert len(book_after_auto["entries"]) == 3

            # 5) Duplicate session -> clones memory lorebook independently and remaps lore_entry_ids
            dup = (await http.post(f"{path}/duplicate", json={"title": "副本会话"})).json()
            dup_book_id = dup["context"]["summary_memory_lorebook_id"]
            assert dup_book_id and dup_book_id != mem_book_id
            dup_book = (await http.get(f"/api/lorebooks/{dup_book_id}")).json()
            assert len(dup_book["entries"]) == 3
            dup_entry_ids = {e["id"] for e in dup_book["entries"]}
            orig_entry_ids = {e["id"] for e in book_after_auto["entries"]}
            assert dup_entry_ids.isdisjoint(orig_entry_ids)
            assert set(dup["context"]["summary_chunks"][0]["lore_entry_ids"]).issubset(dup_entry_ids)

            # 6) Branch session at Turn 3's reply (right after Chunk 1, before Chunk 2 completes at Turn 4)
            #    -> keeps ONLY Chunk 1 and ONLY Chunk 1's 2 lore entries (zero future leakage from Chunk 2!)
            all_msgs = (await http.get(f"{path}/messages")).json()["items"]
            turn3_user = next(m for m in all_msgs if m["role"] == "user" and "第 3 轮" in m["content"])
            turn3_asst = next(m for m in all_msgs if m["role"] == "assistant" and m.get("reply_to_id") == turn3_user["id"])
            branched = (
                await http.post(f"{path}/branch", json={"message_id": turn3_asst["id"], "title": "分支会话"})
            ).json()
            assert len(branched["context"]["summary_chunks"]) == 1
            assert branched["context"]["summary_chunks"][0]["id"] == chunk1_id
            assert branched["context"]["summary"] == ""  # outline folded Chunk 2 (future), so branch clears it!
            branch_book_id = branched["context"]["summary_memory_lorebook_id"]
            assert branch_book_id and branch_book_id != mem_book_id
            branch_book = (await http.get(f"/api/lorebooks/{branch_book_id}")).json()
            assert len(branch_book["entries"]) == 2
            assert {e["comment"] for e in branch_book["entries"]} == {"星辰祭坛密约", "灰鸦商人情报"}

            # 7) Deleting the original session cleans up its session-scoped memory lorebook
            del_res = await http.delete(path)
            assert del_res.status_code == 204
            assert (await http.get(f"/api/lorebooks/{mem_book_id}")).status_code == 404
            # Branched & duplicated lorebooks stay intact!
            assert (await http.get(f"/api/lorebooks/{dup_book_id}")).status_code == 200
            assert (await http.get(f"/api/lorebooks/{branch_book_id}")).status_code == 200

    asyncio.run(scenario())


def test_summary_tool_protocol_strict_validation_and_plain_mode_switch():
    async def scenario():
        mode = {"behavior": "plain_text_violation"}

        class ProtocolTestProvider:
            async def stream(self, **request):
                names = _tool_names(request)
                if "submit_reply" in names:
                    yield tool("submit_reply", {"content": "主对话正常回复"})
                    return
                if not names:
                    # Plain mode
                    yield Event(type="text", text="经典纯文本摘要结果")
                    return
                if mode["behavior"] == "plain_text_violation":
                    # Model ignores tool protocol and spits raw prose -> MUST fail strictly!
                    yield Event(type="text", text="好的，这是没有调用工具的纯文本摘要。")
                elif mode["behavior"] == "wrong_tool":
                    yield tool("submit_reply", {"content": "调错了工具"})
                elif mode["behavior"] == "empty_fields":
                    yield tool("submit_chunk_summary", {"title": "   ", "summary": "有正文但标题为空"})
                elif mode["behavior"] == "valid_chunk":
                    yield tool("submit_chunk_summary", {"title": "严格校验通过", "summary": "结构化小总结正文"})

        chat.set_provider_factory(lambda *_: ProtocolTestProvider())

        async with client() as http:
            # Verify global defaults: summary_protocol="tool", summary_auto_retry_limit=3
            prefs0 = (await http.get("/api/settings/preferences")).json()
            assert prefs0["summary_protocol"] == "tool"
            assert prefs0["summary_auto_retry_limit"] == 3

            session = await setup(http)
            path = f"/api/sessions/{session['id']}"
            for idx in (1, 2):
                r = await http.post(f"{path}/chat", json={"text": f"协议校验第 {idx} 轮"})
                assert frames(r.text)[-1][0] == "done"

            # 1) Rolling summary in default tool mode: raw prose without tool call MUST fail strictly!
            run_bad_rolling = (await http.post(f"{path}/context/summarize", json={"keep_turns": 1})).json()
            ev_bad = frames((await http.get(f"{path}/runs/{run_bad_rolling['id']}/events")).text)
            assert ev_bad[-1][0] == "error"
            assert ev_bad[-1][1]["code"] == "summary_protocol"
            assert (await http.get(path)).json()["context"]["summary"] == ""

            # 2) Layered chunk: wrong tool and empty title MUST also fail strictly!
            cur = (await http.get(path)).json()["context"]
            await http.patch(
                path,
                json={"context": {**cur, "summary_mode": "layered", "summary_chunk_turns": 1, "summary_keep_turns": 1}},
            )
            mode["behavior"] = "wrong_tool"
            run_wrong = (await http.post(f"{path}/context/summarize", json={"action": "chunk", "keep_turns": 1})).json()
            ev_wrong = frames((await http.get(f"{path}/runs/{run_wrong['id']}/events")).text)
            assert ev_wrong[-1][0] == "error" and ev_wrong[-1][1]["code"] == "summary_protocol"

            mode["behavior"] = "empty_fields"
            run_empty = (await http.post(f"{path}/context/summarize", json={"action": "chunk", "keep_turns": 1})).json()
            ev_empty = frames((await http.get(f"{path}/runs/{run_empty['id']}/events")).text)
            assert ev_empty[-1][0] == "error" and ev_empty[-1][1]["code"] == "summary_protocol"
            assert (await http.get(path)).json()["context"]["summary_chunks"] == []

            # 3) Valid structured submit_chunk_summary succeeds
            mode["behavior"] = "valid_chunk"
            run_ok = (await http.post(f"{path}/context/summarize", json={"action": "chunk", "keep_turns": 1})).json()
            assert frames((await http.get(f"{path}/runs/{run_ok['id']}/events")).text)[-1][0] == "done"
            chunks = (await http.get(path)).json()["context"]["summary_chunks"]
            assert len(chunks) == 1 and chunks[0]["title"] == "严格校验通过"

            # 4) Explicitly switching session to summary_protocol="plain" works with plain text output
            r3 = await http.post(f"{path}/chat", json={"text": "协议校验第 3 轮"})
            assert frames(r3.text)[-1][0] == "done"
            cur = (await http.get(path)).json()["context"]
            await http.patch(
                path,
                json={"context": {**cur, "summary_mode": "rolling", "summary_protocol": "plain"}},
            )
            run_plain = (await http.post(f"{path}/context/summarize", json={"keep_turns": 1})).json()
            assert frames((await http.get(f"{path}/runs/{run_plain['id']}/events")).text)[-1][0] == "done"
            assert (await http.get(path)).json()["context"]["summary"] == "经典纯文本摘要结果"

    asyncio.run(scenario())


def test_send_message_auto_retries_failed_l1_up_to_configurable_limit_and_recompute_retry():
    async def scenario():
        state = {"fail_summary": True, "summary_attempts": 0}

        class FlakySummaryProvider:
            async def stream(self, **request):
                names = _tool_names(request)
                if "submit_reply" in names:
                    yield tool("submit_reply", {"content": "主对话正常回复"})
                    return
                state["summary_attempts"] += 1
                if state["fail_summary"]:
                    # Strict protocol violation -> fails with summary_protocol
                    yield Event(type="text", text="未按工具协议提交")
                else:
                    yield tool(
                        "submit_chunk_summary",
                        {
                            "title": f"重试成功#{state['summary_attempts']}",
                            "summary": f"第 {state['summary_attempts']} 次尝试成功生成的 L1 卡片。",
                        },
                    )

        chat.set_provider_factory(lambda *_: FlakySummaryProvider())

        async def wait_summary_idle(http, path):
            for _ in range(40):
                runs_list = (await http.get(f"{path}/runs")).json()["items"]
                active = [r for r in runs_list if r["kind"] == "summary" and r["status"] in ("preparing", "running", "stopping")]
                if not active:
                    return [r for r in runs_list if r["kind"] == "summary"]
                await asyncio.sleep(0.05)
            raise AssertionError("summary run did not settle")

        async with client() as http:
            session = await setup(http)
            path = f"/api/sessions/{session['id']}"
            # Layered mode + auto_summarize + chunk_turns=2 + keep_turns=1 + default retry limit = 3
            cur = (await http.get(path)).json()["context"]
            await http.patch(
                path,
                json={
                    "context": {
                        **cur,
                        "summary_mode": "layered",
                        "auto_summarize": True,
                        "summary_chunk_turns": 2,
                        "summary_keep_turns": 1,
                    }
                },
            )

            # Turn 1 & Turn 2 -> not enough uncovered turns yet (need 2 uncovered + 1 kept = 3 turns)
            for idx in (1, 2):
                r = await http.post(f"{path}/chat", json={"text": f"重试测试第 {idx} 轮"})
                assert frames(r.text)[-1][0] == "done"
            assert await wait_summary_idle(http, path) == []

            # Turn 3 sent -> synchronously detects 2 uncovered turns (>= chunk_turns=2), runs initial attempt (retry_attempt=0) -> FAILS
            # And MUST NOT double-fire at end of Turn 3!
            r3 = await http.post(f"{path}/chat", json={"text": "重试测试第 3 轮"})
            assert frames(r3.text)[-1][0] == "done"
            sruns = await wait_summary_idle(http, path)
            assert len(sruns) == 1
            assert sruns[0]["status"] == "error"
            assert sruns[0]["error_code"] == "summary_protocol"
            assert sruns[0]["retry_attempt"] == 0
            assert sruns[0]["retry_limit"] == 3

            # Turn 4, Turn 5, Turn 6 sent -> auto-retries 1/3, 2/3, 3/3 (1 per send, no double-fire!)
            for expected_attempt, turn_no in [(1, 4), (2, 5), (3, 6)]:
                r = await http.post(f"{path}/chat", json={"text": f"重试测试第 {turn_no} 轮"})
                assert frames(r.text)[-1][0] == "done"
                sruns = await wait_summary_idle(http, path)
                assert len(sruns) == 1 + expected_attempt
                assert sruns[0]["status"] == "error"
                assert sruns[0]["retry_attempt"] == expected_attempt
                assert sruns[0]["retry_limit"] == 3

            # Turn 7 sent -> ALREADY reached limit 3/3 -> MUST NOT spawn a 4th retry!
            r7 = await http.post(f"{path}/chat", json={"text": "重试测试第 7 轮（超限不再重试）"})
            assert frames(r7.text)[-1][0] == "done"
            sruns_capped = await wait_summary_idle(http, path)
            assert len(sruns_capped) == 4  # 1 initial + 3 auto retries = 4 total
            assert state["summary_attempts"] == 4

            # User raises session summary_auto_retry_limit to 4 AND fixes provider -> Turn 8 retries (4/4) and SUCCEEDS!
            state["fail_summary"] = False
            cur = (await http.get(path)).json()["context"]
            await http.patch(path, json={"context": {**cur, "summary_auto_retry_limit": 4}})
            r8 = await http.post(f"{path}/chat", json={"text": "重试测试第 8 轮（提高上限后恢复）"})
            assert frames(r8.text)[-1][0] == "done"
            sruns_recovered = await wait_summary_idle(http, path)
            assert sruns_recovered[0]["status"] == "done"
            assert sruns_recovered[0]["retry_attempt"] == 4
            chunks = (await http.get(path)).json()["context"]["summary_chunks"]
            assert len(chunks) == 1
            chunk1_id = chunks[0]["id"]

            # Test recompute_chunk failure -> retried on next user send, and blocked when retry_limit=0!
            cur = (await http.get(path)).json()["context"]
            await http.patch(
                path,
                json={"context": {**cur, "auto_summarize": False, "summary_auto_retry_limit": 2}},
            )
            state["fail_summary"] = True
            recomp = (await http.post(f"{path}/context/chunks/{chunk1_id}/recompute")).json()
            assert frames((await http.get(f"{path}/runs/{recomp['id']}/events")).text)[-1][0] == "error"

            # Next user message retries failed recompute_chunk and succeeds once provider is fixed!
            state["fail_summary"] = False
            r9 = await http.post(f"{path}/chat", json={"text": "第 9 轮触发失败重算自动重试"})
            assert frames(r9.text)[-1][0] == "done"
            sruns_recomp = await wait_summary_idle(http, path)
            assert sruns_recomp[0]["status"] == "done"
            assert sruns_recomp[0]["retry_attempt"] == 1
            assert sruns_recomp[0]["retry_limit"] == 2

            # Verify summary_auto_retry_limit=0 disables send-time auto-retry completely
            cur = (await http.get(path)).json()["context"]
            await http.patch(path, json={"context": {**cur, "summary_auto_retry_limit": 0}})
            state["fail_summary"] = True
            recomp2 = (await http.post(f"{path}/context/chunks/{chunk1_id}/recompute")).json()
            assert frames((await http.get(f"{path}/runs/{recomp2['id']}/events")).text)[-1][0] == "error"
            count_before = len(await wait_summary_idle(http, path))
            r10 = await http.post(f"{path}/chat", json={"text": "第 10 轮（上限为 0 不应重试）"})
            assert frames(r10.text)[-1][0] == "done"
            assert len(await wait_summary_idle(http, path)) == count_before

    asyncio.run(scenario())


def test_layered_chunk_all_catch_up_serial_context_progress_cancel_and_midbatch_failure_retry():
    async def scenario():
        recorded_chunk_payloads: list[dict] = []
        state: dict[str, object] = {
            "chunk_seq": 0,
            "pause_on_chunk_seq": None,
            "fail_on_chunk_seq": None,
            "entered_pause": asyncio.Event(),
            "release_pause": asyncio.Event(),
        }

        class BatchCatchUpProvider:
            async def stream(self, **request):
                names = _tool_names(request)
                if "submit_reply" in names:
                    yield tool("submit_reply", {"content": "主对话回复"})
                    return
                state["chunk_seq"] = int(state["chunk_seq"]) + 1
                seq_no = int(state["chunk_seq"])
                assert "max_tokens" not in (request.get("params") or {})
                payload = _summary_tool_payload(request)
                recorded_chunk_payloads.append(payload)
                if state["pause_on_chunk_seq"] == seq_no:
                    state["entered_pause"].set()
                    cancel_evt = request.get("cancel")
                    for _ in range(100):
                        if cancel_evt is not None and cancel_evt.is_set():
                            return
                        if state["release_pause"].is_set():
                            break
                        await asyncio.sleep(0.02)
                if state["fail_on_chunk_seq"] == seq_no:
                    yield Event(type="text", text="故意违反工具协议导致中途失败")
                    return
                yield tool(
                    "submit_chunk_summary",
                    {
                        "title": f"批量卡片#{seq_no}",
                        "summary": f"第 {seq_no} 张阶段卡片内容。",
                    },
                )

        chat.set_provider_factory(lambda *_: BatchCatchUpProvider())

        async def wait_summary_idle(http, path):
            for _ in range(50):
                runs_list = (await http.get(f"{path}/runs")).json()["items"]
                active = [r for r in runs_list if r["kind"] == "summary" and r["status"] in ("preparing", "running", "stopping")]
                if not active:
                    return [r for r in runs_list if r["kind"] == "summary"]
                await asyncio.sleep(0.05)
            raise AssertionError("summary run did not settle")

        async with client() as http:
            session = await setup(http)
            path = f"/api/sessions/{session['id']}"
            cur = (await http.get(path)).json()["context"]
            await http.patch(
                path,
                json={
                    "context": {
                        **cur,
                        "summary_mode": "layered",
                        "auto_summarize": False,
                        "summary_chunk_turns": 2,
                        "summary_keep_turns": 1,
                        "summary_context_chunks": 1,
                    }
                },
            )

            # 1) Create 8 turns -> 7 uncovered before kept Turn 8 -> floor(7 / 2) = 3 full chunks
            for idx in range(1, 9):
                r = await http.post(f"{path}/chat", json={"text": f"补齐批次测试第 {idx} 轮"})
                assert frames(r.text)[-1][0] == "done"

            run_all = (await http.post(f"{path}/context/summarize", json={"action": "chunk_all", "keep_turns": 1})).json()
            ev_all = frames((await http.get(f"{path}/runs/{run_all['id']}/events")).text)
            assert ev_all[-1][0] == "done"
            assert ev_all[-1][1]["batch_done"] == 3
            assert ev_all[-1][1]["batch_total"] == 3
            progress_events = [data for name, data in ev_all if name == "summary_progress"]
            assert [(p["batch_done"], p["batch_total"]) for p in progress_events] == [(1, 3), (2, 3), (3, 3)]

            # Verify RunOut exposes batch_done/batch_total and 3 chunks persisted (Turn 7 left raw < chunk_turns)
            sruns = (await http.get(f"{path}/runs")).json()["items"]
            this_run = next(r for r in sruns if r["id"] == run_all["id"])
            assert this_run["batch_done"] == 3
            assert this_run["batch_total"] == 3
            chunks = (await http.get(path)).json()["context"]["summary_chunks"]
            assert len(chunks) == 3
            assert [c["title"] for c in chunks] == ["批量卡片#1", "批量卡片#2", "批量卡片#3"]

            # Serial adjacent context window (summary_context_chunks=1):
            assert "reference_only" not in recorded_chunk_payloads[0]
            assert [c["title"] for c in recorded_chunk_payloads[1]["reference_only"]["adjacent_chunks"]] == ["批量卡片#1"]
            assert [c["title"] for c in recorded_chunk_payloads[2]["reference_only"]["adjacent_chunks"]] == ["批量卡片#2"]

            # 2) Cancel mid-batch: add 4 more turns (Turns 9..12 -> Turns 7..11 uncovered = 5 -> 2 full chunks)
            for idx in range(9, 13):
                r = await http.post(f"{path}/chat", json={"text": f"中途停止测试第 {idx} 轮"})
                assert frames(r.text)[-1][0] == "done"

            state["pause_on_chunk_seq"] = 5  # Chunk #4 succeeds, Chunk #5 pauses until stopped
            run_cancel = (await http.post(f"{path}/context/summarize", json={"action": "chunk_all", "keep_turns": 1})).json()
            await asyncio.wait_for(state["entered_pause"].wait(), timeout=3.0)
            running_list = (await http.get(f"{path}/runs")).json()["items"]
            running_item = next(r for r in running_list if r["id"] == run_cancel["id"])
            assert running_item["batch_done"] == 1
            assert running_item["batch_total"] == 2
            stop_res = (await http.post(f"{path}/context/summarize/stop")).json()
            assert stop_res["cancelling"] is True
            ev_cancel = frames((await http.get(f"{path}/runs/{run_cancel['id']}/events")).text)
            assert ev_cancel[-1][0] == "done" and ev_cancel[-1][1]["cancelled"] is True
            chunks_after_stop = (await http.get(path)).json()["context"]["summary_chunks"]
            assert len(chunks_after_stop) == 4  # Chunk #4 persisted; Chunk #5 aborted cleanly

            # 3) Mid-batch failure preserves completed chunk AND send-time auto-retry picks up the failed slice!
            state["pause_on_chunk_seq"] = None
            for idx in range(13, 15):
                r = await http.post(f"{path}/chat", json={"text": f"中途失败续传测试第 {idx} 轮"})
                assert frames(r.text)[-1][0] == "done"
            # Turns 9..13 uncovered = 5 -> 2 full chunks (seq 6 succeeds, seq 7 fails strictly)
            state["fail_on_chunk_seq"] = int(state["chunk_seq"]) + 2
            run_fail = (await http.post(f"{path}/context/summarize", json={"action": "chunk_all", "keep_turns": 1})).json()
            ev_fail = frames((await http.get(f"{path}/runs/{run_fail['id']}/events")).text)
            assert ev_fail[-1][0] == "error" and ev_fail[-1][1]["code"] == "summary_protocol"
            chunks_after_fail = (await http.get(path)).json()["context"]["summary_chunks"]
            assert len(chunks_after_fail) == 5  # First chunk of batch persisted

            # Provider fixed -> next user message auto-retries the exact failed slice and succeeds!
            state["fail_on_chunk_seq"] = None
            r15 = await http.post(f"{path}/chat", json={"text": "第 15 轮自动接续重试失败分片"})
            assert frames(r15.text)[-1][0] == "done"
            settled = await wait_summary_idle(http, path)
            assert settled[0]["status"] == "done"
            assert settled[0]["retry_attempt"] == 1
            chunks_final = (await http.get(path)).json()["context"]["summary_chunks"]
            assert len(chunks_final) == 6

    asyncio.run(scenario())
