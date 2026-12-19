"""Diagnostics visibility for OpenAI-compatible streams and reply_protocol failures."""

import asyncio
import json

import httpx
import pytest

from loom_server.db import session as dbsession, store
from loom_server.providers.openai import OpenAIProvider
from loom_server.services import chat
from chat_fakes import client, frames, setup


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "diagnostics.db"))
    asyncio.run(dbsession.migrate())
    yield
    chat.reset_provider_factory()


async def _run_with_upstream(handler, *, api_key="sk-secret-key", request_id="diag-run"):
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as wire:
        provider = OpenAIProvider(api_key=api_key, base_url="https://example.test/v1", client=wire)
        chat.set_provider_factory(lambda *_: provider)
        async with client() as http:
            session = await setup(http, kind="openai")
            sid = session["id"]
            response = await http.post(f"/api/sessions/{sid}/chat", json={"request_id": request_id, "text": "hello"})
            assert response.status_code == 200, response.text
            trace = (await http.get(f"/api/sessions/{sid}/runs/{request_id}/trace")).json()
            logs = (await http.get(f"/api/logs?session_id={sid}")).json()["items"]
            log_detail = (await http.get(f"/api/logs/{logs[-1]['id']}")).json()
            return frames(response.text), trace, log_detail


def test_sse_in_stream_error_surfaces_real_error_instead_of_reply_protocol():
    def handler(request: httpx.Request) -> httpx.Response:
        body = (
            ": keep-alive\n\n"
            'data: {"error":{"code":503,"status":"UNAVAILABLE","message":"Service unavailable with sk-secret-key"}}\n\n'
        )
        return httpx.Response(200, content=body.encode())

    events, trace, log_detail = asyncio.run(_run_with_upstream(handler))
    err_name, err_data = events[-1]
    assert err_name == "error"
    assert err_data["code"] == "provider_error"
    assert err_data["retryable"] is True
    assert "Service unavailable" in err_data["message"]
    assert "sk-secret-key" not in err_data["message"]
    assert "sk-***" in err_data["message"]
    assert err_data["diagnostics"]["comment_count"] == 1
    assert err_data["diagnostics"]["chunk_count"] == 1
    assert "sk-secret-key" not in json.dumps(trace, ensure_ascii=False)
    assert log_detail["status"] == "error"
    assert log_detail["response"]["diagnostics"]["comment_count"] == 1


def test_sse_in_stream_429_maps_to_rate_limit():
    def handler(request: httpx.Request) -> httpx.Response:
        body = 'data: {"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"Daily quota exceeded"}}\n\n'
        return httpx.Response(200, content=body.encode())

    events, _trace, _log = asyncio.run(_run_with_upstream(handler))
    assert events[-1][0] == "error"
    assert events[-1][1]["code"] == "rate_limit"
    assert events[-1][1]["retryable"] is True
    assert "Daily quota exceeded" in events[-1][1]["message"]


def test_http_200_non_sse_json_error_body_is_reported():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"error": {"code": 503, "message": "Upstream overloaded"}})

    events, _trace, log_detail = asyncio.run(_run_with_upstream(handler))
    assert events[-1][0] == "error"
    assert events[-1][1]["code"] == "provider_error"
    assert "Upstream overloaded" in events[-1][1]["message"]
    assert log_detail["response"]["diagnostics"]["chunk_count"] == 0


def test_premature_eof_without_done_and_reasoning_only_reports_stream_interruption():
    def handler(request: httpx.Request) -> httpx.Response:
        body = 'data: {"choices":[{"delta":{"reasoning_content":"SECRET_THOUGHT_123"}}]}\n\n'
        return httpx.Response(200, content=body.encode())

    events, trace, log_detail = asyncio.run(_run_with_upstream(handler))
    err_name, err_data = events[-1]
    assert err_name == "error"
    assert err_data["code"] == "provider_error"
    assert err_data["retryable"] is True
    assert "未收到 [DONE]" in err_data["message"]
    assert "reasoning=18字" in err_data["message"]
    assert err_data["diagnostics"]["saw_done"] is False
    assert err_data["diagnostics"]["reasoning_chars"] == 18
    assert "SECRET_THOUGHT_123" not in json.dumps(trace, ensure_ascii=False)
    assert "SECRET_THOUGHT_123" not in json.dumps(log_detail, ensure_ascii=False)


def test_empty_stream_with_done_reports_empty_response_diagnostics():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"data: [DONE]\n\n")

    events, trace, log_detail = asyncio.run(_run_with_upstream(handler))
    err_name, err_data = events[-1]
    assert err_name == "error"
    assert err_data["code"] == "reply_protocol"
    assert "空响应" in err_data["message"]
    assert "chunks=0" in err_data["message"]
    assert "usage=无" in err_data["message"]
    model_resp = next(item["data"] for item in trace["events"] if item["event"] == "model_response")
    assert model_resp["diagnostics"]["chunk_count"] == 0
    assert model_resp["diagnostics"]["saw_done"] is True
    assert log_detail["response"]["diagnostics"]["chunk_count"] == 0


def test_plain_text_without_tool_call_reports_text_chars_without_leaking_content():
    def handler(request: httpx.Request) -> httpx.Response:
        body = (
            'data: {"choices":[{"delta":{"content":"PRIVATE_REPLY_TEXT"},"finish_reason":"stop"}],'
            '"usage":{"prompt_tokens":100,"completion_tokens":12}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, content=body.encode())

    events, trace, log_detail = asyncio.run(_run_with_upstream(handler))
    err_name, err_data = events[-1]
    assert err_name == "error"
    assert err_data["code"] == "reply_protocol"
    assert "直接输出了 18 字文本" in err_data["message"]
    assert "finish_reason=stop" in err_data["message"]
    assert "usage=有" in err_data["message"]
    assert "PRIVATE_REPLY_TEXT" not in json.dumps(trace, ensure_ascii=False)
    assert "PRIVATE_REPLY_TEXT" not in json.dumps(log_detail, ensure_ascii=False)
    assert log_detail["prompt_tokens"] == 100
    assert log_detail["completion_tokens"] == 12


def test_reasoning_only_with_done_reports_reasoning_chars_and_finish_reason():
    def handler(request: httpx.Request) -> httpx.Response:
        body = (
            'data: {"choices":[{"delta":{"reasoning_content":"INTERNAL_CHAIN"},"finish_reason":"length"}],'
            '"usage":{"prompt_tokens":80,"completion_tokens":400}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, content=body.encode())

    events, trace, log_detail = asyncio.run(_run_with_upstream(handler))
    assert events[-1][1]["code"] == "reply_protocol"
    assert "仅返回了 14 字思考内容" in events[-1][1]["message"]
    assert "finish_reason=length" in events[-1][1]["message"]
    assert "INTERNAL_CHAIN" not in json.dumps(trace, ensure_ascii=False)
    assert log_detail["response"]["diagnostics"]["reasoning_chars"] == 14


def test_malformed_function_call_finish_reason_is_surfaced():
    def handler(request: httpx.Request) -> httpx.Response:
        body = (
            'data: {"choices":[{"delta":{},"finish_reason":"MALFORMED_FUNCTION_CALL"}]}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, content=body.encode())

    events, _trace, log_detail = asyncio.run(_run_with_upstream(handler))
    assert events[-1][1]["code"] == "reply_protocol"
    assert "MALFORMED_FUNCTION_CALL" in events[-1][1]["message"]
    assert log_detail["response"]["diagnostics"]["finish_reasons"] == ["MALFORMED_FUNCTION_CALL"]


def test_safety_finish_reason_and_refusal_are_logged_as_blocked():
    def safety_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b'data: {"choices":[{"delta":{},"finish_reason":"SAFETY"}]}\n\ndata: [DONE]\n\n')

    events, _trace, log_detail = asyncio.run(_run_with_upstream(safety_handler, request_id="diag-safety"))
    assert events[-1][1]["code"] == "content_blocked"
    assert events[-1][1]["retryable"] is False
    assert "SAFETY" in events[-1][1]["message"]
    assert log_detail["status"] == "blocked"

    def refusal_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b'data: {"choices":[{"delta":{"refusal":"NOPE"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        )

    events2, trace2, log_detail2 = asyncio.run(_run_with_upstream(refusal_handler, request_id="diag-refusal"))
    assert events2[-1][1]["code"] == "content_blocked"
    assert log_detail2["status"] == "blocked"
    assert "NOPE" not in json.dumps(trace2, ensure_ascii=False)


def test_empty_httpx_exception_includes_exception_type_name():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("")

    events, _trace, log_detail = asyncio.run(_run_with_upstream(handler))
    assert events[-1][1]["code"] == "provider_error"
    assert "ReadTimeout" in events[-1][1]["message"]
    assert log_detail["error"].endswith("ReadTimeout")


def test_usage_details_forward_cached_and_reasoning_tokens():
    def handler(request: httpx.Request) -> httpx.Response:
        tool_chunk = {
            "choices": [{
                "delta": {
                    "tool_calls": [{
                        "index": 0,
                        "id": "call_1",
                        "type": "function",
                        "function": {"name": "submit_reply", "arguments": '{"content":"OK"}'},
                    }]
                },
                "finish_reason": "tool_calls",
            }],
            "usage": {
                "prompt_tokens": 1000,
                "completion_tokens": 250,
                "prompt_tokens_details": {"cached_tokens": 800},
                "completion_tokens_details": {"reasoning_tokens": 200},
            },
        }
        body = "data: " + json.dumps(tool_chunk) + "\n\ndata: [DONE]\n\n"
        return httpx.Response(200, content=body.encode())

    events, _trace, log_detail = asyncio.run(_run_with_upstream(handler))
    assert events[-1][0] == "done"
    assert log_detail["cached_tokens"] == 800
    assert log_detail["response"]["usage"]["reasoning_tokens"] == 200
    assert log_detail["response"]["diagnostics"]["finish_reasons"] == ["tool_calls"]
