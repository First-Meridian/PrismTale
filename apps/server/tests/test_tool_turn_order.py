import asyncio
import copy
import json

import httpx
import pytest
from loom_engine import Fragment, Layer, Pipeline

from loom_server.db import session as dbsession, store
from loom_server.providers.base import ProviderError
from loom_server.providers.openai import OpenAIProvider
from loom_server.services import chat, tool_chat
from loom_server.services.context import budget
from chat_fakes import client, context_of, frames, setup

ORDER_ERROR = "Please ensure that function call turn comes immediately after a user turn or after a function response turn."


def strict_turn_error(messages):
    turns = [message for message in messages if message["role"] not in ("system", "developer")]
    for index, message in enumerate(turns):
        if message.get("tool_calls") and (index == 0 or turns[index - 1]["role"] not in ("user", "tool")):
            return ORDER_ERROR
    if turns[-1]["role"] not in ("user", "tool"):
        return ORDER_ERROR
    return None


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "tool-turn-order.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


@pytest.mark.parametrize("predecessor,added", [(None, True), ("system", True), ("assistant", True), ("user", False), ("tool", False)])
def test_tool_order_inserts_only_required_anchor_without_mutating_inputs(predecessor, added):
    messages = ([] if predecessor is None else [{"role": predecessor, "content": "existing"}])
    context = tool_chat.context_content([{"role": "user", "content": "actual question"}])
    messages += tool_chat.context_messages(context, False) + [tool_chat.guide()]
    original = copy.deepcopy(messages)
    fixed = tool_chat.ensure_tool_turns(messages)
    assert messages == original
    assert len(fixed) == len(original) + int(added)
    assert strict_turn_error(fixed) is None
    assert tool_chat.ensure_tool_turns(fixed) == fixed
    call_at = next(index for index, message in enumerate(fixed) if message.get("tool_calls"))
    assert fixed[call_at - 1]["role"] in ("user", "tool")
    assert fixed[call_at + 1]["tool_call_id"] == fixed[call_at]["tool_calls"][0]["id"]
    assert fixed[call_at + 1]["content"] == context
    assert sum("actual question" in str(message) for message in fixed) == 1


def test_trailing_assistant_example_gets_reply_anchor_and_preview_sources():
    messages = tool_chat.context_messages('{"messages":[]}', False) + [
        {"role": "assistant", "content": "Preset example", "source_ids": ["example"], "sources": ["Example"]},
        {"role": "system", "content": "Tail rule"},
        tool_chat.guide(),
    ]
    fixed = tool_chat.ensure_tool_turns(messages)
    anchors = [message for message in fixed if message.get("source_ids") == ["<tool_protocol>"]]
    assert [message["content"] for message in anchors] == [tool_chat.CONTEXT_REQUEST, tool_chat.REPLY_REQUEST]
    assert strict_turn_error(fixed) is None
    assert fixed[-1] == messages[-1]
    assert [message for message in fixed if message["role"] != "user"] == messages


@pytest.mark.parametrize("before,after", [("system", "system"), ("assistant", "assistant"), ("user", "user"), ("system", "assistant"), (None, "system")])
def test_strict_gateway_accepts_fixed_wire_in_one_request_and_preview_matches(before, after):
    async def scenario():
        fragments = [] if before is None else [Fragment(id="before", name="Before", role=before, content="PRESET BEFORE", order=0)]
        fragments += [Fragment(id="context", name="Context", fill_field="conversation_context", order=1),
                      Fragment(id="after", name="After", role=after, content="PRESET AFTER", order=2)]
        pipeline = Pipeline(id="p", name="Strict gateway", layers=[Layer(id="block", name="Block", collapse="never", fragments=fragments)])
        async with dbsession.connected() as conn:
            preset = await store.insert_preset(conn, name=pipeline.name, spec_json=pipeline.to_json(), lineage_id="strict", version=1)
        seen = []

        async def upstream(request):
            body = json.loads(request.content)
            seen.append(body)
            error = strict_turn_error(body["messages"])
            if error:
                return httpx.Response(400, json={"error": {"message": error}})
            assert body["tool_choice"]["function"]["name"] == "submit_reply"
            event = {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "reply", "type": "function",
                     "function": {"name": "submit_reply", "arguments": '{"content":"Accepted"}'}}]}, "finish_reason": "tool_calls"}]}
            return httpx.Response(200, text="data: " + json.dumps(event) + "\n\ndata: [DONE]\n\n")

        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as wire:
            provider = OpenAIProvider(api_key="sk-test", client=wire)
            chat.set_provider_factory(lambda *_: provider)
            async with client() as http:
                session = await setup(http, preset_id=preset["id"])
                sid = session["id"]
                await http.patch(f"/api/sessions/{sid}", json={"model": "gemini-4-hydrogen"})
                body = {"text": "CURRENT_QUESTION", "request_id": "strict-order"}
                response = await http.post(f"/api/sessions/{sid}/chat", json=body)
                assert frames(response.text)[-1][0] == "done", response.text
                assert len(seen) == 1
                actual = seen[0]["messages"]
                context = context_of(actual)["messages"]
                assert [row["content"] for row in context] == ["CURRENT_QUESTION"]
                assert sum("CURRENT_QUESTION" in str(message) for message in actual) == 1
                preview = (await http.post("/api/presets/preview", json={"spec": pipeline.to_dict(), "history": context})).json()
                shown = [{key: value for key, value in message.items() if key in ("role", "content", "tool_calls", "tool_call_id") and value is not None}
                         for message in preview["messages"]]
                assert shown == actual
                async with dbsession.connected() as conn:
                    saved = await store.list_messages(conn, sid)
                    log = (await store.list_logs(conn, sid))[-1]
                assert [row["content"] for row in saved] == ["CURRENT_QUESTION", "Accepted"]
                assert json.loads(log["request_json"])["messages"] == actual
                prep = await chat.prepare_turn(sid, "", user_message_id=saved[0]["id"], preview=True)
                assert prep.assemble_report["context"] == budget(actual, prep.tools_schemas, prep.context_settings, prep.params)
                replay = await http.post(f"/api/sessions/{sid}/chat", json={"retry_of": "strict-order"})
                assert frames(replay.text)[-1] == frames(response.text)[-1]
                assert len(seen) == 1
    asyncio.run(scenario())


def test_original_system_then_function_shape_reproduces_reported_error():
    async def scenario():
        async def upstream(request):
            error = strict_turn_error(json.loads(request.content)["messages"])
            assert error == ORDER_ERROR
            return httpx.Response(400, json={"error": {"message": error}})
        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as wire:
            provider = OpenAIProvider(api_key="sk-test", client=wire)
            original = [{"role": "system", "content": "RULES"}] + tool_chat.context_messages('{"messages":[]}', False)
            with pytest.raises(ProviderError, match="function call turn"):
                async for _ in provider.stream(model="gemini-4-hydrogen", messages=original):
                    pass
    asyncio.run(scenario())
