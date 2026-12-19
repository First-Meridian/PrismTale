"""Multi-scope SillyTavern-compatible Regex rules CRUD, folder toggle, import/export & test API."""
from __future__ import annotations

import json
from typing import Any, Dict, List, Literal, Optional
from urllib.parse import quote

from fastapi import APIRouter, Body, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from prompt_engine import RegexRule

from ..db import session as dbsession
from ..services import regex_rules

router = APIRouter(tags=["regex_rules"])
RegexOwnerKind = Literal["global", "preset", "character"]


class RegexRuleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=200)
    find_regex: str = Field(min_length=1, max_length=10000)
    replace_string: str = Field(default="", max_length=100000)
    trim_strings: List[str] = Field(default_factory=list, max_length=50)
    placement: List[int] = Field(default_factory=lambda: [2], min_length=1, max_length=10)
    enabled: bool = True
    markdown_only: bool = False
    prompt_only: bool = False
    run_on_edit: bool = False
    substitute_regex: int = Field(default=0, ge=0, le=2)
    min_depth: Optional[int] = Field(default=None, ge=0)
    max_depth: Optional[int] = Field(default=None, ge=0)
    sort_order: int = Field(default=0, ge=0)
    folder: str = Field(default="", max_length=200)
    owner_kind: RegexOwnerKind = "global"
    owner_id: Optional[str] = None


class RegexRulePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    find_regex: Optional[str] = Field(default=None, min_length=1, max_length=10000)
    replace_string: Optional[str] = Field(default=None, max_length=100000)
    trim_strings: Optional[List[str]] = Field(default=None, max_length=50)
    placement: Optional[List[int]] = Field(default=None, min_length=1, max_length=10)
    enabled: Optional[bool] = None
    markdown_only: Optional[bool] = None
    prompt_only: Optional[bool] = None
    run_on_edit: Optional[bool] = None
    substitute_regex: Optional[int] = Field(default=None, ge=0, le=2)
    min_depth: Optional[int] = Field(default=None, ge=0)
    max_depth: Optional[int] = Field(default=None, ge=0)
    sort_order: Optional[int] = Field(default=None, ge=0)
    folder: Optional[str] = Field(default=None, max_length=200)
    owner_kind: Optional[RegexOwnerKind] = None
    owner_id: Optional[str] = None


class RegexRuleOut(BaseModel):
    id: str
    name: str
    find_regex: str
    replace_string: str = ""
    trim_strings: List[str] = Field(default_factory=list)
    placement: List[int] = Field(default_factory=lambda: [2])
    disabled: bool = False
    enabled: bool = True
    markdown_only: bool = False
    prompt_only: bool = False
    run_on_edit: bool = False
    substitute_regex: int = 0
    min_depth: Optional[int] = None
    max_depth: Optional[int] = None
    sort_order: int = 0
    folder: str = ""
    owner_kind: str = "global"
    owner_id: Optional[str] = None
    created_at: int = 0
    updated_at: int = 0


class RegexRuleListOut(BaseModel):
    items: List[RegexRuleOut] = Field(default_factory=list)


class RegexFolderToggleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    folder: str = Field(max_length=200)
    enabled: bool
    owner_kind: RegexOwnerKind = "global"
    owner_id: Optional[str] = None


class RegexTestIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = ""
    placement: int = Field(default=2, ge=1, le=6)
    channel: Literal["prompt", "display", "persist"] = "display"
    depth: int = Field(default=0, ge=0)
    user_name: str = "User"
    char_name: str = "Assistant"
    rule_ids: Optional[List[str]] = None
    inline_rule: Optional[RegexRuleIn] = None


class RegexTestOut(BaseModel):
    output: str
    changed: bool


@router.get("/regex-rules", response_model=RegexRuleListOut)
async def list_regex_rules(
    owner_kind: Optional[RegexOwnerKind] = Query(default=None),
    owner_id: Optional[str] = Query(default=None),
    folder: Optional[str] = Query(default=None),
):
    async with dbsession.connected() as conn:
        return {"items": await regex_rules.list_rules(conn, owner_kind=owner_kind, owner_id=owner_id, folder=folder)}


@router.post("/regex-rules", response_model=RegexRuleOut, status_code=201)
async def create_regex_rule(body: RegexRuleIn):
    async with dbsession.connected() as conn:
        raw = body.model_dump()
        raw["disabled"] = not body.enabled
        return await regex_rules.create_rule(conn, raw)


@router.post("/regex-rules/import", response_model=RegexRuleListOut, status_code=201)
async def import_regex_rules(
    payload: Any = Body(...),
    owner_kind: RegexOwnerKind = Query(default="global"),
    owner_id: Optional[str] = Query(default=None),
    folder: str = Query(default="", max_length=200),
):
    async with dbsession.connected() as conn:
        try:
            items = await regex_rules.import_st_rules(
                conn,
                payload,
                owner_kind=owner_kind,
                owner_id=owner_id,
                folder=folder,
            )
        except (ValueError, TypeError) as exc:
            raise HTTPException(422, f"正则导入失败：{exc}") from exc
    return {"items": items}


@router.get("/regex-rules/export")
async def export_regex_rules(
    owner_kind: Optional[RegexOwnerKind] = Query(default=None),
    owner_id: Optional[str] = Query(default=None),
    folder: Optional[str] = Query(default=None),
):
    async with dbsession.connected() as conn:
        exported = await regex_rules.export_st_rules(conn, owner_kind=owner_kind, owner_id=owner_id, folder=folder)
    filename = f"regex-{folder or owner_kind or 'all'}.json"
    safe_name = quote(filename, safe=".-_")
    return Response(
        content=json.dumps(exported, ensure_ascii=False, indent=2).encode("utf-8"),
        media_type="application/json; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_name}"},
    )


@router.put("/regex-rules/folder-toggle")
async def toggle_regex_folder(body: RegexFolderToggleIn) -> Dict[str, int]:
    async with dbsession.connected() as conn:
        updated = await regex_rules.toggle_folder(
            conn,
            folder=body.folder,
            enabled=body.enabled,
            owner_kind=body.owner_kind,
            owner_id=body.owner_id,
        )
    return {"updated": updated}


@router.post("/regex-rules/test", response_model=RegexTestOut)
async def test_regex_rules(body: RegexTestIn):
    rules: List[RegexRule] = []
    if body.inline_rule is not None:
        raw = body.inline_rule.model_dump()
        raw["disabled"] = not body.inline_rule.enabled
        rules = [RegexRule.from_dict(raw)]
    else:
        async with dbsession.connected() as conn:
            all_items = (
                await regex_rules.list_rules(conn)
                if body.rule_ids is not None
                else await regex_rules.list_rules(conn, owner_kind="global")
            )
        if body.rule_ids is not None:
            wanted = set(body.rule_ids)
            all_items = [item for item in all_items if item["id"] in wanted]
        rules = [RegexRule.from_dict(item) for item in all_items]
    output = regex_rules.test_rules_preview(
        body.text,
        rules,
        placement=body.placement,
        channel=body.channel,
        depth=body.depth,
        user_name=body.user_name,
        char_name=body.char_name,
    )
    return {"output": output, "changed": output != body.text}


@router.patch("/regex-rules/{rule_id}", response_model=RegexRuleOut)
async def patch_regex_rule(rule_id: str, body: RegexRulePatch):
    async with dbsession.connected() as conn:
        patch = {k: getattr(body, k) for k in body.model_fields_set}
        updated = await regex_rules.update_rule(conn, rule_id, patch)
    if updated is None:
        raise HTTPException(404, "正则规则不存在")
    return updated


@router.delete("/regex-rules/{rule_id}", status_code=204)
async def delete_regex_rule(rule_id: str):
    async with dbsession.connected() as conn:
        ok = await regex_rules.delete_rule(conn, rule_id)
    if not ok:
        raise HTTPException(404, "正则规则不存在")
