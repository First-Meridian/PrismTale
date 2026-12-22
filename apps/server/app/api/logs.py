"""Minimal request log read path (M1: status + tokens only)."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from ..db import session as dbsession
from ..db import store

router = APIRouter(tags=["logs"])


class LogOut(BaseModel):
    id: str
    session_id: str
    turn: int
    kind: Optional[str] = None
    status: Optional[str] = None
    prompt_tokens: Optional[int] = None
    completion_tokens: Optional[int] = None
    cached_tokens: Optional[int] = None
    latency_ms: Optional[int] = None
    error: Optional[str] = None
    pruned: bool = False
    created_at: int


class LogList(BaseModel):
    items: List[LogOut]


class LogDetail(LogOut):
    """Inspector: the exact payload that went out, plus the assembly report."""

    request: Dict[str, Any] = {}
    response: Optional[Dict[str, Any]] = None
    assemble_report: Optional[Dict[str, Any]] = None


def _loads(raw: Any) -> Optional[Dict[str, Any]]:
    if raw is None:
        return None
    if isinstance(raw, dict):
        return raw
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return {"raw": str(raw)[:500]}
    return parsed if isinstance(parsed, dict) else {"raw": parsed}


def public(row: Dict[str, Any]) -> Dict[str, Any]:
    raw_req = row.get("request_json")
    pruned = raw_req == store.PRUNED_LOG_PAYLOAD
    req = None if pruned else _loads(raw_req)
    report = _loads(row.get("assemble_report"))
    kind: Optional[str] = None
    if isinstance(req, dict):
        raw_kind = req.get("kind")
        if isinstance(raw_kind, str) and raw_kind:
            kind = raw_kind
        elif req.get("protocol") == "summary":
            kind = "summary"
    if kind is None and isinstance(report, dict):
        raw_kind = report.get("kind")
        if isinstance(raw_kind, str) and raw_kind:
            kind = raw_kind
    resp = _loads(row.get("response_json"))
    usage = (resp or {}).get("usage") if isinstance(resp, dict) else None
    cached_tokens = usage.get("cached_tokens") if isinstance(usage, dict) and isinstance(usage.get("cached_tokens"), int) else None
    return {
        "id": row["id"],
        "session_id": row["session_id"],
        "turn": row["turn"],
        "kind": kind,
        "status": row.get("status"),
        "prompt_tokens": row.get("prompt_tokens"),
        "completion_tokens": row.get("completion_tokens"),
        "cached_tokens": cached_tokens,
        "latency_ms": row.get("latency_ms"),
        "error": row.get("error"),
        "pruned": pruned,
        "created_at": row["created_at"],
    }


@router.get("/logs", response_model=LogList)
async def list_logs(session_id: Optional[str] = Query(default=None)) -> Dict[str, List[Dict[str, Any]]]:
    async with dbsession.connected() as conn:
        rows = await store.list_logs(conn, session_id)
    return {"items": [public(row) for row in rows]}


@router.get("/logs/{log_id}", response_model=LogDetail)
async def get_log(log_id: str) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        row = await store.get_log(conn, log_id)
    if row is None:
        raise HTTPException(status_code=404, detail="log not found")
    detail = public(row)
    detail["request"] = _loads(row.get("request_json")) or {}
    detail["response"] = _loads(row.get("response_json"))
    detail["assemble_report"] = _loads(row.get("assemble_report"))
    return detail


