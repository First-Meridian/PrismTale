"""Per-session variable store CRUD and per-message snapshot rollback API."""
from __future__ import annotations

from typing import Any, Dict, List

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from ..db import session as dbsession, store
from ..services import variables as var_service

router = APIRouter(tags=["variables"])


class VariableSnapshotOut(BaseModel):
    message_id: str
    seq: int = 0
    role: str = "assistant"
    variables: Dict[str, Any] = Field(default_factory=dict)
    updated_at: int = 0


class SessionVariablesOut(BaseModel):
    session_id: str
    variables: Dict[str, Any] = Field(default_factory=dict)
    snapshots: List[VariableSnapshotOut] = Field(default_factory=list)


class SessionVariablesPutIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    variables: Dict[str, Any] = Field(default_factory=dict)
    merge: bool = False


class SessionVariableRestoreIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message_id: str = Field(min_length=1)


@router.get("/sessions/{session_id}/variables", response_model=SessionVariablesOut)
async def get_session_variables(session_id: str):
    async with dbsession.connected() as conn:
        if await store.get_session(conn, session_id) is None:
            raise HTTPException(404, "会话不存在")
        chat_vars = await var_service.get_chat_variables(conn, session_id)
        snaps = await var_service.list_message_snapshots(conn, session_id)
    return {"session_id": session_id, "variables": chat_vars, "snapshots": snaps}


@router.put("/sessions/{session_id}/variables", response_model=SessionVariablesOut)
async def put_session_variables(session_id: str, body: SessionVariablesPutIn):
    async with dbsession.connected() as conn:
        if await store.get_session(conn, session_id) is None:
            raise HTTPException(404, "会话不存在")
        updated = await var_service.set_chat_variables(
            conn,
            session_id,
            body.variables,
            merge=body.merge,
            commit=True,
        )
        snaps = await var_service.list_message_snapshots(conn, session_id)
    return {"session_id": session_id, "variables": updated, "snapshots": snaps}


@router.post("/sessions/{session_id}/variables/restore", response_model=SessionVariablesOut)
async def restore_session_variables(session_id: str, body: SessionVariableRestoreIn):
    async with dbsession.connected() as conn:
        if await store.get_session(conn, session_id) is None:
            raise HTTPException(404, "会话不存在")
        restored = await var_service.restore_message_snapshot(conn, session_id, body.message_id, commit=True)
        if restored is None:
            raise HTTPException(404, "该消息楼层没有保存变量快照")
        snaps = await var_service.list_message_snapshots(conn, session_id)
    return {"session_id": session_id, "variables": restored, "snapshots": snaps}
