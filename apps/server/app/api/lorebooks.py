"""Lorebook (World Info) library, entry management, ST import/export & trigger simulation API."""
from __future__ import annotations

import json
from typing import Any, Dict, List, Literal, Optional
from urllib.parse import quote

from fastapi import APIRouter, Body, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field

from ..db import session as dbsession
from ..services import lorebooks

router = APIRouter(tags=["lorebooks"])
LoreScope = Literal["global", "character", "persona", "session"]


class LorebookConfigModel(BaseModel):
    scan_depth: int = Field(default=4, ge=0, le=200)
    token_budget: int = Field(default=2048, ge=0, le=1000000)
    recursive_scanning: bool = True
    max_recursion_steps: int = Field(default=3, ge=0, le=10)
    case_sensitive: bool = False
    match_whole_words: bool = False
    include_character_fields: bool = False


class LoreEntryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    uid: Optional[int] = Field(default=None, ge=0)
    comment: str = Field(default="", max_length=200)
    content: str = Field(default="", max_length=500000)
    keys: List[str] = Field(default_factory=list, max_length=200)
    secondary_keys: List[str] = Field(default_factory=list, max_length=200)
    enabled: bool = True
    constant: bool = False
    selective: bool = True
    selective_logic: int = Field(default=0, ge=0, le=3)
    case_sensitive: Optional[bool] = None
    match_whole_words: Optional[bool] = None
    use_regex: bool = False
    position: int = Field(default=0, ge=0, le=7)
    depth: int = Field(default=4, ge=0, le=500)
    role: int = Field(default=0, ge=0, le=2)
    order: int = 100
    probability: int = Field(default=100, ge=0, le=100)
    use_probability: bool = True
    sticky: int = Field(default=0, ge=0, le=500)
    cooldown: int = Field(default=0, ge=0, le=500)
    delay: int = Field(default=0, ge=0, le=500)
    exclude_recursion: bool = False
    prevent_recursion: bool = False
    delay_until_recursion: int = Field(default=0, ge=0, le=10)
    group: str = Field(default="", max_length=200)
    group_weight: int = Field(default=100, ge=1, le=10000)
    outlet_name: str = Field(default="", max_length=200)
    sort_order: Optional[int] = Field(default=None, ge=0)


class LoreEntryPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    uid: Optional[int] = Field(default=None, ge=0)
    comment: Optional[str] = Field(default=None, max_length=200)
    content: Optional[str] = Field(default=None, max_length=500000)
    keys: Optional[List[str]] = Field(default=None, max_length=200)
    secondary_keys: Optional[List[str]] = Field(default=None, max_length=200)
    enabled: Optional[bool] = None
    constant: Optional[bool] = None
    selective: Optional[bool] = None
    selective_logic: Optional[int] = Field(default=None, ge=0, le=3)
    case_sensitive: Optional[bool] = None
    match_whole_words: Optional[bool] = None
    use_regex: Optional[bool] = None
    position: Optional[int] = Field(default=None, ge=0, le=7)
    depth: Optional[int] = Field(default=None, ge=0, le=500)
    role: Optional[int] = Field(default=None, ge=0, le=2)
    order: Optional[int] = None
    probability: Optional[int] = Field(default=None, ge=0, le=100)
    use_probability: Optional[bool] = None
    sticky: Optional[int] = Field(default=None, ge=0, le=500)
    cooldown: Optional[int] = Field(default=None, ge=0, le=500)
    delay: Optional[int] = Field(default=None, ge=0, le=500)
    exclude_recursion: Optional[bool] = None
    prevent_recursion: Optional[bool] = None
    delay_until_recursion: Optional[int] = Field(default=None, ge=0, le=10)
    group: Optional[str] = Field(default=None, max_length=200)
    group_weight: Optional[int] = Field(default=None, ge=1, le=10000)
    outlet_name: Optional[str] = Field(default=None, max_length=200)
    sort_order: Optional[int] = Field(default=None, ge=0)


class LoreEntryOut(BaseModel):
    id: str
    lorebook_id: str
    uid: int
    comment: str
    content: str
    keys: List[str] = Field(default_factory=list)
    secondary_keys: List[str] = Field(default_factory=list)
    enabled: bool = True
    constant: bool = False
    selective: bool = True
    selective_logic: int = 0
    case_sensitive: Optional[bool] = None
    match_whole_words: Optional[bool] = None
    use_regex: bool = False
    position: int = 0
    depth: int = 4
    role: int = 0
    order: int = 100
    probability: int = 100
    use_probability: bool = True
    sticky: int = 0
    cooldown: int = 0
    delay: int = 0
    exclude_recursion: bool = False
    prevent_recursion: bool = False
    delay_until_recursion: int = 0
    group: str = ""
    group_weight: int = 100
    outlet_name: str = ""
    sort_order: int = 0


class LorebookIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=5000)
    scope: LoreScope = "global"
    owner_id: Optional[str] = None
    enabled: bool = True
    config: LorebookConfigModel = Field(default_factory=LorebookConfigModel)
    entries: List[LoreEntryIn] = Field(default_factory=list, max_length=5000)


class LorebookPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    description: Optional[str] = Field(default=None, max_length=5000)
    scope: Optional[LoreScope] = None
    owner_id: Optional[str] = None
    enabled: Optional[bool] = None
    config: Optional[LorebookConfigModel] = None


class LorebookSummaryOut(BaseModel):
    id: str
    name: str
    description: str = ""
    scope: str = "global"
    owner_id: Optional[str] = None
    enabled: bool = True
    config: LorebookConfigModel = Field(default_factory=LorebookConfigModel)
    entry_count: int = 0
    enabled_entry_count: int = 0
    created_at: int
    updated_at: int


class LorebookDetailOut(LorebookSummaryOut):
    entries: List[LoreEntryOut] = Field(default_factory=list)


class LorebookListOut(BaseModel):
    items: List[LorebookSummaryOut] = Field(default_factory=list)


class LorebookTestIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    messages: List[Dict[str, str]] = Field(default_factory=list)
    text: str = ""
    current_turn: int = Field(default=1, ge=1)
    seed: int = 42
    extra_scan_text: str = ""
    user_name: str = "用户"
    char_name: str = "助手"


class LorebookTestOut(BaseModel):
    before_char: List[str] = Field(default_factory=list)
    after_char: List[str] = Field(default_factory=list)
    depth_injections: List[Dict[str, Any]] = Field(default_factory=list)
    outlets: Dict[str, List[str]] = Field(default_factory=dict)
    trace: Dict[str, Any] = Field(default_factory=dict)


@router.get("/lorebooks", response_model=LorebookListOut)
async def list_lorebooks(
    scope: Optional[LoreScope] = Query(default=None),
    owner_id: Optional[str] = Query(default=None),
):
    async with dbsession.connected() as conn:
        return {"items": await lorebooks.list_lorebooks(conn, scope=scope, owner_id=owner_id)}


@router.post("/lorebooks", response_model=LorebookDetailOut, status_code=201)
async def create_lorebook(body: LorebookIn):
    async with dbsession.connected() as conn:
        return await lorebooks.create_lorebook(
            conn,
            name=body.name,
            description=body.description,
            scope=body.scope,
            owner_id=body.owner_id,
            enabled=body.enabled,
            config=body.config.model_dump(),
            entries=[e.model_dump(exclude_none=True) for e in body.entries],
        )


@router.post("/lorebooks/import", response_model=LorebookDetailOut, status_code=201)
async def import_lorebook(
    payload: Dict[str, Any] = Body(...),
    name: Optional[str] = Query(default=None, max_length=200),
    scope: LoreScope = Query(default="global"),
    owner_id: Optional[str] = Query(default=None),
):
    async with dbsession.connected() as conn:
        try:
            return await lorebooks.import_st_lorebook(
                conn,
                payload,
                name=name,
                scope=scope,
                owner_id=owner_id,
            )
        except (ValueError, TypeError) as exc:
            raise HTTPException(422, f"世界书导入失败：{exc}") from exc


@router.get("/lorebooks/{lorebook_id}", response_model=LorebookDetailOut)
async def get_lorebook(lorebook_id: str):
    async with dbsession.connected() as conn:
        detail = await lorebooks.get_lorebook(conn, lorebook_id)
    if detail is None:
        raise HTTPException(404, "世界书不存在")
    return detail


@router.patch("/lorebooks/{lorebook_id}", response_model=LorebookDetailOut)
async def patch_lorebook(lorebook_id: str, body: LorebookPatch):
    async with dbsession.connected() as conn:
        updated = await lorebooks.update_lorebook(
            conn,
            lorebook_id,
            name=body.name,
            description=body.description,
            scope=body.scope,
            owner_id=body.owner_id,
            owner_id_set="owner_id" in body.model_fields_set,
            enabled=body.enabled,
            config=body.config.model_dump() if body.config is not None else None,
        )
    if updated is None:
        raise HTTPException(404, "世界书不存在")
    return updated


@router.delete("/lorebooks/{lorebook_id}", status_code=204)
async def delete_lorebook(lorebook_id: str):
    async with dbsession.connected() as conn:
        ok = await lorebooks.delete_lorebook(conn, lorebook_id)
    if not ok:
        raise HTTPException(404, "世界书不存在")


@router.get("/lorebooks/{lorebook_id}/export")
async def export_lorebook(lorebook_id: str):
    async with dbsession.connected() as conn:
        detail = await lorebooks.get_lorebook(conn, lorebook_id)
        if detail is None:
            raise HTTPException(404, "世界书不存在")
        exported = await lorebooks.export_st_lorebook(conn, lorebook_id)
    safe_name = quote(f"{detail['name']}.worldinfo.json", safe=".-_")
    return Response(
        content=json.dumps(exported, ensure_ascii=False, indent=2).encode("utf-8"),
        media_type="application/json; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_name}"},
    )


class LorebookEntriesBatchToggleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


@router.put("/lorebooks/{lorebook_id}/entries/batch-toggle")
async def batch_toggle_lorebook_entries(lorebook_id: str, body: LorebookEntriesBatchToggleIn) -> Dict[str, int]:
    async with dbsession.connected() as conn:
        exists = await (await conn.execute("SELECT id FROM lorebooks WHERE id = ?", (lorebook_id,))).fetchone()
        if exists is None:
            raise HTTPException(404, "世界书不存在")
        cur = await conn.execute(
            "UPDATE lorebook_entries SET enabled = ? WHERE lorebook_id = ?",
            (int(bool(body.enabled)), lorebook_id),
        )
        await conn.execute("UPDATE lorebooks SET updated_at = ? WHERE id = ?", (lorebooks.store.now(), lorebook_id))
        await conn.commit()
    return {"updated": cur.rowcount}


@router.post("/lorebooks/{lorebook_id}/entries", response_model=LoreEntryOut, status_code=201)
async def add_lorebook_entry(lorebook_id: str, body: LoreEntryIn):
    async with dbsession.connected() as conn:
        entry = await lorebooks.upsert_entry(conn, lorebook_id, body.model_dump(exclude_none=True))
    if entry is None:
        raise HTTPException(404, "世界书不存在")
    return entry


@router.patch("/lorebooks/{lorebook_id}/entries/{entry_id}", response_model=LoreEntryOut)
async def update_lorebook_entry(lorebook_id: str, entry_id: str, body: LoreEntryPatch):
    async with dbsession.connected() as conn:
        raw = {k: getattr(body, k) for k in body.model_fields_set}
        entry = await lorebooks.upsert_entry(conn, lorebook_id, raw, entry_id=entry_id)
    if entry is None:
        raise HTTPException(404, "世界书条目不存在")
    return entry


@router.delete("/lorebooks/{lorebook_id}/entries/{entry_id}", status_code=204)
async def delete_lorebook_entry(lorebook_id: str, entry_id: str):
    async with dbsession.connected() as conn:
        ok = await lorebooks.delete_entry(conn, lorebook_id, entry_id)
    if not ok:
        raise HTTPException(404, "世界书条目不存在")


@router.post("/lorebooks/{lorebook_id}/test", response_model=LorebookTestOut)
async def test_lorebook(lorebook_id: str, body: LorebookTestIn):
    async with dbsession.connected() as conn:
        detail = await lorebooks.get_lorebook(conn, lorebook_id)
    if detail is None:
        raise HTTPException(404, "世界书不存在")
    msgs = list(body.messages)
    if body.text.strip():
        msgs.append({"role": "user", "content": body.text})
    return lorebooks.simulate_lorebook(
        detail,
        messages=msgs,
        current_turn=body.current_turn,
        seed=body.seed,
        extra_scan_text=body.extra_scan_text,
        user_name=body.user_name,
        char_name=body.char_name,
    )
