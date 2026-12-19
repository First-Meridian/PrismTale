"""Comprehensive tests for PrismTale V2 Milestone A capabilities."""
from __future__ import annotations

import asyncio
import base64
import json
import struct
import zlib

import httpx
import pytest
from cryptography.fernet import Fernet
from prompt_engine import Fragment, Injection, Layer, Pipeline

from app.db import session as dbsession, store
from app.providers.anthropic import AnthropicProvider
from app.providers.base import Event, make_http_client
from app.providers.gemini import GeminiProvider
from app.providers.openai import OpenAIProvider
from app.security import crypto
from app.services import chat, runs
from chat_fakes import client, frames, setup


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_DB", str(tmp_path / "v2_a.db"))
    monkeypatch.setenv("APP_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()
    crypto.reset_cache()


def _png_chunk(kind: bytes, payload: bytes) -> bytes:
    crc = zlib.crc32(kind + payload) & 0xFFFFFFFF
    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", crc)


def _minimal_png_with_chunks(extra_chunks: list[tuple[bytes, bytes]]) -> bytes:
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)
    idat = zlib.compress(b"\x00\x11\x22\x33\xff")
    parts = [b"\x89PNG\r\n\x1a\n", _png_chunk(b"IHDR", ihdr), _png_chunk(b"IDAT", idat)]
    for kind, payload in extra_chunks:
        parts.append(_png_chunk(kind, payload))
    parts.append(_png_chunk(b"IEND", b""))
    return b"".join(parts)


def _mock_client(handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def test_classic_chat_streaming_prefill_depth_and_dynamic_macro():
    async def scenario():
        pipeline = Pipeline(
            id="classic_demo",
            name="Classic Demo",
            protocol="classic_chat",
            stream=True,
            prefill={"enabled": True, "role": "assistant", "text": "【旁白】"},
            layers=[
                Layer(
                    id="sys",
                    name="System",
                    collapse="never",
                    fragments=[
                        Fragment(id="f_sys", name="Sys", role="system", content="系统设定：最新用户输入={{lastUserMessage}}", order=0),
                        Fragment(id="f_ctx", name="Ctx", role="system", fill_field="conversation_context", order=1),
                    ],
                ),
                Layer(
                    id="depths",
                    name="Depths",
                    collapse="never",
                    fragments=[
                        Fragment(id="d_late", name="Late", role="system", content="DEPTH_ORDER_20",
                                 injection=Injection(mode="depth", depth=1, order=20), order=2),
                        Fragment(id="d_early", name="Early", role="system", content="DEPTH_ORDER_5",
                                 injection=Injection(mode="depth", depth=1, order=5), order=3),
                    ],
                ),
            ],
        )
        async with dbsession.connected() as conn:
            p_row = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="cls", version=1)

        seen_calls = []

        class FakeClassic:
            async def stream(self, *, model, messages, cancel=None, tools=None, tool_choice=None, params=None, stream=True):
                seen_calls.append({"messages": messages, "tools": tools, "tool_choice": tool_choice, "params": params, "stream": stream})
                yield Event(type="reasoning", text="先思考一下剧情走向。")
                await asyncio.sleep(0.15)
                yield Event(type="text", text="风起于青萍之末。")
                yield Event(type="usage", usage={"input_tokens": 12, "output_tokens": 8})

        chat.set_provider_factory(lambda *_: FakeClassic())
        async with client() as http:
            sess = await setup(http, preset_id=p_row["id"])
            assert sess["protocol"] == "classic_chat"
            assert sess["stream"] is True

            res = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "推开木门"})
            evts = frames(res.text)
            assert any(name == "reasoning_preview" and "思考" in data["text"] for name, data in evts)
            assert evts[-1][0] == "done"

            msgs = (await http.get(f"/api/sessions/{sess['id']}/messages")).json()["items"]
            assistant_msg = next(m for m in msgs if m["role"] == "assistant")
            assert assistant_msg["content"] == "【旁白】风起于青萍之末。"
            assert assistant_msg["meta"]["reasoning"] == "先思考一下剧情走向。"

            call = seen_calls[0]
            assert call["tools"] is None and call["tool_choice"] is None
            assert call["stream"] is True
            sent = call["messages"]
            assert sent[0]["content"] == "系统设定：最新用户输入=推开木门"
            contents = [m["content"] for m in sent]
            assert contents.index("DEPTH_ORDER_5") < contents.index("DEPTH_ORDER_20") < contents.index("推开木门")
            assert sent[-1] == {"role": "assistant", "content": "【旁白】"}

    asyncio.run(scenario())


def test_classic_chat_non_streaming_and_extended_sampling_openai():
    async def scenario():
        seen = {}

        def handler(request: httpx.Request) -> httpx.Response:
            seen["body"] = json.loads(request.content)
            seen["headers"] = dict(request.headers)
            return httpx.Response(200, json={
                "choices": [{
                    "message": {
                        "role": "assistant",
                        "reasoning_content": "逐步推导结果。",
                        "content": "非流式完整回复。",
                    }
                }],
                "usage": {"prompt_tokens": 20, "completion_tokens": 10},
            })

        chat.set_provider_factory(
            lambda row, key: OpenAIProvider(
                key,
                base_url=row["base_url"],
                headers=json.loads(row.get("headers_json") or "{}"),
                client=_mock_client(handler),
            )
        )
        async with client() as http:
            prov = (await http.post("/api/providers", json={
                "name": "custom-oai",
                "kind": "openai",
                "base_url": "https://example.test/v1",
                "api_key": "sk-test",
                "headers": {"X-Custom-Tenant": "prism"},
                "proxy_url": "http://127.0.0.1:7890",
                "use_system_proxy": False,
                "models": ["gpt-test"],
            })).json()
            assert prov["headers"] == {"X-Custom-Tenant": "prism"}
            assert prov["proxy_url"] == "http://127.0.0.1:7890"
            assert prov["use_system_proxy"] is False

            bad_proxy = await http.post("/api/providers", json={
                "name": "bad",
                "kind": "openai",
                "proxy_url": "ftp://127.0.0.1:21",
            })
            assert bad_proxy.status_code == 422

            sess = (await http.post("/api/sessions", json={
                "provider_id": prov["id"],
                "model": "gpt-test",
                "protocol": "classic_chat",
                "stream": False,
            })).json()
            assert sess["protocol"] == "classic_chat"
            assert sess["stream"] is False

            patched = (await http.patch(f"/api/sessions/{sess['id']}", json={
                "sampling": {
                    "temperature": 0.65,
                    "top_k": 40,
                    "min_p": 0.05,
                    "frequency_penalty": 0.2,
                    "presence_penalty": 0.1,
                    "repetition_penalty": 1.05,
                    "stop": ["END"],
                    "reasoning_effort": "medium",
                },
            })).json()
            assert patched["sampling"]["min_p"] == 0.05
            assert patched["sampling"]["reasoning_effort"] == "medium"

            res = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "测试非流式"})
            evts = frames(res.text)
            assert evts[-1][0] == "done"
            assert seen["body"]["stream"] is False
            assert seen["body"]["min_p"] == 0.05
            assert seen["body"]["top_k"] == 40
            assert seen["body"]["repetition_penalty"] == 1.05
            assert seen["body"]["stop"] == ["END"]
            assert seen["body"]["reasoning_effort"] == "medium"
            assert seen["headers"].get("x-custom-tenant") == "prism"

            msgs = (await http.get(f"/api/sessions/{sess['id']}/messages")).json()["items"]
            reply = next(m for m in msgs if m["role"] == "assistant")
            assert reply["content"] == "非流式完整回复。"
            assert reply["meta"]["reasoning"] == "逐步推导结果。"

    asyncio.run(scenario())


def test_anthropic_stop_sequences_thinking_and_non_streaming():
    async def scenario():
        seen = {}

        def handler(request: httpx.Request) -> httpx.Response:
            seen["body"] = json.loads(request.content)
            return httpx.Response(200, json={
                "content": [
                    {"type": "thinking", "thinking": "Claude 内部思考"},
                    {"type": "text", "text": "最终回答"},
                ],
                "usage": {"input_tokens": 30, "output_tokens": 12, "cache_read_input_tokens": 15},
            })

        provider = AnthropicProvider("sk-ant", base_url="https://api.anthropic.test/v1", client=_mock_client(handler))
        events = [
            ev async for ev in provider.stream(
                model="claude-3-7-sonnet",
                messages=[{"role": "system", "content": "sys"}, {"role": "user", "content": "hi"}],
                params={"stop": ["STOP_NOW"], "thinking_budget": 1024},
                stream=False,
            )
        ]
        assert seen["body"]["stream"] is False
        assert seen["body"]["stop_sequences"] == ["STOP_NOW"]
        assert "stop" not in seen["body"]
        assert seen["body"]["thinking"] == {"type": "enabled", "budget_tokens": 1024}
        assert any(e.type == "reasoning" and e.text == "Claude 内部思考" for e in events)
        assert any(e.type == "text" and e.text == "最终回答" for e in events)
        usage_evt = next(e for e in events if e.type == "usage")
        assert usage_evt.usage["cached_tokens"] == 15

    asyncio.run(scenario())


def test_gemini_native_tools_thought_and_non_streaming():
    async def scenario():
        seen = {}

        def handler(request: httpx.Request) -> httpx.Response:
            seen["url"] = str(request.url)
            seen["body"] = json.loads(request.content)
            return httpx.Response(200, json={
                "candidates": [{
                    "content": {
                        "parts": [
                            {"text": "Gemini 思维链", "thought": True},
                            {"functionCall": {"name": "submit_reply", "args": {"content": "工具回复"}}},
                        ]
                    }
                }],
                "usageMetadata": {
                    "promptTokenCount": 40,
                    "candidatesTokenCount": 18,
                    "cachedContentTokenCount": 10,
                    "thoughtsTokenCount": 7,
                },
            })

        provider = GeminiProvider("gk-test", base_url="https://gemini.test/v1beta", client=_mock_client(handler))
        tools = [{
            "type": "function",
            "function": {
                "name": "submit_reply",
                "description": "submit",
                "parameters": {
                    "type": "object",
                    "properties": {"content": {"type": "string"}},
                    "required": ["content"],
                    "additionalProperties": False,
                },
            },
        }]
        events = [
            ev async for ev in provider.stream(
                model="gemini-2.5-pro",
                messages=[{"role": "system", "content": "sys"}, {"role": "user", "content": "hi"}],
                tools=tools,
                tool_choice={"type": "function", "function": {"name": "submit_reply"}},
                params={"stop": "END_MARK", "thinking_budget": 512},
                stream=False,
            )
        ]
        assert ":generateContent" in seen["url"] and ":streamGenerateContent" not in seen["url"]
        decls = seen["body"]["tools"][0]["functionDeclarations"]
        assert decls[0]["name"] == "submit_reply"
        assert "additionalProperties" not in decls[0]["parameters"]
        assert seen["body"]["toolConfig"]["functionCallingConfig"]["allowedFunctionNames"] == ["submit_reply"]
        assert seen["body"]["generationConfig"]["stopSequences"] == ["END_MARK"]
        assert seen["body"]["generationConfig"]["thinkingConfig"] == {"thinkingBudget": 512, "includeThoughts": True}
        assert any(e.type == "reasoning" and e.text == "Gemini 思维链" for e in events)
        assert any(e.type == "tool_call" and e.tool_calls and e.tool_calls[0].name == "submit_reply" for e in events)
        usage_evt = next(e for e in events if e.type == "usage")
        assert usage_evt.usage["cached_tokens"] == 10
        assert usage_evt.usage["reasoning_tokens"] == 7

    asyncio.run(scenario())


def test_http_client_defaults_trust_env_false():
    c = make_http_client(timeout=30.0)
    assert c._trust_env is False
    asyncio.run(c.aclose())


def test_lenient_vs_strict_macro_freeze_mode():
    async def scenario():
        lenient_pipe = Pipeline(
            id="lenient_p",
            name="Lenient",
            macro_mode="lenient",
            layers=[Layer(id="l1", name="L1", fragments=[Fragment(id="f1", name="F1", content="Hello {{unknown_var}}!")])],
        )
        strict_pipe = Pipeline(
            id="strict_p",
            name="Strict",
            macro_mode="strict",
            layers=[Layer(id="l1", name="L1", fragments=[Fragment(id="f1", name="F1", content="Hello {{unknown_var}}!")])],
        )
        async with dbsession.connected() as conn:
            p_len = await store.insert_preset(conn, name="Lenient", spec_json=lenient_pipe.to_json(), lineage_id="len", version=1)
            p_str = await store.insert_preset(conn, name="Strict", spec_json=strict_pipe.to_json(), lineage_id="str", version=1)

        async with client() as http:
            base = await setup(http)
            ok = await http.post("/api/sessions", json={
                "provider_id": base["provider_id"],
                "model": "m",
                "preset_id": p_len["id"],
            })
            assert ok.status_code == 201, ok.text
            body = ok.json()
            assert body["frozen_preset"]["warnings"]
            assert "{{unknown_var}}" in body["frozen_preset"]["warnings"][0]

            blocked = await http.post("/api/sessions", json={
                "provider_id": base["provider_id"],
                "model": "m",
                "preset_id": p_str["id"],
            })
            assert blocked.status_code == 422

    asyncio.run(scenario())


def test_structured_card_png_itxt_ztxt_avatar_export_and_st_slots():
    async def scenario():
        v2_payload = {
            "spec": "chara_card_v2",
            "data": {"name": "旧版名称", "description": "旧描述"},
        }
        v3_payload = {
            "spec": "chara_card_v3",
            "spec_version": "3.0",
            "data": {
                "name": "白露",
                "description": "{{char}} 是雾港的钟表匠，认识 {{user}}。",
                "personality": "冷静、敏锐",
                "scenario": "雨夜的钟楼工坊",
                "mes_example": "<START>\n{{user}}: 你好\n{{char}}: 欢迎。",
                "first_mes": "雨点敲打窗棂，{{char}} 抬起眼看向 {{user}}。",
                "alternate_greetings": ["清晨的雾港，{{char}} 正在调试怀表，对 {{user}} 点了点头。"],
                "system_prompt": "保持克制文风。",
                "post_history_instructions": "注意时间线索。",
                "creator": "PrismTester",
                "creator_notes": "测试卡片说明",
                "character_version": "1.2",
                "tags": ["奇幻", "蒸汽"],
                "extensions": {"regex_scripts": [{"scriptName": "strip_ooc", "findRegex": "/\\[OOC\\]/g", "replaceString": ""}]},
                "character_book": {"name": "雾港档案", "entries": [{"keys": ["钟楼"], "content": "雾港最高的建筑。"}]},
            },
        }
        ztxt_chara = b"chara\x00\x00" + zlib.compress(base64.b64encode(json.dumps(v2_payload).encode()))
        itxt_ccv3 = (
            b"ccv3\x00\x01\x00\x00\x00"
            + zlib.compress(base64.b64encode(json.dumps(v3_payload, ensure_ascii=False).encode("utf-8")))
        )
        png_bytes = _minimal_png_with_chunks([(b"zTXt", ztxt_chara), (b"iTXt", itxt_ccv3)])

        async with client() as http:
            imp = await http.post("/api/characters/import?filename=bailu.png", content=png_bytes)
            assert imp.status_code == 201, imp.text
            card = imp.json()
            assert card["name"] == "白露"
            assert card["card_spec"] == "chara_card_v3"
            assert card["has_embedded_worldbook"] is True
            assert card["embedded_regex_count"] == 1
            assert len(card["greetings"]) == 2
            assert card["avatar_url"] == f"/api/assets/avatars/{card['id']}"

            av = await http.get(card["avatar_url"])
            assert av.status_code == 200 and av.headers["content-type"].startswith("image/png")

            # Export CCv3 JSON & PNG and re-import PNG to verify lossless round-trip
            exp_json = await http.get(f"/api/characters/{card['id']}/export?format=json")
            assert exp_json.status_code == 200
            assert exp_json.json()["spec"] == "chara_card_v3"
            assert exp_json.json()["data"]["character_book"]["name"] == "雾港档案"

            exp_png = await http.get(f"/api/characters/{card['id']}/export?format=png")
            assert exp_png.status_code == 200 and exp_png.content.startswith(b"\x89PNG\r\n\x1a\n")
            reimp = await http.post("/api/characters/import?filename=roundtrip.png", content=exp_png.content)
            assert reimp.status_code == 201
            assert reimp.json()["card_data"]["character_book"]["name"] == "雾港档案"
            assert reimp.json()["card_data"]["alternate_greetings"] == v3_payload["data"]["alternate_greetings"]

            # Upload JPEG avatar, then delete avatar
            fake_jpg = b"\xff\xd8\xff\xe0\x00\x10JFIF"
            up = await http.put(f"/api/characters/{card['id']}/avatar", content=fake_jpg)
            assert up.status_code == 200 and up.json()["avatar_url"]
            av2 = await http.get(up.json()["avatar_url"])
            assert av2.status_code == 200 and av2.headers["content-type"].startswith("image/jpeg")

            del_av = await http.delete(f"/api/characters/{card['id']}/avatar")
            assert del_av.status_code == 200 and del_av.json()["avatar_url"] is None
            assert (await http.get(f"/api/assets/avatars/{card['id']}")).status_code == 404

            # ST preset with fine-grained markers fills from structured card
            st_preset = {
                "prompts": [
                    {"identifier": "main", "name": "Main", "role": "system", "content": "SYS {{char}}"},
                    {"identifier": "personaDescription", "name": "Persona", "marker": True, "role": "system", "content": ""},
                    {"identifier": "charDescription", "name": "Char Desc", "marker": True, "role": "system", "content": ""},
                    {"identifier": "charPersonality", "name": "Char Pers", "marker": True, "role": "system", "content": ""},
                    {"identifier": "scenario", "name": "Scenario", "marker": True, "role": "system", "content": ""},
                    {"identifier": "chatHistory", "name": "Chat History", "marker": True, "role": "system", "content": ""},
                ],
                "prompt_order": [{
                    "character_id": 100001,
                    "order": [
                        {"identifier": "main", "enabled": True},
                        {"identifier": "personaDescription", "enabled": True},
                        {"identifier": "charDescription", "enabled": True},
                        {"identifier": "charPersonality", "enabled": True},
                        {"identifier": "scenario", "enabled": True},
                        {"identifier": "chatHistory", "enabled": True},
                    ],
                }],
            }
            imported_preset = (await http.post("/api/presets/import/st", json=st_preset)).json()
            user_card = (await http.post("/api/characters", json={"name": "林舟", "content": "旅人"})).json()
            sess = await setup(
                http,
                preset_id=imported_preset["id"],
                user_card_id=user_card["id"],
                character_ids=[card["id"]],
            )
            snap = (await http.get(f"/api/sessions/{sess['id']}/preset")).json()["pipeline"]
            all_frags = {f["fill_field"]: f["content"] for l in snap["layers"] for f in l["fragments"] if f.get("fill_field")}
            assert "白露 是雾港的钟表匠，认识 林舟。" in all_frags["char_description"]
            assert "冷静、敏锐" in all_frags["char_personality"]
            assert "雨夜的钟楼工坊" in all_frags["char_scenario"]

    asyncio.run(scenario())


def test_floor0_greeting_creation_switching_and_lock_after_user_turn():
    async def scenario():
        card_body = {
            "name": "青鸾",
            "content": "",
            "card_spec": "chara_card_v3",
            "card_data": {
                "description": "{{char}} 是山林使者。",
                "first_mes": "初见 {{user}}，{{char}} 轻声问候。",
                "alternate_greetings": ["二号开场：{{char}} 在山巅等待 {{user}}。"],
            },
        }
        seen_messages = []

        class FakeClassic:
            async def stream(self, *, model, messages, **kwargs):
                seen_messages.append(messages)
                yield Event(type="text", text="我听见你的回应了。")

        chat.set_provider_factory(lambda *_: FakeClassic())
        async with client() as http:
            user_card = (await http.post("/api/characters", json={"name": "阿衡", "content": "行人"})).json()
            char_card = (await http.post("/api/characters", json=card_body)).json()
            assert len(char_card["greetings"]) == 2
            prov = (await http.post("/api/providers", json={"name": "p", "kind": "openai", "api_key": "sk-1", "models": ["m"]})).json()

            sess = (await http.post("/api/sessions", json={
                "provider_id": prov["id"],
                "model": "m",
                "protocol": "classic_chat",
                "user_card_id": user_card["id"],
                "character_ids": [char_card["id"]],
                "greeting_card_id": char_card["id"],
                "greeting_index": 0,
            })).json()
            assert sess["greeting"] == {"card_id": char_card["id"], "index": 0}
            assert len(sess["greeting_options"]) == 2

            # Floor 0 message inserted & first_mes deduplicated from character_profiles
            msgs = (await http.get(f"/api/sessions/{sess['id']}/messages")).json()["items"]
            assert len(msgs) == 1
            assert msgs[0]["role"] == "assistant"
            assert msgs[0]["content"] == "初见 阿衡，青鸾 轻声问候。"
            assert msgs[0]["meta"]["greeting"] is True

            snap = (await http.get(f"/api/sessions/{sess['id']}/preset")).json()["pipeline"]
            char_prof = next(f["content"] for l in snap["layers"] for f in l["fragments"] if f.get("fill_field") == "character_profiles")
            assert "山林使者" in char_prof
            assert "初见" not in char_prof

            # Switch to alternate greeting #1
            sw = (await http.put(f"/api/sessions/{sess['id']}/greeting", json={
                "card_id": char_card["id"],
                "greeting_index": 1,
            })).json()
            assert sw["greeting_index"] == 1
            assert sw["message"]["content"] == "二号开场：青鸾 在山巅等待 阿衡。"

            # Remove greeting
            rm = (await http.put(f"/api/sessions/{sess['id']}/greeting", json={"greeting_index": None})).json()
            assert rm["message"] is None
            assert (await http.get(f"/api/sessions/{sess['id']}/messages")).json()["items"] == []

            # Re-enable greeting #1 and send user turn
            await http.put(f"/api/sessions/{sess['id']}/greeting", json={"card_id": char_card["id"], "greeting_index": 1})
            res = await http.post(f"/api/sessions/{sess['id']}/chat", json={"text": "我来了"})
            assert frames(res.text)[-1][0] == "done"

            # Greeting was included as assistant history before the user turn!
            sent = seen_messages[0]
            assert any(m["role"] == "assistant" and "二号开场" in m["content"] for m in sent)
            assert sent[-1] == {"role": "user", "content": "我来了"}

            # Once user message exists, switching greeting is forbidden (409)
            locked = await http.put(f"/api/sessions/{sess['id']}/greeting", json={"card_id": char_card["id"], "greeting_index": 0})
            assert locked.status_code == 409

    asyncio.run(scenario())
