"""Chat / stop / regenerate over SSE.

The endpoint validates before opening the stream so "session missing" is a real
404 rather than a 200 with an error event inside it.
"""

from __future__ import annotations

import json
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ..db import session as dbsession
from ..db import store
from ..providers.base import ProviderError
from ..services import chat as chat_service, runs, run_trace

router = APIRouter(tags=["chat"])

SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}


class ChatIn(BaseModel):
    text: str = Field(default="")
    direction: str = Field(default="", max_length=20000)
    request_id: str = Field(default_factory=lambda: store.new_id("run"), min_length=1, max_length=100)
    retry_of: Optional[str] = None


class RegenerateIn(BaseModel):
    message_id: str
    instruction: str = Field(default="", max_length=20000)
    include_draft: bool = True
    request_id: str = Field(default_factory=lambda: store.new_id("run"), min_length=1, max_length=100)


class ContinueIn(BaseModel):
    message_id: str = Field(min_length=1)
    instruction: str = Field(default="", max_length=20000)
    request_id: str = Field(default_factory=lambda: store.new_id("run"), min_length=1, max_length=100)


class ImpersonateIn(BaseModel):
    instruction: str = Field(default="", max_length=5000)


class ImpersonateOut(BaseModel):
    content: str
    reasoning: Optional[str] = None
    latency_ms: int = 0


class RunOut(BaseModel):
    id: str
    session_id: str
    kind: str
    protocol: str = "legacy"
    status: str
    auto: bool = False
    retry_attempt: int = 0
    retry_limit: Optional[int] = None
    batch_done: Optional[int] = None
    batch_total: Optional[int] = None
    user_message_id: Optional[str] = None
    message_id: Optional[str] = None
    error: Optional[str] = None
    error_code: Optional[str] = None
    retryable: bool = False
    created_at: int
    updated_at: int


def _run_public(row: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(row)
    try:
        body = json.loads(out.get("body_json") or "{}")
    except (json.JSONDecodeError, TypeError):
        body = {}
    if isinstance(body, dict):
        out["auto"] = bool(body.get("auto", False))
        try:
            out["retry_attempt"] = max(0, int(body.get("retry_attempt") or 0))
        except (TypeError, ValueError):
            out["retry_attempt"] = 0
        raw_lim = body.get("retry_limit")
        try:
            out["retry_limit"] = int(raw_lim) if raw_lim is not None else None
        except (TypeError, ValueError):
            out["retry_limit"] = None
        for bfield in ("batch_done", "batch_total"):
            raw_b = body.get(bfield)
            try:
                out[bfield] = int(raw_b) if raw_b is not None else None
            except (TypeError, ValueError):
                out[bfield] = None
    else:
        out["auto"] = False
        out["retry_attempt"] = 0
        out["retry_limit"] = None
        out["batch_done"] = None
        out["batch_total"] = None
    return out


class RunList(BaseModel):
    items: List[RunOut]


class RunEventOut(BaseModel):
    id: int
    event: str
    created_at: Optional[int] = None
    data: Dict[str, Any]


class RunTraceOut(BaseModel):
    run: RunOut
    events: List[RunEventOut]


class SummaryIn(BaseModel):
    request_id: str = Field(default_factory=lambda: store.new_id("run"), min_length=1, max_length=100)
    keep_turns: Optional[int] = Field(default=None, ge=1, le=10000)
    chunk_turns: Optional[int] = Field(default=None, ge=1, le=200)
    action: Optional[Literal["rolling", "chunk", "chunk_all", "recompute_chunk"]] = None
    chunk_id: Optional[str] = Field(default=None, max_length=80)
    force: bool = False


@router.post("/sessions/{session_id}/chat")
async def chat(session_id: str, body: ChatIn) -> StreamingResponse:
    if not body.retry_of and not body.text.strip():
        raise HTTPException(400, "消息不能为空")
    payload = body.model_dump(exclude={"request_id"})
    if payload.get("direction", "").strip():
        payload["direction"] = payload["direction"].strip()
    else:
        payload.pop("direction", None)
    chat_run = await runs.reserve(session_id, body.request_id, "chat", payload)
    if not body.retry_of:
        try:
            await runs.maybe_trigger_summary_on_user_message(
                session_id,
                user_message_id=chat_run.get("user_message_id") if isinstance(chat_run, dict) else None,
            )
        except Exception:
            pass
    return StreamingResponse(
        runs.events(body.request_id),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )


@router.post("/sessions/{session_id}/stop", status_code=202)
async def stop(session_id: str) -> Dict[str, bool]:
    async with dbsession.connected() as conn:
        if await store.get_session(conn, session_id) is None:
            raise HTTPException(status_code=404, detail="session not found")
    return {"cancelling": await runs.stop(session_id)}


@router.post("/sessions/{session_id}/regenerate")
async def regenerate(session_id: str, body: RegenerateIn) -> StreamingResponse:
    payload = body.model_dump(exclude={"request_id"})
    if payload.get("instruction", "").strip():
        payload["instruction"] = payload["instruction"].strip()
    else:
        payload.pop("instruction", None)
        payload.pop("include_draft", None)
    await runs.reserve(session_id, body.request_id, "regenerate", payload)
    return StreamingResponse(
        runs.events(body.request_id),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )


@router.post("/sessions/{session_id}/continue")
async def continue_reply(session_id: str, body: ContinueIn) -> StreamingResponse:
    payload = body.model_dump(exclude={"request_id"})
    if payload.get("instruction", "").strip():
        payload["instruction"] = payload["instruction"].strip()
    else:
        payload.pop("instruction", None)
    await runs.reserve(session_id, body.request_id, "continue", payload)
    return StreamingResponse(
        runs.events(body.request_id),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )


@router.post("/sessions/{session_id}/impersonate", response_model=ImpersonateOut)
async def impersonate(session_id: str, body: Optional[ImpersonateIn] = None) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        await runs.require_idle(conn, session_id)
    try:
        return await chat_service.impersonate_turn(
            session_id,
            instruction=body.instruction if body is not None else "",
        )
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ProviderError as exc:
        raise HTTPException(400, exc.message) from exc


@router.get("/sessions/{session_id}/runs", response_model=RunList)
async def list_runs(session_id: str, user_message_id: Optional[str] = None):
    async with dbsession.connected() as conn:
        if user_message_id:
            cursor = await conn.execute("SELECT * FROM chat_runs WHERE session_id=? AND user_message_id=? ORDER BY rowid DESC",
                                        (session_id, user_message_id))
        else:
            cursor = await conn.execute("SELECT * FROM chat_runs WHERE session_id=? ORDER BY rowid DESC LIMIT 30", (session_id,))
        return {"items": [_run_public(dict(row)) for row in await cursor.fetchall()]}


@router.get("/sessions/{session_id}/runs/{run_id}/trace", response_model=RunTraceOut)
async def get_trace(session_id: str, run_id: str):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN")
        row = await runs.get_run(conn, run_id)
        if not row or row["session_id"] != session_id:
            raise HTTPException(404, "请求不存在")
        cursor = await conn.execute(
            "SELECT id,event,created_at,data_json FROM chat_run_events WHERE run_id=? "
            "AND event NOT IN ('delta','document_delta','reply_delta') ORDER BY id", (run_id,),
        )
        return {"run": _run_public(row), "events": [{"id": event["id"], "event": event["event"],
                 "created_at": event["created_at"], "data": json.loads(event["data_json"])} for event in await cursor.fetchall()]}


@router.get("/sessions/{session_id}/runs/{run_id}/trace/{event_id}", response_model=RunEventOut)
async def get_trace_event(session_id: str, run_id: str, event_id: int):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN")
        return await run_trace.event_detail(conn, session_id, run_id, event_id)


@router.get("/sessions/{session_id}/runs/{run_id}/events")
async def resume(session_id: str, run_id: str, after: int = 0):
    async with dbsession.connected() as conn:
        row = await runs.get_run(conn, run_id)
    if not row or row["session_id"] != session_id:
        raise HTTPException(404, "请求不存在")
    return StreamingResponse(runs.events(run_id, after), media_type="text/event-stream", headers=SSE_HEADERS)


@router.post("/sessions/{session_id}/context/summarize", response_model=RunOut, status_code=202)
async def summarize(session_id: str, body: SummaryIn):
    payload = body.model_dump(exclude={"request_id"}, exclude_none=True)
    if not payload.get("force"):
        payload.pop("force", None)
    return _run_public(await runs.reserve(session_id, body.request_id, "summary", payload))


@router.post("/sessions/{session_id}/context/summarize/stop", status_code=202)
async def stop_summary(session_id: str) -> Dict[str, bool]:
    async with dbsession.connected() as conn:
        if await store.get_session(conn, session_id) is None:
            raise HTTPException(status_code=404, detail="session not found")
    return {"cancelling": await runs.stop(session_id, scope="summary")}


@router.post("/sessions/{session_id}/context/chunks/{chunk_id}/recompute", response_model=RunOut, status_code=202)
async def recompute_summary_chunk(session_id: str, chunk_id: str, force: bool = False):
    payload: Dict[str, Any] = {"action": "recompute_chunk", "chunk_id": chunk_id}
    if force:
        payload["force"] = True
    return _run_public(await runs.reserve(session_id, store.new_id("run"), "summary", payload))
