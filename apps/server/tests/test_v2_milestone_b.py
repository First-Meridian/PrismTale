"""Comprehensive integration tests for PrismTale V2 Milestone B capabilities."""
from __future__ import annotations

import asyncio
import base64
import json
import struct
import zlib

import pytest
from cryptography.fernet import Fernet
from prompt_engine import Fragment, Injection, Layer, Pipeline

from app.db import session as dbsession, store
from app.providers.base import Event, ToolCall
from app.security import crypto
from app.services import chat
from chat_fakes import client, frames, setup


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_DB", str(tmp_path / "v2_b.db"))
    monkeypatch.setenv("APP_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()
    crypto.reset_cache()


def _png_chunk(kind: bytes, payload: bytes) -> bytes:
    crc = zlib.crc32(kind + payload) & 0xFFFFFFFF
    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", crc)


def _make_ccv3_png(card_payload: dict) -> bytes:
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)
    idat = zlib.compress(b"\x00\x22\x44\x66\xff")
    encoded = base64.b64encode(json.dumps(card_payload, ensure_ascii=False).encode("utf-8"))
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"tEXt", b"ccv3\x00" + encoded)
        + _png_chunk(b"IEND", b"")
    )


def test_lorebook_crud_st_import_export_and_simulator():
    async def scenario():
        async with client() as http:
            # Create lorebook + entry CRUD
            created = (await http.post("/api/lorebooks", json={
                "name": "艾尔登世界书",
                "description": "地理与势力",
                "scope": "global",
                "config": {"scan_depth": 4, "token_budget": 1000, "recursive_scanning": True},
            })).json()
            lb_id = created["id"]
            assert created["name"] == "艾尔登世界书"

            entry = (await http.post(f"/api/lorebooks/{lb_id}/entries", json={
                "comment": "黄金树",
                "content": "黄金树屹立于交界地中央，散发圣光。",
                "keys": ["黄金树", "交界地"],
                "position": 0,
                "order": 50,
            })).json()
            assert entry["comment"] == "黄金树"

            updated = (await http.patch(f"/api/lorebooks/{lb_id}/entries/{entry['id']}", json={
                "comment": "黄金树（修订）",
                "content": "黄金树屹立于交界地中央，散发圣光。",
                "keys": ["黄金树"],
                "position": 4,
                "depth": 2,
                "order": 30,
            })).json()
            assert updated["depth"] == 2
            assert updated["position"] == 4

            # Simulator endpoint
            sim = (await http.post(f"/api/lorebooks/{lb_id}/test", json={
                "messages": [{"role": "user", "content": "我们去看看黄金树吧"}],
                "current_turn": 1,
                "seed": 7,
            })).json()
            assert len(sim["depth_injections"]) == 1
            assert sim["depth_injections"][0]["depth"] == 2
            assert len(sim["trace"]["activated"]) == 1

            # ST World Info export & re-import round-trip
            exported = (await http.get(f"/api/lorebooks/{lb_id}/export")).json()
            assert exported["name"] == "艾尔登世界书"
            assert isinstance(exported["entries"], dict)

            imported = (await http.post(
                "/api/lorebooks/import",
                params={"name": "副本世界书", "scope": "session"},
                json=exported,
            )).json()
            assert imported["entry_count"] == 1
            assert imported["entries"][0]["position"] == 4
            assert imported["entries"][0]["depth"] == 2

            # Delete entry & lorebook
            assert (await http.delete(f"/api/lorebooks/{lb_id}/entries/{entry['id']}")).status_code == 204
            assert (await http.delete(f"/api/lorebooks/{lb_id}")).status_code == 204

    asyncio.run(scenario())


def test_regex_rules_crud_folder_toggle_st_import_export_and_tester():
    async def scenario():
        async with client() as http:
            st_scripts = [
                {
                    "scriptName": "状态栏美化",
                    "findRegex": "/\\[HP:(\\d+)\\]/g",
                    "replaceString": "<div class=\"hp\">HP {{match}} -> $1</div>",
                    "trimStrings": ["[", "]"],
                    "placement": [2],
                    "disabled": False,
                    "markdownOnly": True,
                    "promptOnly": False,
                    "substituteRegex": 0,
                    "minDepth": 0,
                    "maxDepth": 3,
                },
                {
                    "scriptName": "替换用户称呼",
                    "findRegex": "/{{user}}/g",
                    "replaceString": "旅人",
                    "placement": [1, 2],
                    "disabled": False,
                    "markdownOnly": False,
                    "promptOnly": True,
                    "substituteRegex": 2,
                },
            ]
            imp = (await http.post(
                "/api/regex-rules/import",
                params={"owner_kind": "global", "folder": "核心包"},
                json=st_scripts,
            )).json()
            assert len(imp["items"]) == 2
            rx_ids = [item["id"] for item in imp["items"]]

            # Test live preview endpoint (display channel + trim_strings + {{match}})
            preview = (await http.post("/api/regex-rules/test", json={
                "text": "当前状态 [HP:88]",
                "placement": 2,
                "channel": "display",
                "depth": 0,
                "rule_ids": [rx_ids[0]],
            })).json()
            assert preview["output"] == '当前状态 <div class="hp">HP HP:88 -> 88</div>'

            # Test depth bound exclusion
            deep_preview = (await http.post("/api/regex-rules/test", json={
                "text": "当前状态 [HP:88]",
                "placement": 2,
                "channel": "display",
                "depth": 5,
                "rule_ids": [rx_ids[0]],
            })).json()
            assert deep_preview["output"] == "当前状态 [HP:88]"

            # Test substitute_regex=2 (escaped {{user}})
            sub_preview = (await http.post("/api/regex-rules/test", json={
                "text": "你好 Alice(1)",
                "placement": 1,
                "channel": "prompt",
                "user_name": "Alice(1)",
                "rule_ids": [rx_ids[1]],
            })).json()
            assert sub_preview["output"] == "你好 旅人"

            # Batch folder toggle off -> verify both disabled
            toggled = (await http.put("/api/regex-rules/folder-toggle", json={
                "folder": "核心包",
                "enabled": False,
                "owner_kind": "global",
            })).json()
            assert toggled["updated"] == 2
            listed = (await http.get("/api/regex-rules?owner_kind=global&folder=核心包")).json()["items"]
            assert all(item["disabled"] is True for item in listed)

            # Export ST format
            exported = (await http.get("/api/regex-rules/export?owner_kind=global")).json()
            assert len(exported) == 2
            assert exported[0]["scriptName"] == "状态栏美化"

    asyncio.run(scenario())


def test_character_card_png_auto_unpacks_and_follows_active_toggle():
    async def scenario():
        card_payload = {
            "spec": "chara_card_v3",
            "spec_version": "3.0",
            "data": {
                "name": "艾拉",
                "description": "星塔首席占星师",
                "first_mes": "星辉洒满观测台。",
                "character_book": {
                    "name": "艾拉的星图",
                    "scan_depth": 4,
                    "entries": [
                        {
                            "id": 1,
                            "keys": ["银月"],
                            "content": "【星图秘辛】银月升起时星塔会开启密道。",
                            "enabled": True,
                            "insertion_order": 20,
                            "position": "after_char",
                        }
                    ],
                },
                "extensions": {
                    "regex_scripts": [
                        {
                            "scriptName": "角色敏感词替换",
                            "findRegex": "/SECRET_WORD/g",
                            "replaceString": "[REDACTED]",
                            "placement": [1],
                            "promptOnly": True,
                        },
                        {
                            "scriptName": "角色专属状态栏",
                            "findRegex": "/\\*star\\*/g",
                            "replaceString": "★",
                            "placement": [2],
                            "markdownOnly": True,
                        },
                    ]
                },
            },
        }
        png_bytes = _make_ccv3_png(card_payload)

        seen_calls = []

        class FakeClassic:
            async def stream(self, *, model, messages, cancel=None, tools=None, tool_choice=None, params=None, stream=True):
                seen_calls.append(messages)
                yield Event(type="text", text="我听到了你的声音。")

        chat.set_provider_factory(lambda *_: FakeClassic())

        async with client() as http:
            imp = await http.post(
                "/api/characters/import?filename=elara.png&kind=character",
                content=png_bytes,
                headers={"Content-Type": "image/png"},
            )
            assert imp.status_code == 201
            card = imp.json()
            assert card["has_embedded_worldbook"] is True
            assert card["embedded_regex_count"] == 2
            assert card["linked_lorebook_id"] is not None
            assert card["linked_regex_count"] == 2

            # Verify unpacked lorebook and regex rules exist in library
            char_books = (await http.get(f"/api/lorebooks?scope=character&owner_id={card['id']}")).json()["items"]
            assert len(char_books) == 1
            assert char_books[0]["id"] == card["linked_lorebook_id"]

            char_rules = (await http.get(f"/api/regex-rules?owner_kind=character&owner_id={card['id']}")).json()["items"]
            assert len(char_rules) == 2

            # Create classic_chat session with this character card
            prov = (await http.post("/api/providers", json={
                "name": "p1", "kind": "openai", "base_url": "https://example.test/v1", "api_key": "sk-1",
            })).json()
            sess = (await http.post("/api/sessions", json={
                "provider_id": prov["id"],
                "model": "gpt-test",
                "protocol": "classic_chat",
                "character_ids": [card["id"]],
            })).json()
            assert sess["active_lorebook_count"] == 1
            assert len(sess["display_regex_rules"]) == 1
            assert sess["display_regex_rules"][0]["name"] == "角色专属状态栏"

            # Turn 1: character active -> character lorebook + character prompt regex apply
            res1 = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "今夜银月很亮，暗号 SECRET_WORD"})
            assert frames(res1.text)[-1][0] == "done"
            sent1 = "\n".join(m["content"] for m in seen_calls[0])
            assert "星图秘辛" in sent1
            assert "[REDACTED]" in sent1
            assert "SECRET_WORD" not in sent1

            # Toggle character inactive -> lorebook & character regexes deactivate automatically
            updated_sess = (await http.put(f"/api/sessions/{sess['id']}/characters", json={"active_ids": []})).json()
            assert updated_sess["active_lorebook_count"] == 0
            assert updated_sess["display_regex_rules"] == []

            res2 = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "再次提到银月与 SECRET_WORD"})
            assert frames(res2.text)[-1][0] == "done"
            sent2 = "\n".join(m["content"] for m in seen_calls[1])
            assert "星图秘辛" not in sent2
            assert "SECRET_WORD" in sent2

            # Manual re-unpack endpoint works idempotently with replace_existing=True
            unpack_res = (await http.post(
                f"/api/characters/{card['id']}/unpack",
                json={"replace_existing": True},
            )).json()
            assert unpack_res["lorebook_id"] is not None
            assert unpack_res["lorebook_entries"] == 1
            assert unpack_res["regex_rules_count"] == 2

    asyncio.run(scenario())


def test_lorebook_sticky_cooldown_outlet_placement5_and_inspector_audit():
    async def scenario():
        pipeline = Pipeline(
            id="lore_e2e",
            name="Lore E2E",
            protocol="classic_chat",
            stream=True,
            layers=[
                Layer(
                    id="main",
                    name="Main",
                    collapse="never",
                    fragments=[
                        Fragment(id="wi_b", name="WI Before", role="system", fill_field="world_info_before", order=0),
                        Fragment(id="sys", name="System", role="system", content="状态出口={{outlet::hud}}", order=1),
                        Fragment(id="ctx", name="Context", role="system", fill_field="conversation_context", order=2),
                    ],
                ),
            ],
        )
        async with dbsession.connected() as conn:
            p_row = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="lb", version=1)

        seen_calls = []

        class FakeClassic:
            async def stream(self, *, model, messages, cancel=None, tools=None, tool_choice=None, params=None, stream=True):
                seen_calls.append(messages)
                yield Event(type="text", text="收到。")

        chat.set_provider_factory(lambda *_: FakeClassic())

        async with client() as http:
            # Create global lorebook with constant, sticky+cooldown depth entry, and outlet entry
            lb = (await http.post("/api/lorebooks", json={
                "name": "全局设定",
                "scope": "global",
                "config": {"scan_depth": 2, "token_budget": 2000},
                "entries": [
                    {
                        "comment": "常量背景",
                        "content": "世界纪元：WORLD_TAG",
                        "constant": True,
                        "position": 0,
                        "order": 10,
                    },
                    {
                        "comment": "遗迹机关",
                        "content": "【深度提示】遗迹石门需以火把开启。",
                        "keys": ["遗迹"],
                        "position": 4,
                        "depth": 1,
                        "order": 20,
                        "sticky": 1,
                        "cooldown": 2,
                    },
                    {
                        "comment": "遗迹状态槽",
                        "content": "区域=古老遗迹",
                        "keys": ["遗迹"],
                        "position": 7,
                        "outlet_name": "hud",
                        "order": 30,
                    },
                ],
            })).json()
            assert lb["entry_count"] == 3

            # Placement 5 regex transforms World Info content; Placement 1 max_depth=0 transforms only latest user turn
            await http.post("/api/regex-rules", json={
                "name": "世界书宏替换",
                "find_regex": "/WORLD_TAG/g",
                "replace_string": "星历2099",
                "placement": [5],
                "prompt_only": True,
                "owner_kind": "global",
            })
            await http.post("/api/regex-rules", json={
                "name": "仅最新用户输入",
                "find_regex": "/PING_NOW/g",
                "replace_string": "PONG_NOW",
                "placement": [1],
                "prompt_only": True,
                "min_depth": 0,
                "max_depth": 0,
                "owner_kind": "global",
            })

            sess = await setup(http, preset_id=p_row["id"])

            # Turn 1: mentions 遗迹 + PING_NOW
            r1 = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "探索遗迹 PING_NOW"})
            ev1 = frames(r1.text)
            assert ev1[-1][0] == "done"
            log1_id = next(d["log_id"] for n, d in ev1 if n == "meta")
            sent1 = seen_calls[0]
            assert sent1[0]["content"] == "世界纪元：星历2099"
            assert sent1[1]["content"] == "状态出口=区域=古老遗迹"
            contents1 = [m["content"] for m in sent1]
            assert "【深度提示】遗迹石门需以火把开启。" in contents1
            assert contents1.index("【深度提示】遗迹石门需以火把开启。") < contents1.index("探索遗迹 PONG_NOW")

            # Verify Inspector audit report recorded lorebook trace
            log1 = (await http.get(f"/api/logs/{log1_id}")).json()
            trace1 = log1["assemble_report"]["lorebook"]
            assert len(trace1["activated"]) == 3
            assert any(item["title"] == "遗迹机关" and item["reason"] == "keyword" for item in trace1["activated"])

            # Turn 2: does NOT mention 遗迹 -> sticky=1 keeps 遗迹机关 active!
            # Also Turn 1's PING_NOW is now at depth 2 (> max_depth=0), so it stays PING_NOW in history.
            r2 = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "继续前进"})
            ev2 = frames(r2.text)
            assert ev2[-1][0] == "done"
            log2_id = next(d["log_id"] for n, d in ev2 if n == "meta")
            sent2 = seen_calls[1]
            contents2 = [m["content"] for m in sent2]
            assert "【深度提示】遗迹石门需以火把开启。" in contents2
            assert any("探索遗迹 PING_NOW" in c for c in contents2)
            log2 = (await http.get(f"/api/logs/{log2_id}")).json()
            assert any(item["title"] == "遗迹机关" and item["reason"] == "sticky" for item in log2["assemble_report"]["lorebook"]["activated"])

            # Turn 3: mentions 遗迹 again -> sticky expired after Turn 2, cooldown=2 blocks Turn 3!
            r3 = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "再次观察遗迹"})
            ev3 = frames(r3.text)
            assert ev3[-1][0] == "done"
            log3_id = next(d["log_id"] for n, d in ev3 if n == "meta")
            sent3 = seen_calls[2]
            assert not any("【深度提示】" in m["content"] for m in sent3)
            log3 = (await http.get(f"/api/logs/{log3_id}")).json()
            assert any(item["title"] == "遗迹机关" for item in log3["assemble_report"]["lorebook"]["skipped_by_cooldown"])

            # Session-level lorebook override: disable global lorebook for this session
            put_lb = (await http.put(f"/api/sessions/{sess['id']}/lorebooks", json={
                "items": [{"lorebook_id": lb["id"], "enabled": False, "priority": 0}],
            })).json()
            assert put_lb["items"][0]["session_enabled"] is False
            r4 = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "测试禁用"})
            assert frames(r4.text)[-1][0] == "done"
            sent4 = "\n".join(m["content"] for m in seen_calls[3])
            assert "星历2099" not in sent4

    asyncio.run(scenario())


def test_tool_context_session_lorebook_binding_and_render_preferences():
    async def scenario():
        seen_calls = []

        class FakeTool:
            async def stream(self, *, model, messages, cancel=None, tools=None, tool_choice=None, params=None, stream=True):
                seen_calls.append(messages)
                yield Event(type="tool_call", tool_calls=[
                    ToolCall(id="call_1", name="submit_reply", arguments=json.dumps({"content": "工具模式回复"}))
                ])

        chat.set_provider_factory(lambda *_: FakeTool())

        async with client() as http:
            # Render preferences defaults & update
            prefs = (await http.get("/api/settings/preferences")).json()
            assert prefs["allow_external_media"] is False
            assert prefs["enable_html_render"] is True
            assert prefs["enable_iframe_sandbox"] is True
            assert prefs["iframe_render_depth"] == 4

            updated_prefs = (await http.put("/api/settings/preferences", json={
                "allow_external_media": True,
                "enable_html_render": True,
                "enable_iframe_sandbox": False,
                "iframe_render_depth": 8,
            })).json()
            assert updated_prefs["allow_external_media"] is True
            assert updated_prefs["enable_iframe_sandbox"] is False
            assert updated_prefs["iframe_render_depth"] == 8

            # Session-scoped lorebook bound at session creation in tool_context mode
            session_lb = (await http.post("/api/lorebooks", json={
                "name": "会话私有书",
                "scope": "session",
                "entries": [{
                    "comment": "秘密任务",
                    "content": "【任务档案】代号：棱镜行动。",
                    "keys": ["行动"],
                    "position": 0,
                }],
            })).json()

            prov = (await http.post("/api/providers", json={
                "name": "p_tool", "kind": "openai", "base_url": "https://example.test/v1", "api_key": "sk-2",
            })).json()
            sess = (await http.post("/api/sessions", json={
                "provider_id": prov["id"],
                "model": "gpt-tool",
                "protocol": "tool_context",
                "lorebook_ids": [session_lb["id"]],
            })).json()
            assert sess["active_lorebook_count"] == 1

            r = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "启动行动"})
            assert frames(r.text)[-1][0] == "done"
            sent_text = "\n".join(str(m.get("content") or "") for m in seen_calls[0])
            assert "棱镜行动" in sent_text

    asyncio.run(scenario())


def test_lorebook_identity_macros_history_protection_batch_toggle_and_live_card_export():
    async def scenario():
        pipeline = Pipeline(
            id="polish_check",
            name="Polish Check",
            protocol="classic_chat",
            stream=True,
            layers=[
                Layer(
                    id="main",
                    name="Main",
                    collapse="never",
                    fragments=[
                        Fragment(id="wi", name="WI", role="system", fill_field="world_info_before", order=0),
                        Fragment(id="u_prof", name="User", role="system", fill_field="user_profile", order=1),
                        Fragment(id="c_prof", name="Char", role="system", fill_field="character_profiles", order=2),
                        Fragment(id="sys", name="Sys", role="system", content="出口={{outlet::badge}}", order=3),
                        Fragment(id="ctx", name="Ctx", role="system", fill_field="conversation_context", order=4),
                    ],
                ),
            ],
        )
        async with dbsession.connected() as conn:
            p_row = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="pol", version=1)

        seen_calls = []

        class FakeClassic:
            async def stream(self, *, model, messages, cancel=None, tools=None, tool_choice=None, params=None, stream=True):
                seen_calls.append(messages)
                yield Event(type="text", text="收到。")

        chat.set_provider_factory(lambda *_: FakeClassic())

        async with client() as http:
            user_card = (await http.post("/api/characters", json={
                "name": "旅人林风",
                "content": "来自北方的旅人",
                "kind": "character",
            })).json()
            char_card = (await http.post("/api/characters", json={
                "name": "星见艾拉",
                "content": "星塔占星师",
                "kind": "character",
            })).json()

            # Character-scoped lorebook using {{char}} and {{user}} in BOTH keys and content
            char_lb = (await http.post("/api/lorebooks", json={
                "name": "艾拉的秘密",
                "scope": "character",
                "owner_id": char_card["id"],
                "entries": [
                    {
                        "comment": "誓言条目",
                        "keys": ["{{char}}的誓言"],
                        "content": "{{char}}曾对{{user}}立下星辉誓言。",
                        "position": 0,
                    },
                    {
                        "comment": "徽章出口",
                        "keys": ["星辉"],
                        "content": "徽章={{char}}×{{user}}",
                        "position": 7,
                        "outlet_name": "badge",
                    },
                ],
            })).json()

            # Character-scoped prompt regex for context/messages parity & live export check
            await http.post("/api/regex-rules", json={
                "name": "角色导出正则",
                "find_regex": "/OLD_CODE/g",
                "replace_string": "NEW_CODE",
                "placement": [1],
                "prompt_only": True,
                "owner_kind": "character",
                "owner_id": char_card["id"],
            })

            prov = (await http.post("/api/providers", json={
                "name": "p_pol", "kind": "openai", "base_url": "https://example.test/v1", "api_key": "sk-pol",
            })).json()
            sess = (await http.post("/api/sessions", json={
                "provider_id": prov["id"],
                "model": "gpt-pol",
                "preset_id": p_row["id"],
                "protocol": "classic_chat",
                "user_card_id": user_card["id"],
                "character_ids": [char_card["id"]],
            })).json()
            assert sess["user_name"] == "旅人林风"

            # User message includes literal macro tokens + {{char}} keyword + regex trigger
            res = await http.post(
                f"/api/sessions/{sess['id']}/chat",
                json={"text": "我想听星见艾拉的誓言，原文保留 {{outlet::badge}} 与 OLD_CODE"},
            )
            assert frames(res.text)[-1][0] == "done"
            sent = seen_calls[0]
            # 1. Lorebook key {{char}} matched and content expanded {{char}} & {{user}}
            assert any(m["content"] == "星见艾拉曾对旅人林风立下星辉誓言。" for m in sent)
            # 2. Recursive hit on "星辉" expanded outlet in system message
            assert any(m["content"] == "出口=徽章=星见艾拉×旅人林风" for m in sent)
            # 3. User message in history kept literal {{outlet::badge}} unexpanded, while prompt regex rewrote OLD_CODE
            user_msg = next(m for m in sent if m["role"] == "user")
            assert "{{outlet::badge}}" in user_msg["content"]
            assert "NEW_CODE" in user_msg["content"]
            assert "OLD_CODE" not in user_msg["content"]

            # 4. GET /context/messages matches multi-scope prompt regex parity
            ctx_resp = (await http.get(f"/api/sessions/{sess['id']}/context/messages")).json()
            assert any("NEW_CODE" in m["content"] and "OLD_CODE" not in m["content"] for m in ctx_resp["messages"])

            # 5. Batch toggle lorebook entries works
            bt = (await http.put(f"/api/lorebooks/{char_lb['id']}/entries/batch-toggle", json={"enabled": False})).json()
            assert bt["updated"] == 2
            lb_after = (await http.get(f"/api/lorebooks/{char_lb['id']}")).json()
            assert lb_after["enabled_entry_count"] == 0

            # 6. Live character export packs latest edited linked lorebook & regex rules
            exported_json = (await http.get(f"/api/characters/{char_card['id']}/export?format=json")).json()
            assert exported_json["data"]["character_book"]["name"] == "艾拉的秘密"
            assert len(exported_json["data"]["character_book"]["entries"]) == 2
            assert len(exported_json["data"]["extensions"]["regex_scripts"]) == 1
            assert exported_json["data"]["extensions"]["regex_scripts"][0]["scriptName"] == "角色导出正则"

    asyncio.run(scenario())
