"""Comprehensive integration tests for PrismTale V2 Milestone C capabilities."""
from __future__ import annotations

import asyncio
import io
import json
import sqlite3
import struct
import zipfile
import zlib

import pytest
from cryptography.fernet import Fernet
from prompt_engine import Fragment, Layer, Pipeline

from app.db import session as dbsession, store
from app.providers.base import Event
from app.security import crypto
from app.services import chat
from chat_fakes import client, frames


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_DB", str(tmp_path / "v2_c.db"))
    monkeypatch.setenv("APP_SECRET", Fernet.generate_key().decode())
    monkeypatch.delenv("APP_AUTH_PASSWORD", raising=False)
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()
    crypto.reset_cache()


def _minimal_png() -> bytes:
    def chunk(kind: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(kind + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)
    idat = zlib.compress(b"\x00\x33\x66\x99\xff")
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def test_continue_impersonate_exclude_floor_and_hot_swap_materials():
    async def scenario():
        pipeline = Pipeline(
            id="c1_demo",
            name="C1 Demo",
            protocol="classic_chat",
            stream=True,
            layers=[
                Layer(
                    id="main",
                    name="Main",
                    collapse="never",
                    fragments=[
                        Fragment(id="u_prof", name="User", role="system", fill_field="user_profile", order=0),
                        Fragment(id="ctx", name="Ctx", role="system", fill_field="conversation_context", order=1),
                    ],
                ),
            ],
        )
        async with dbsession.connected() as conn:
            p_row = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="c1", version=1)

        seen_calls = []
        replies = iter([
            "雨点落在了石阶上，",
            "石阶上，他缓步推开了木门。",
            "（代写）我点点头，接过手提灯。",
            "第二轮正式回复。",
        ])

        class FakeSeq:
            async def stream(self, *, model, messages, cancel=None, tools=None, tool_choice=None, params=None, stream=True):
                seen_calls.append(messages)
                yield Event(type="text", text=next(replies))

        chat.set_provider_factory(lambda *_: FakeSeq())

        async with client() as http:
            u1 = (await http.post("/api/characters", json={"name": "旧人设林风", "content": "旧设定", "kind": "character"})).json()
            u2 = (await http.post("/api/characters", json={"name": "新人设青禾", "content": "新设定：剑客", "kind": "character"})).json()
            prov = (await http.post("/api/providers", json={
                "name": "p1", "kind": "openai", "base_url": "https://example.test/v1", "api_key": "sk-1",
            })).json()
            sess = (await http.post("/api/sessions", json={
                "provider_id": prov["id"],
                "model": "gpt-c1",
                "preset_id": p_row["id"],
                "protocol": "classic_chat",
                "user_card_id": u1["id"],
            })).json()
            assert sess["user_name"] == "旧人设林风"

            # Turn 1
            r1 = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "推开门看看"})
            assert frames(r1.text)[-1][0] == "done"
            msgs1 = (await http.get(f"/api/sessions/{sess['id']}/messages")).json()["items"]
            u_msg = next(m for m in msgs1 if m["role"] == "user")
            a_msg1 = next(m for m in msgs1 if m["role"] == "assistant")
            assert a_msg1["content"] == "雨点落在了石阶上，"

            # Continue -> creates version 2 seamlessly deduplicating overlap "石阶上，"
            rc = await http.post(f"/api/sessions/{sess['id']}/continue", json={"message_id": a_msg1["id"]})
            assert frames(rc.text)[-1][0] == "done"
            msgs2 = (await http.get(f"/api/sessions/{sess['id']}/messages")).json()["items"]
            a_versions = [m for m in msgs2 if m["role"] == "assistant"]
            assert len(a_versions) == 2
            selected_v = next(m for m in a_versions if m["selected"])
            assert selected_v["content"] == "雨点落在了石阶上，他缓步推开了木门。"

            # Impersonate -> drafts user reply without mutating messages table
            imp = (await http.post(f"/api/sessions/{sess['id']}/impersonate", json={"instruction": "语气谨慎"})).json()
            assert "手提灯" in imp["content"]
            msgs_after_imp = (await http.get(f"/api/sessions/{sess['id']}/messages")).json()["items"]
            assert len(msgs_after_imp) == len(msgs2)

            # Hot-swap user persona mid-session
            swapped = (await http.put(f"/api/sessions/{sess['id']}/materials", json={"user_card_id": u2["id"]})).json()
            assert swapped["user_card_id"] == u2["id"]
            assert swapped["user_name"] == "新人设青禾"

            # Hide Turn 1 (excluded=True) -> Turn 2 does NOT send Turn 1 to model, DOES send new user persona
            patched = (await http.patch(f"/api/sessions/{sess['id']}/messages/{u_msg['id']}", json={"excluded": True})).json()
            assert patched["excluded"] is True
            r2 = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "继续前进"})
            assert frames(r2.text)[-1][0] == "done"
            sent_t2 = "\n".join(m["content"] for m in seen_calls[-1])
            assert "推开门看看" not in sent_t2
            assert "雨点落在了石阶上" not in sent_t2
            assert "新人设青禾" in sent_t2

    asyncio.run(scenario())


def test_session_variables_conditional_templates_update_variable_and_sl_rollback():
    async def scenario():
        seen_calls = []
        replies = iter([
            "激战过后。<UpdateVariable>_.add('stat_data.hp', -30); _.set('stat_data.location', '星塔');</UpdateVariable>",
            "再次受伤。<UpdateVariable>_.add('stat_data.hp', -30);</UpdateVariable>",
        ])

        class FakeClassic:
            async def stream(self, *, model, messages, cancel=None, tools=None, tool_choice=None, params=None, stream=True):
                seen_calls.append(messages)
                yield Event(type="text", text=next(replies))

        chat.set_provider_factory(lambda *_: FakeClassic())

        async with client() as http:
            await http.post("/api/lorebooks", json={
                "name": "MVU状态世界书",
                "scope": "global",
                "entries": [{
                    "comment": "动态好感分支",
                    "constant": True,
                    "position": 0,
                    "content": "<% if (stat_data.affection >= 80) { %>深情羁绊（HP={{getvar::stat_data.hp}}）<% } else { %>普通关系<% } %>",
                }],
            })
            prov = (await http.post("/api/providers", json={
                "name": "p_var", "kind": "openai", "base_url": "https://example.test/v1", "api_key": "sk-v",
            })).json()
            sess = (await http.post("/api/sessions", json={
                "provider_id": prov["id"],
                "model": "gpt-var",
                "protocol": "classic_chat",
            })).json()

            # Seed initial variables
            put_v = (await http.put(f"/api/sessions/{sess['id']}/variables", json={
                "variables": {"stat_data": {"hp": 100, "affection": 85}},
            })).json()
            assert put_v["variables"]["stat_data"]["hp"] == 100

            # Turn 1 -> template evaluates HP=100, UpdateVariable changes HP -> 70, location -> 星塔
            r1 = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "出发"})
            ev1 = frames(r1.text)
            assert ev1[-1][0] == "done"
            log1_id = next(d["log_id"] for n, d in ev1 if n == "meta")
            msg1_id = ev1[-1][1]["message_id"]
            assert any("深情羁绊（HP=100）" in m["content"] for m in seen_calls[0])

            v_after_1 = (await http.get(f"/api/sessions/{sess['id']}/variables")).json()
            assert v_after_1["variables"]["stat_data"]["hp"] == 70
            assert v_after_1["variables"]["stat_data"]["location"] == "星塔"
            assert any(s["message_id"] == msg1_id for s in v_after_1["snapshots"])

            # Verify Inspector log recorded variable updates
            log1 = (await http.get(f"/api/logs/{log1_id}")).json()
            assert len(log1["assemble_report"]["variables"]["reply_updates"]) == 2

            # Turn 2 -> HP drops to 40
            r2 = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "继续战斗"})
            assert frames(r2.text)[-1][0] == "done"
            assert any("深情羁绊（HP=70）" in m["content"] for m in seen_calls[1])
            v_after_2 = (await http.get(f"/api/sessions/{sess['id']}/variables")).json()
            assert v_after_2["variables"]["stat_data"]["hp"] == 40

            # Branch from Turn 1 -> branched session automatically restores Turn 1's snapshot (HP=70)!
            branched = (await http.post(f"/api/sessions/{sess['id']}/branch", json={"message_id": msg1_id})).json()
            v_branch = (await http.get(f"/api/sessions/{branched['id']}/variables")).json()
            assert v_branch["variables"]["stat_data"]["hp"] == 70

            # SL rollback in original session restores Turn 1's snapshot (HP=70)
            restored = (await http.post(f"/api/sessions/{sess['id']}/variables/restore", json={"message_id": msg1_id})).json()
            assert restored["variables"]["stat_data"]["hp"] == 70

    asyncio.run(scenario())


def test_smart_importer_charx_zipslip_st_jsonl_and_quick_replies():
    async def scenario():
        # 1. Valid CHARX ZIP with card.json (lorebook + regex) & PNG icon
        card_json = {
            "spec": "chara_card_v3",
            "spec_version": "3.0",
            "data": {
                "name": "莉莉丝",
                "description": "红月学者",
                "first_mes": "欢迎来到书库。",
                "alternate_greetings": ["第二段开场白。"],
                "assets": [{"type": "icon", "uri": "embeded://assets/icon/images/main.png", "name": "main", "ext": "png"}],
                "character_book": {
                    "name": "红月书库",
                    "entries": [{"id": 1, "keys": ["红月"], "content": "红月百年一现。", "enabled": True}],
                },
                "extensions": {
                    "regex_scripts": [{
                        "scriptName": "红月美化",
                        "findRegex": "/<hud>(.*?)<\\/hud>/g",
                        "replaceString": "<div class='hud'>$1</div>",
                        "placement": [2],
                        "markdownOnly": True,
                    }]
                },
            },
        }
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("card.json", json.dumps(card_json, ensure_ascii=False))
            zf.writestr("assets/icon/images/main.png", _minimal_png())
        charx_bytes = buf.getvalue()

        # 2. Malicious ZipSlip CHARX
        bad_buf = io.BytesIO()
        with zipfile.ZipFile(bad_buf, "w") as zf:
            zf.writestr("../../evil.txt", "pwn")
            zf.writestr("card.json", json.dumps(card_json))
        bad_charx = bad_buf.getvalue()

        # 3. ST JSONL chat log with swipes
        jsonl_lines = [
            json.dumps({"user_name": "旅人", "character_name": "莉莉丝", "chat_metadata": {}}),
            json.dumps({"name": "莉莉丝", "is_user": False, "mes": "欢迎来到书库。"}),
            json.dumps({"name": "旅人", "is_user": True, "mes": "今天研究什么？"}),
            json.dumps({
                "name": "莉莉丝",
                "is_user": False,
                "mes": "第二版回答：红月轨迹。",
                "swipes": ["第一版回答：星象仪。", "第二版回答：红月轨迹。"],
                "swipe_id": 1,
            }),
        ]
        jsonl_bytes = "\n".join(jsonl_lines).encode("utf-8")

        # 4. ST Quick Replies JSON
        qr_bytes = json.dumps({
            "name": "叙事指令包",
            "qrList": [
                {"label": "放慢节奏", "message": "请放慢当前场景的描写节奏。"},
                {"label": "推进剧情", "message": "自然引入一个新的转折点。"},
            ],
        }, ensure_ascii=False).encode("utf-8")

        async with client() as http:
            # Inspect & commit CHARX
            ins_c = (await http.post("/api/import/inspect?filename=lilith.charx", content=charx_bytes)).json()
            assert ins_c["kind"] == "charx"
            assert ins_c["summary"]["has_avatar"] is True
            assert ins_c["summary"]["worldbook_entries"] == 1
            assert ins_c["summary"]["regex_count"] == 1

            com_c = (await http.post("/api/import/commit?filename=lilith.charx", content=charx_bytes)).json()
            assert com_c["kind"] == "charx"
            assert com_c["details"]["lorebook_entries"] == 1
            assert com_c["details"]["regex_rules_count"] == 1

            # Reject ZipSlip
            bad_res = await http.post("/api/import/inspect?filename=evil.charx", content=bad_charx)
            assert bad_res.status_code == 422

            # Inspect & commit ST JSONL
            ins_j = (await http.post("/api/import/inspect?filename=chat.jsonl", content=jsonl_bytes)).json()
            assert ins_j["kind"] == "st_chat_jsonl"
            assert ins_j["summary"]["turns_count"] == 3
            assert ins_j["summary"]["messages_with_swipes"] == 4

            com_j = (await http.post("/api/import/commit?filename=chat.jsonl", content=jsonl_bytes)).json()
            assert com_j["kind"] == "st_chat_jsonl"
            sess_msgs = (await http.get(f"/api/sessions/{com_j['id']}/messages")).json()["items"]
            assert len(sess_msgs) == 4
            assert any(m["selected"] and "红月轨迹" in m["content"] for m in sess_msgs)
            assert any((not m["selected"]) and "星象仪" in m["content"] for m in sess_msgs)

            # Inspect & commit Quick Replies
            ins_q = (await http.post("/api/import/inspect?filename=qr.json", content=qr_bytes)).json()
            assert ins_q["kind"] == "quick_replies"
            com_q = (await http.post("/api/import/commit?filename=qr.json", content=qr_bytes)).json()
            assert com_q["details"]["imported_count"] == 2
            guidance = (await http.get("/api/materials?kind=guidance")).json()["items"]
            assert len(guidance) == 2

    asyncio.run(scenario())


def test_optional_auth_cookie_bearer_and_online_backup_export(monkeypatch, tmp_path):
    monkeypatch.setenv("APP_AUTH_PASSWORD", "super-secret-pass")

    async def scenario():
        async with client() as http:
            # Health & auth status remain public
            assert (await http.get("/api/health")).status_code == 200
            st0 = (await http.get("/api/auth/status")).json()
            assert st0 == {"auth_enabled": True, "authenticated": False}

            # Protected endpoints reject with 401
            assert (await http.get("/api/sessions")).status_code == 401
            assert (await http.get("/api/backup/info")).status_code == 401

            # Wrong password -> 401
            assert (await http.post("/api/auth/login", json={"password": "wrong"})).status_code == 401

            # Correct password -> sets HttpOnly cookie and returns Bearer token
            login = await http.post("/api/auth/login", json={"password": "super-secret-pass"})
            assert login.status_code == 200
            token = login.json()["token"]
            assert token

            # Cookie works automatically on subsequent requests
            assert (await http.get("/api/sessions")).status_code == 200
            st1 = (await http.get("/api/auth/status")).json()
            assert st1 == {"auth_enabled": True, "authenticated": True}

            # Create a character with avatar so backup contains both DB rows and avatar file
            card = (await http.post("/api/characters", json={"name": "备份角色", "content": "测试数据", "kind": "character"})).json()
            await http.put(f"/api/characters/{card['id']}/avatar", content=_minimal_png(), headers={"Content-Type": "image/png"})

            info = (await http.get("/api/backup/info")).json()
            assert info["schema_version"] >= 21
            assert info["counts"]["characters"] >= 1
            assert info["avatar_files_count"] == 1

            # Export online backup ZIP and verify SQLite snapshot + avatar inside
            exp = await http.get("/api/backup/export")
            assert exp.status_code == 200
            assert exp.headers["content-type"] == "application/zip"
            with zipfile.ZipFile(io.BytesIO(exp.content)) as zf:
                names = zf.namelist()
                assert "app.db" in names
                assert "manifest.json" in names
                assert any(n.startswith("assets/avatars/") for n in names)
                extracted_db = tmp_path / "verify_backup.db"
                extracted_db.write_bytes(zf.read("app.db"))
                conn = sqlite3.connect(str(extracted_db))
                try:
                    cnt = conn.execute("SELECT COUNT(*) FROM character_cards WHERE name='备份角色'").fetchone()[0]
                    assert cnt == 1
                finally:
                    conn.close()

            # Logout clears cookie -> 401 again, while Bearer token header still works
            await http.post("/api/auth/logout")
            assert (await http.get("/api/sessions")).status_code == 401
            assert (await http.get("/api/sessions", headers={"Authorization": f"Bearer {token}"})).status_code == 200
            info_auth = (await http.get("/api/backup/info", headers={"Authorization": f"Bearer {token}"})).json()
            assert info_auth["auth_enabled"] is True
            assert isinstance(info_auth["wal_size_bytes"], int)

    asyncio.run(scenario())


def test_polish_update_variable_stripped_from_history_globalvar_persisted_hotswap_slots_and_jsonl_meta():
    async def scenario():
        seen_calls = []
        replies = iter([
            "第一轮剧情。<UpdateVariable>_.set('stat_data.hp', 55);</UpdateVariable>",
            "第二轮剧情。",
        ])

        class FakeSeq:
            async def stream(self, *, model, messages, cancel=None, tools=None, tool_choice=None, params=None, stream=True):
                seen_calls.append(messages)
                yield Event(type="text", text=next(replies))

        chat.set_provider_factory(lambda *_: FakeSeq())

        async with client() as http:
            # Provider with models in models table (no default_model) to verify JSONL model lookup
            prov = (await http.post("/api/providers", json={
                "name": "p_pol", "kind": "openai", "base_url": "https://example.test/v1", "api_key": "sk-p",
                "models": ["claude-sonnet-4"],
            })).json()
            world = (await http.post("/api/materials", json={
                "name": "蒸汽与星图", "content": "世界观：悬浮齿轮大陆。", "kind": "world_background",
            })).json()
            style = (await http.post("/api/materials", json={
                "name": "冷峻叙事", "content": "文风：短句克制，注重环境细节。", "kind": "writing_style",
            })).json()
            await http.post("/api/lorebooks", json={
                "name": "全局日历",
                "scope": "global",
                "entries": [{
                    "comment": "推进全局天数",
                    "constant": True,
                    "position": 0,
                    "content": "{{setglobalvar::world_day::9}}当前第{{getglobalvar::world_day}}日",
                }],
            })

            # Plain session (no preset): hot-swap world + style -> injected into outgoing prompt!
            sess = (await http.post("/api/sessions", json={
                "provider_id": prov["id"],
                "model": "claude-sonnet-4",
                "protocol": "classic_chat",
            })).json()
            swapped = (await http.put(f"/api/sessions/{sess['id']}/materials", json={
                "world_card_id": world["id"],
                "style_card_id": style["id"],
            })).json()
            assert swapped["world_card_id"] == world["id"]
            assert swapped["style_card_id"] == style["id"]

            r1 = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "出发探索"})
            assert frames(r1.text)[-1][0] == "done"
            sent1 = "\n".join(m["content"] for m in seen_calls[0])
            assert "悬浮齿轮大陆" in sent1
            assert "短句克制" in sent1
            assert "当前第9日" in sent1

            # Verify {{setglobalvar}} persisted to global macros setting
            g_macros = (await http.get("/api/settings/macros")).json()["macros"]
            assert g_macros.get("world_day") == "9"

            # Turn 2: prior <UpdateVariable> block must be stripped from outgoing history!
            r2 = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "继续"})
            assert frames(r2.text)[-1][0] == "done"
            sent2 = "\n".join(m["content"] for m in seen_calls[1])
            assert "第一轮剧情。" in sent2
            assert "<UpdateVariable>" not in sent2
            assert "_.set('stat_data.hp'" not in sent2

            # JSONL import preserves extra.reasoning, chat_metadata.variables, and picks provider model
            jsonl_payload = "\n".join([
                json.dumps({
                    "user_name": "旅人",
                    "character_name": "星见",
                    "chat_metadata": {"variables": {"stat_data": {"gold": 250}}},
                }),
                json.dumps({"name": "旅人", "is_user": True, "mes": "查看钱包"}),
                json.dumps({
                    "name": "星见",
                    "is_user": False,
                    "mes": "你还有 250 金币。",
                    "extra": {"reasoning": "先检查变量 gold=250 再回答。"},
                }),
            ]).encode("utf-8")
            com = (await http.post("/api/import/commit?filename=mvu_chat.jsonl", content=jsonl_payload)).json()
            imported_sess = (await http.get(f"/api/sessions/{com['id']}")).json()
            assert imported_sess["model"] == "claude-sonnet-4"
            imported_vars = (await http.get(f"/api/sessions/{com['id']}/variables")).json()["variables"]
            assert imported_vars["stat_data"]["gold"] == 250
            imported_msgs = (await http.get(f"/api/sessions/{com['id']}/messages")).json()["items"]
            ai_msg = next(m for m in imported_msgs if m["role"] == "assistant")
            assert ai_msg["meta"]["reasoning"] == "先检查变量 gold=250 再回答。"

    asyncio.run(scenario())
