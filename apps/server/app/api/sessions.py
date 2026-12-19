"""Session + message reading."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Body, HTTPException, Query, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator
from prompt_engine import SpecError
from prompt_engine.macros import MacroResolutionError

from ..db import session as dbsession
from ..db import documents, store
from ..services import runs, chat as chat_service
from ..services import (
    character_cards,
    frozen_presets,
    message_deletion,
    session_characters,
    session_copies,
    session_import_search,
    session_replace,
)
from ..services.context import ContextSettings, turn_history
from ..providers.base import ProviderError

router = APIRouter(tags=["sessions"])


class SessionIn(BaseModel):
    provider_id: str
    model: str = Field(min_length=1)
    title: Optional[str] = None
    #: bind the session to a preset; its spec is frozen into the session snapshot
    preset_id: Optional[str] = None
    #: seed for the one-time preset compilation
    seed: Optional[int] = None
    user_card_id: Optional[str] = None
    character_ids: List[str] = Field(default_factory=list, max_length=50)
    world_card_id: Optional[str] = None
    style_card_id: Optional[str] = None


class FrozenPresetInfo(BaseModel):
    id: Optional[str] = None
    name: str
    version: int
    frozen_at: str
    origin: str
    model: str
    seed: int
    digest: str


class PresetSyncInfo(BaseModel):
    preset_id: str
    version: int
    synced_at: str


class PresetSyncChange(BaseModel):
    kind: Literal["added", "updated", "removed"]
    fragment_id: str
    name: str
    fill_field: str = ""
    role: str
    layer_name: str
    position: str
    before_content: Optional[str] = None
    after_content: Optional[str] = None
    enabled: bool = True


class PresetSyncStatusOut(BaseModel):
    has_update: bool
    latest_preset_id: Optional[str] = None
    latest_version: Optional[int] = None
    current_version: Optional[int] = None
    synced_version: Optional[int] = None
    changes: List[PresetSyncChange] = Field(default_factory=list)
    error: Optional[str] = None


class SessionPresetOut(BaseModel):
    info: Optional[FrozenPresetInfo] = None
    sync: Optional[PresetSyncInfo] = None
    pipeline: Optional[Dict[str, Any]] = None
    error: Optional[str] = None
    mode: str
    character_cards: Optional[Dict[str, Any]] = None
    materials: Optional[Dict[str, Any]] = None


class SessionOrigin(BaseModel):
    kind: Literal["copy", "branch"]
    source_session_id: str
    source_title: str
    source_message_id: Optional[str] = None


class SamplingSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    temperature: Optional[float] = Field(default=None, ge=0.0, le=2.0)
    top_p: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    max_tokens: Optional[int] = Field(default=None, ge=1, le=1000000)


class SessionCharacterItem(BaseModel):
    id: str
    name: str
    tags: List[str] = Field(default_factory=list)
    active: bool = True


class SessionCharactersUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    active_ids: Optional[List[str]] = Field(default=None, max_length=50)
    add_card_ids: Optional[List[str]] = Field(default=None, max_length=50)
    remove_card_ids: Optional[List[str]] = Field(default=None, max_length=50)
    refresh_from_library: Optional[bool] = None


class SessionOut(BaseModel):
    id: str
    title: Optional[str] = None
    provider_id: Optional[str] = None
    model: str
    preset_id: Optional[str] = None
    seed: Optional[int] = None
    mode: str = "preset"
    pinned: bool = False
    active_run: bool = False
    last_run_status: Optional[str] = None
    created_at: int
    context: ContextSettings = Field(default_factory=ContextSettings)
    sampling: SamplingSettings = Field(default_factory=SamplingSettings)
    postprocess: Optional[Dict[str, Any]] = None
    characters: List[SessionCharacterItem] = Field(default_factory=list)
    user_card_id: Optional[str] = None
    has_preset: bool = False
    frozen_preset: Optional[FrozenPresetInfo] = None
    preset_sync: Optional[PresetSyncInfo] = None
    preset_freeze_error: Optional[str] = None
    fork_origin: Optional[SessionOrigin] = None


class SessionList(BaseModel):
    items: List[SessionOut]


class SessionSearchHit(BaseModel):
    session_id: str
    title: str
    model: str
    pinned: bool = False
    match_source: Literal["title", "message"]
    message_id: Optional[str] = None
    snippet: Optional[str] = None


class SessionSearchOut(BaseModel):
    items: List[SessionSearchHit] = Field(default_factory=list)


class SessionPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    model: Optional[str] = Field(default=None, min_length=1, max_length=200)
    #: preset (default) / preset_no_prefill / plain
    mode: Optional[str] = None
    provider_id: Optional[str] = None
    pinned: Optional[bool] = None
    context: Optional[ContextSettings] = None
    sampling: Optional[SamplingSettings] = None


class SessionBulkDelete(BaseModel):
    ids: List[str] = Field(min_length=1, max_length=500)


class SessionCopyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)

    @field_validator("title")
    @classmethod
    def trim_title(cls, value: Optional[str]) -> Optional[str]:
        if value is not None and not value.strip():
            raise ValueError("会话名称不能为空")
        return value.strip() if value is not None else None


class SessionBranchIn(SessionCopyIn):
    message_id: str = Field(min_length=1)


class MessageOut(BaseModel):
    id: str
    seq: int
    role: str
    content: str
    meta: Dict[str, Any]
    created_at: int
    reply_to_id: Optional[str] = None
    selected: bool = True
    excluded: bool = False
    context_revision: int = 0


class MessageList(BaseModel):
    items: List[MessageOut]


class DocumentMessagePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    content: str = Field(min_length=1)
    expected_content: str

    @field_validator("content")
    @classmethod
    def nonblank_content(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("上下文正文不能为空")
        value.encode("utf-8")
        return value


class DocumentMessageOut(BaseModel):
    id: str
    role: str
    content: str
    reply_to: Optional[str] = None
    revision: int


def session_public(row: Dict[str, Any]) -> Dict[str, Any]:
    try:
        params = json.loads(row.get("params_json") or "{}")
    except json.JSONDecodeError:
        params = {}
    frozen = frozen_presets.snapshot_of(row)
    mode = params.get("mode") or "preset"
    postprocess = (
        (frozen.get("pipeline") or {}).get("postprocess")
        if (frozen and mode != "plain")
        else None
    )
    characters, user_card_id = session_characters.public_characters(row)
    return {
        "id": row["id"],
        "title": row["title"],
        "provider_id": row["provider_id"],
        "model": row["model_name"],
        "preset_id": params.get("preset_id"),
        "seed": params.get("seed"),
        "mode": mode,
        "pinned": bool(row.get("pinned_at")),
        "active_run": bool(row.get("active_run")),
        "last_run_status": row.get("last_run_status"),
        "created_at": row["created_at"],
        "context": params.get("context") or {},
        "sampling": params.get("sampling") or {},
        "postprocess": postprocess,
        "characters": characters,
        "user_card_id": user_card_id,
        "has_preset": bool(frozen or row.get("preset_snapshot_json")),
        "frozen_preset": frozen["info"] if frozen else None,
        "preset_sync": frozen.get("sync") if frozen else None,
        "preset_freeze_error": row.get("preset_freeze_error"),
        "fork_origin": params.get("fork_origin"),
    }


def message_public(row: Dict[str, Any]) -> Dict[str, Any]:
    try:
        meta = json.loads(row.get("meta_json") or "{}")
    except json.JSONDecodeError:
        meta = {}
    return {
        "id": row["id"],
        "seq": row["seq"],
        "role": row["role"],
        "content": row["content"],
        "meta": meta,
        "created_at": row["created_at"],
        "reply_to_id": row.get("reply_to_id"),
        "selected": bool(row.get("selected", 1)),
        "excluded": bool(row.get("excluded", 0)),
        "context_revision": row.get("document_revision", 0),
    }


@router.post("/sessions", status_code=201, response_model=SessionOut)
async def create_session(body: SessionIn) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        provider = await store.get_provider(conn, body.provider_id)
        if provider is None:
            raise HTTPException(status_code=404, detail="provider not found")
        if not provider.get("enabled", 1):
            raise HTTPException(400, "供应商已停用")

        frozen = None
        try:
            cards = await character_cards.selected(conn, body.user_card_id, body.character_ids, body.world_card_id, body.style_card_id)
        except SpecError as exc:
            raise HTTPException(422, str(exc)) from exc
        if body.preset_id:
            preset_row = await store.get_preset(conn, body.preset_id)
            if preset_row is None:
                raise HTTPException(status_code=404, detail="preset not found")
            try:
                frozen = await frozen_presets.compile_snapshot(
                    conn, preset_row["spec_json"], source=preset_row,
                    model=body.model, seed=body.seed, origin="created", cards=cards,
                )
            except (MacroResolutionError, SpecError, ValueError, TypeError, KeyError) as exc:
                raise HTTPException(422, "无法冻结预设：%s。请修正预设或补全全局宏后创建对话。" % exc) from exc
        elif any(cards.values()):
            frozen = await frozen_presets.compile_snapshot(
                conn, character_cards.default_pipeline().to_json(), source={"name": "会话资料配置"},
                model=body.model, seed=body.seed, origin="characters", cards=cards,
            )

        params: Dict[str, Any] = {}
        if body.preset_id:
            params["preset_id"] = body.preset_id
        if body.seed is not None:
            params["seed"] = body.seed

        created = await store.insert_session(
            conn,
            provider_id=body.provider_id,
            model=body.model,
            title=body.title,
            params=params,
            preset_frozen=json.dumps(frozen, ensure_ascii=False) if frozen else None,
        )
        row = await store.get_session(conn, created["id"])
    return session_public(row)


@router.get("/sessions/search", response_model=SessionSearchOut)
async def search_sessions(q: str = Query(default="", max_length=500)) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        items = await session_import_search.search_sessions(conn, q)
    return {"items": items}


@router.post("/sessions/import", status_code=201, response_model=SessionOut)
async def import_session(payload: Dict[str, Any] = Body(...)) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        try:
            row = await session_import_search.import_session_payload(conn, payload)
        except (ValueError, TypeError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        await conn.commit()
    return session_public(row)


@router.get("/sessions", response_model=SessionList)
async def list_sessions() -> Dict[str, List[Dict[str, Any]]]:
    async with dbsession.connected() as conn:
        rows = await store.list_sessions(conn)
    return {"items": [session_public(row) for row in rows]}


@router.post("/sessions/{session_id}/duplicate", status_code=201, response_model=SessionOut)
async def duplicate_session(session_id: str, body: Optional[SessionCopyIn] = None):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        copied = await session_copies.copy_session(conn, session_id, title=body.title if body else None)
        await conn.commit()
    return session_public(copied)


@router.post("/sessions/{session_id}/branch", status_code=201, response_model=SessionOut)
async def branch_session(session_id: str, body: SessionBranchIn):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        copied = await session_copies.copy_session(conn, session_id, title=body.title, message_id=body.message_id)
        await conn.commit()
    return session_public(copied)


@router.post("/sessions/bulk-delete")
async def bulk_delete_sessions(body: SessionBulkDelete) -> Dict[str, int]:
    deleted = 0
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        for session_id in dict.fromkeys(body.ids):
            await runs.require_idle(conn, session_id)
        for session_id in dict.fromkeys(body.ids):  # de-dupe, keep order
            if await store.delete_session(conn, session_id, commit=False):
                deleted += 1
        await conn.commit()
    return {"deleted": deleted}


@router.delete("/sessions/{session_id}", status_code=204)
async def delete_session(session_id: str) -> None:
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        await runs.require_idle(conn, session_id)
        removed = await store.delete_session(conn, session_id)
    if not removed:
        raise HTTPException(status_code=404, detail="session not found")


@router.patch("/sessions/{session_id}", response_model=SessionOut)
async def patch_session(session_id: str, body: SessionPatch) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        await runs.require_idle(conn, session_id)
        row = await store.get_session(conn, session_id)
        if row is None:
            raise HTTPException(status_code=404, detail="session not found")

        fields: Dict[str, Any] = {}
        if body.provider_id is not None:
            provider = await store.get_provider(conn, body.provider_id)
            if not provider or not provider.get("enabled", 1):
                raise HTTPException(400, "供应商不存在或已停用")
            if not body.model:
                raise HTTPException(400, "切换供应商时必须同时选择模型")
            fields["provider_id"] = body.provider_id
        if body.title is not None:
            fields["title"] = body.title
        if body.model is not None:
            fields["model_name"] = body.model
        if body.mode is not None:
            if body.mode not in ("preset", "preset_no_prefill", "plain"):
                raise HTTPException(status_code=400, detail="未知的 mode：%r" % body.mode)
            params = json.loads(row.get("params_json") or "{}")
            if (row.get("preset_frozen_json") or row.get("preset_snapshot_json")) and body.mode != (params.get("mode") or "preset"):
                raise HTTPException(409, "本对话的预设与模式已固定；请新建对话以使用其他配置")
            params["mode"] = body.mode
            fields["params_json"] = json.dumps(params, ensure_ascii=False)
        if body.context is not None:
            params = json.loads(fields.get("params_json", row.get("params_json") or "{}"))
            if body.context.context_window and body.context.output_reserve and body.context.output_reserve >= body.context.context_window:
                raise HTTPException(400, "预留输出必须小于上下文上限")
            if body.context.summary_through_seq:
                cursor = await conn.execute("SELECT id FROM messages WHERE session_id=? AND role='user' AND seq=?", (session_id, body.context.summary_through_seq))
                if not await cursor.fetchone():
                    raise HTTPException(400, "摘要覆盖范围不是当前会话的一轮消息")
            params["context"] = body.context.model_dump()
            fields["params_json"] = json.dumps(params, ensure_ascii=False)
        elif (body.model is not None and body.model != row["model_name"]) or (body.provider_id is not None and body.provider_id != row["provider_id"]):
            params = json.loads(fields.get("params_json", row.get("params_json") or "{}"))
            if params.get("context"):
                params["context"]["context_window"] = None
                fields["params_json"] = json.dumps(params, ensure_ascii=False)
        if body.sampling is not None:
            params = json.loads(fields.get("params_json", row.get("params_json") or "{}"))
            cleaned_sampling = {
                k: v for k, v in body.sampling.model_dump().items() if v is not None
            }
            if cleaned_sampling:
                params["sampling"] = cleaned_sampling
            else:
                params.pop("sampling", None)
            fields["params_json"] = json.dumps(params, ensure_ascii=False)
        if body.pinned is not None and not fields:
            await conn.execute(
                "UPDATE sessions SET pinned_at=? WHERE id=?",
                (store.now() if body.pinned else None, session_id),
            )
            await conn.commit()
        else:
            if body.pinned is not None:
                fields["pinned_at"] = store.now() if body.pinned else None
            await store.update_session(conn, session_id, fields)
        row = await store.get_session(conn, session_id)
    return session_public(row)


@router.get("/sessions/{session_id}/context/messages")
async def context_messages(session_id: str):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN")
        session = await store.get_session(conn, session_id)
        if not session:
            raise HTTPException(404, "会话不存在")
        params = json.loads(session["params_json"] or "{}")
        context = ContextSettings.model_validate(params.get("context") or {})
        frozen = frozen_presets.snapshot_of(session)
        mode = params.get("mode") or "preset"
        postprocess = (
            (frozen.get("pipeline") or {}).get("postprocess")
            if (frozen and mode != "plain")
            else None
        )
        rows, _ = await turn_history(conn, session_id, None, context, document_content=True)
    from ..services.tool_chat import context_content
    return Response(context_content(rows, context.summary, postprocess=postprocess), media_type="application/json")


@router.patch("/sessions/{session_id}/document/messages/{message_id}", response_model=DocumentMessageOut, include_in_schema=False)
@router.patch("/sessions/{session_id}/context/messages/{message_id}", response_model=DocumentMessageOut)
async def patch_document_message(session_id: str, message_id: str, body: DocumentMessagePatch):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        session = await store.get_session(conn, session_id)
        if not session:
            raise HTTPException(404, "会话不存在")
        await runs.require_idle(conn, session_id)
        message = await store.get_message(conn, message_id, document_content=True)
        if not message or message["session_id"] != session_id:
            raise HTTPException(404, "上下文消息不存在")
        if message["content"] != body.expected_content:
            raise HTTPException(409, "上下文内容已发生变化，请刷新并核对后重新编辑；本次修改尚未保存")
        revision = message["document_revision"]
        if body.content != message["content"]:
            revision = await documents.revise(conn, message_id, body.content)
            params = json.loads(session["params_json"] or "{}")
            if params.get("context"):
                params["context"].update(summary="", summary_through_seq=0)
                await conn.execute("UPDATE sessions SET params_json=? WHERE id=?", (json.dumps(params, ensure_ascii=False), session_id))
            await store.touch_session(conn, session_id)
        await conn.commit()
        return {"id": message["id"], "role": message["role"], "content": body.content,
                "reply_to": message["reply_to_id"], "revision": revision}


@router.get("/sessions/{session_id}/export")
async def export_session(
    session_id: str, fmt: str = Query(default="markdown", alias="format")
) -> Response:
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN")
        row = await store.get_session(conn, session_id)
        if row is None:
            raise HTTPException(status_code=404, detail="session not found")
        if fmt == "jsonl":
            return Response(await documents.export(conn, session_id), media_type="application/x-ndjson")
        messages = await store.list_messages(conn, session_id, document_content=True)
        variants = await store.list_messages(conn, session_id, include_superseded=True, document_content=True)

    payload = {
        "session": session_public(row),
        "messages": [
            {"id": item["id"], "role": item["role"], "content": item["content"]}
            for item in messages
        ],
    }
    if fmt == "json":
        payload["all_messages"] = [message_public(item) for item in variants]
        payload["preset_snapshot"] = frozen_presets.snapshot_of(row)
        return JSONResponse(payload)

    lines = [
        "# %s" % row["title"],
        "",
        "- model: `%s`" % (row["model_name"] or ""),
        "- provider: `%s`" % (row["provider_id"] or ""),
        "- session: `%s`" % session_id,
        "",
    ]
    for item in payload["messages"]:
        lines.append("## %s" % item["role"])
        lines.append("")
        lines.append(item["content"])
        lines.append("")
    return Response("\n".join(lines), media_type="text/markdown; charset=utf-8")


@router.get("/sessions/{session_id}", response_model=SessionOut)
async def get_session(session_id: str) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        row = await store.get_session(conn, session_id)
    if row is None:
        raise HTTPException(status_code=404, detail="session not found")
    return session_public(row)


@router.put("/sessions/{session_id}/characters", response_model=SessionOut)
async def put_session_characters(session_id: str, body: SessionCharactersUpdateIn) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        await runs.require_idle(conn, session_id)
        row = await store.get_session(conn, session_id)
        if row is None:
            raise HTTPException(status_code=404, detail="session not found")
        try:
            updated = await session_characters.update_session_characters(
                conn,
                row,
                active_ids=body.active_ids,
                add_card_ids=body.add_card_ids,
                remove_card_ids=body.remove_card_ids,
                refresh_from_library=bool(body.refresh_from_library),
            )
        except SpecError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        await conn.commit()
    return session_public(updated)


@router.get("/sessions/{session_id}/preset", response_model=SessionPresetOut)
async def get_session_preset(session_id: str) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        row = await store.get_session(conn, session_id)
    if row is None:
        raise HTTPException(404, "session not found")
    frozen = frozen_presets.snapshot_of(row)
    return {"info": frozen["info"] if frozen else None,
            "sync": frozen.get("sync") if frozen else None,
            "pipeline": frozen["pipeline"] if frozen else None,
            "character_cards": (frozen.get("materials") or frozen.get("character_cards")) if frozen else None,
            "materials": frozen.get("materials") if frozen else None,
            "error": row.get("preset_freeze_error"),
            "mode": json.loads(row["params_json"] or "{}").get("mode") or "preset"}


@router.get("/sessions/{session_id}/preset/sync", response_model=PresetSyncStatusOut)
async def get_session_preset_sync(session_id: str) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        row = await store.get_session(conn, session_id)
        if row is None:
            raise HTTPException(404, "session not found")
        return await frozen_presets.check_preset_sync(conn, row)


@router.post("/sessions/{session_id}/preset/sync", response_model=SessionOut)
async def sync_session_preset(session_id: str) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        await runs.require_idle(conn, session_id)
        row = await store.get_session(conn, session_id)
        if row is None:
            raise HTTPException(404, "session not found")
        try:
            row = await frozen_presets.apply_preset_sync(conn, row)
        except (MacroResolutionError, SpecError, ValueError, TypeError, KeyError) as exc:
            raise HTTPException(422, "无法同步预设：%s" % exc) from exc
        await conn.commit()
    return session_public(row)


@router.post("/sessions/{session_id}/preset/freeze", response_model=SessionOut)
async def retry_legacy_freeze(session_id: str) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        await runs.require_idle(conn, session_id)
        row = await store.get_session(conn, session_id)
        if row is None:
            raise HTTPException(404, "session not found")
        row = await frozen_presets.ensure_frozen(conn, row, retry=True)
        await conn.commit()
    if row.get("preset_freeze_error"):
        raise HTTPException(422, row["preset_freeze_error"])
    return session_public(row)


@router.get("/sessions/{session_id}/messages", response_model=MessageList)
async def list_messages(session_id: str) -> Dict[str, List[Dict[str, Any]]]:
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN")
        if await store.get_session(conn, session_id) is None:
            raise HTTPException(status_code=404, detail="session not found")
        rows = await store.list_messages(conn, session_id, include_superseded=True, document_content=True)
        items = [message_public(row) for row in rows]
        missing_latency_ids = [
            item["id"] for item in items
            if item["role"] == "assistant" and not isinstance(item["meta"].get("latency_ms"), (int, float))
        ]
        if missing_latency_ids:
            latency_by_mid: Dict[str, int] = {}
            cur = await conn.execute(
                "SELECT json_extract(response_json, '$.message_id') AS mid, latency_ms "
                "FROM request_logs WHERE session_id = ? AND latency_ms IS NOT NULL AND response_json IS NOT NULL",
                (session_id,),
            )
            for mid, lat in await cur.fetchall():
                if isinstance(mid, str) and isinstance(lat, int) and lat >= 0:
                    latency_by_mid[mid] = lat
            await cur.close()
            for item in items:
                if item["id"] in latency_by_mid and "latency_ms" not in item["meta"]:
                    item["meta"]["latency_ms"] = latency_by_mid[item["id"]]
    return {"items": items}


class MessagePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    selected: Optional[bool] = None


class MessageDeletionOut(BaseModel):
    deleted_message_ids: List[str]
    deleted_run_ids: List[str]
    selected_message_id: Optional[str] = None


class SessionClearOut(BaseModel):
    deleted_messages: int
    deleted_runs: int


@router.delete("/sessions/{session_id}/messages", response_model=SessionClearOut)
async def clear_messages(session_id: str):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        result = await message_deletion.clear_session_messages(conn, session_id)
        await conn.commit()
    return result


@router.delete("/sessions/{session_id}/messages/{message_id}", response_model=MessageDeletionOut)
async def delete_message(session_id: str, message_id: str):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        result = await message_deletion.delete_message(conn, session_id, message_id)
        await conn.commit()
    return result


@router.patch("/sessions/{session_id}/messages/{message_id}", response_model=MessageOut)
async def patch_message(session_id: str, message_id: str, body: MessagePatch):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        await runs.require_idle(conn, session_id)
        row = await store.get_message(conn, message_id)
        if not row or row["session_id"] != session_id:
            raise HTTPException(404, "消息不存在")
        if body.selected is not None:
            if not body.selected or row["role"] != "assistant" or not row.get("reply_to_id"):
                raise HTTPException(400, "请选择一个助手回复版本")
            if not row["content"] or json.loads(row["meta_json"] or "{}").get("status") in ("error", "blocked", "interrupted", "cancelled"):
                raise HTTPException(400, "失败或空回复不能选作上下文版本")
            await conn.execute("UPDATE messages SET selected=0 WHERE reply_to_id=?", (row["reply_to_id"],))
            await conn.execute("UPDATE messages SET selected=1 WHERE id=?", (message_id,))
        # Summaries are derived from the selected history and must not outlive edits.
        session = await store.get_session(conn, session_id)
        params = json.loads(session["params_json"] or "{}")
        context = params.get("context") or {}
        context.update(summary="", summary_through_seq=0)
        params["context"] = context
        await store.update_session(conn, session_id, {"params_json": json.dumps(params, ensure_ascii=False)})
        return message_public(await store.get_message(conn, message_id, document_content=True))


class ContextPreviewIn(BaseModel):
    text: str = ""
    direction: str = ""


class ContextPreviewOut(BaseModel):
    input_tokens_estimate: int
    output_reserve: int
    context_window: Optional[int] = None
    exceeds_limit: bool
    message_count: int


class ReplaceExcerptOut(BaseModel):
    before: str
    match: str
    after: str


class ReplaceMessageMatchOut(BaseModel):
    message_id: str
    role: str
    seq: int
    selected: bool
    occurrences: int
    excerpts: List[ReplaceExcerptOut] = Field(default_factory=list)


class ReplacePresetMatchOut(BaseModel):
    target_id: str
    label: str
    occurrences: int
    excerpts: List[ReplaceExcerptOut] = Field(default_factory=list)


class SessionReplacePreviewIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    find_text: str = Field(min_length=1, max_length=5000)
    case_sensitive: bool = True
    include_preset: bool = False


class SessionReplacePreviewOut(BaseModel):
    total_occurrences: int
    message_matches: List[ReplaceMessageMatchOut] = Field(default_factory=list)
    summary_occurrences: int = 0
    summary_excerpts: List[ReplaceExcerptOut] = Field(default_factory=list)
    preset_matches: List[ReplacePresetMatchOut] = Field(default_factory=list)


class SessionReplaceApplyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    find_text: str = Field(min_length=1, max_length=5000)
    replace_text: str = Field(default="", max_length=5000)
    case_sensitive: bool = True
    message_ids: Optional[List[str]] = None
    include_summary: bool = True
    include_preset: bool = False


class SessionReplaceApplyOut(BaseModel):
    replaced_messages: int
    message_occurrences: int
    summary_occurrences: int
    preset_occurrences: int
    total_occurrences: int


@router.post("/sessions/{session_id}/replace/preview", response_model=SessionReplacePreviewOut)
async def preview_session_replace(session_id: str, body: SessionReplacePreviewIn):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN")
        row = await store.get_session(conn, session_id)
        if row is None:
            raise HTTPException(404, "会话不存在")
        try:
            return await session_replace.preview_replace(
                conn,
                row,
                find_text=body.find_text,
                case_sensitive=body.case_sensitive,
                include_preset=body.include_preset,
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc


@router.post("/sessions/{session_id}/replace", response_model=SessionReplaceApplyOut)
async def apply_session_replace(session_id: str, body: SessionReplaceApplyIn):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        row = await store.get_session(conn, session_id)
        if row is None:
            raise HTTPException(404, "会话不存在")
        await runs.require_idle(conn, session_id)
        try:
            result = await session_replace.apply_replace(
                conn,
                row,
                find_text=body.find_text,
                replace_text=body.replace_text,
                case_sensitive=body.case_sensitive,
                message_ids=body.message_ids,
                include_summary=body.include_summary,
                include_preset=body.include_preset,
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        await conn.commit()
        return result


@router.post("/sessions/{session_id}/context/preview", response_model=ContextPreviewOut)
async def context_preview(session_id: str, body: ContextPreviewIn):
    try:
        prep = await chat_service.prepare_turn(session_id, body.text, direction=body.direction, preview=True)
    except (ProviderError, LookupError) as exc:
        raise HTTPException(400, str(exc)) from exc
    return prep.assemble_report["context"]
