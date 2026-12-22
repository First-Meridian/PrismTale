"""App-level settings surface (currently: global macros)."""

from __future__ import annotations

from typing import Any, Dict, Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ..db import session as dbsession, store
from ..services import macro_hints
from ..services.context import SUMMARY_PROMPT_TEMPLATES
from ..services.settings import (
    DEFAULT_LOG_RETENTION_TURNS,
    load_global_macros,
    load_identity,
    load_preferences,
    save_global_macros,
    save_identity,
    save_preferences,
)

router = APIRouter(tags=["settings"])


class CharacterEntry(BaseModel):
    name: str = ""
    profile: str = ""


class IdentityIn(BaseModel):
    user_name: str = Field(default="")
    characters: list[CharacterEntry] = Field(default_factory=list)


class IdentityOut(BaseModel):
    user_name: str
    characters: list[CharacterEntry]
    #: derived, kept so older callers/tests keep working
    char_names: list[str]


class MacrosIn(BaseModel):
    macros: Dict[str, str] = Field(default_factory=dict)


class MacrosOut(BaseModel):
    macros: Dict[str, str] = Field(default_factory=dict)


class MacroHint(BaseModel):
    name: str
    description: str = ""
    example: str = ""


class MacroHintsOut(BaseModel):
    items: list[MacroHint] = Field(default_factory=list)


class PreferencesIn(BaseModel):
    log_retention_turns: Optional[int] = Field(default=None, ge=0, le=5000)
    allow_external_media: Optional[bool] = None
    enable_html_render: Optional[bool] = None
    enable_iframe_sandbox: Optional[bool] = None
    iframe_render_depth: Optional[int] = Field(default=None, ge=0, le=50)
    summary_provider_id: Optional[str] = Field(default=None, max_length=120)
    summary_model: Optional[str] = Field(default=None, max_length=200)
    summary_prompt: Optional[str] = Field(default=None, max_length=20000)
    summary_max_tokens: Optional[int] = Field(default=None, ge=128, le=32768)
    summary_temperature: Optional[float] = Field(default=None, ge=0.0, le=2.0)
    auto_summarize: Optional[bool] = None
    auto_summarize_turns: Optional[int] = Field(default=None, ge=1, le=500)
    auto_summarize_token_ratio: Optional[float] = Field(default=None, ge=0.2, le=0.95)
    summary_keep_turns: Optional[int] = Field(default=None, ge=1, le=10000)
    summary_inject_position: Optional[Literal["history_top", "before_char", "after_char", "depth"]] = None
    summary_inject_depth: Optional[int] = Field(default=None, ge=0, le=999)
    summary_inject_role: Optional[Literal["system", "user", "assistant"]] = None
    summary_inject_template: Optional[str] = Field(default=None, max_length=4000)
    summary_scan_lorebooks: Optional[bool] = None
    summary_mode: Optional[Literal["rolling", "layered"]] = None
    summary_protocol: Optional[Literal["tool", "plain"]] = None
    summary_auto_retry_limit: Optional[int] = Field(default=None, ge=0, le=10)
    summary_chunk_turns: Optional[int] = Field(default=None, ge=1, le=200)
    summary_context_chunks: Optional[int] = Field(default=None, ge=0, le=20)
    summary_active_chunks: Optional[int] = Field(default=None, ge=1, le=50)
    summary_auto_archive: Optional[bool] = None
    summary_memory_token_budget: Optional[int] = Field(default=None, ge=0, le=50000)


class PreferencesOut(BaseModel):
    log_retention_turns: int
    allow_external_media: bool = False
    enable_html_render: bool = True
    enable_iframe_sandbox: bool = True
    iframe_render_depth: int = 4
    summary_provider_id: Optional[str] = None
    summary_model: Optional[str] = None
    summary_prompt: str = ""
    summary_max_tokens: Optional[int] = None
    summary_temperature: Optional[float] = None
    auto_summarize: bool = False
    auto_summarize_turns: int = 8
    auto_summarize_token_ratio: Optional[float] = 0.75
    summary_keep_turns: int = 6
    summary_inject_position: Literal["history_top", "before_char", "after_char", "depth"] = "history_top"
    summary_inject_depth: int = 4
    summary_inject_role: Literal["system", "user", "assistant"] = "system"
    summary_inject_template: str = ""
    summary_scan_lorebooks: bool = False
    summary_mode: Literal["rolling", "layered"] = "rolling"
    summary_protocol: Literal["tool", "plain"] = "tool"
    summary_auto_retry_limit: int = 3
    summary_chunk_turns: int = 8
    summary_context_chunks: int = 2
    summary_active_chunks: int = 4
    summary_auto_archive: bool = False
    summary_memory_token_budget: int = 2000
    summary_prompt_templates: Dict[str, str] = Field(default_factory=lambda: dict(SUMMARY_PROMPT_TEMPLATES))
    pruned_logs: int = 0


@router.get("/settings/macro-hints", response_model=MacroHintsOut)
async def get_macro_hints() -> Dict[str, Any]:
    return {"items": macro_hints.items()}


@router.get("/settings/macros", response_model=MacrosOut)
async def get_macros() -> Dict[str, Dict[str, str]]:
    async with dbsession.connected() as conn:
        return {"macros": await load_global_macros(conn)}


@router.put("/settings/macros", response_model=MacrosOut)
async def put_macros(body: MacrosIn) -> Dict[str, Dict[str, str]]:
    async with dbsession.connected() as conn:
        return {"macros": await save_global_macros(conn, body.macros)}


@router.get("/settings/identity", response_model=IdentityOut)
async def get_identity() -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        identity = await load_identity(conn)
    return {
        "user_name": identity["user_name"],
        "characters": identity["characters"],
        "char_names": [item["name"] for item in identity["characters"]],
    }


@router.put("/settings/identity", response_model=IdentityOut)
async def put_identity(body: IdentityIn) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        saved = await save_identity(
            conn,
            user_name=body.user_name,
            characters=[item.model_dump() for item in body.characters],
        )
    return {
        "user_name": saved["user_name"],
        "characters": saved["characters"],
        "char_names": [item["name"] for item in saved["characters"]],
    }


@router.get("/settings/preferences", response_model=PreferencesOut)
async def get_preferences() -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        prefs = await load_preferences(conn)
    return {**prefs, "summary_prompt_templates": dict(SUMMARY_PROMPT_TEMPLATES), "pruned_logs": 0}


@router.put("/settings/preferences", response_model=PreferencesOut)
async def put_preferences(body: PreferencesIn) -> Dict[str, Any]:
    fields_set = body.model_fields_set
    kwargs: Dict[str, Any] = {
        "log_retention_turns": body.log_retention_turns,
        "allow_external_media": body.allow_external_media,
        "enable_html_render": body.enable_html_render,
        "enable_iframe_sandbox": body.enable_iframe_sandbox,
        "iframe_render_depth": body.iframe_render_depth,
    }
    for key in (
        "summary_provider_id",
        "summary_model",
        "summary_prompt",
        "summary_max_tokens",
        "summary_temperature",
        "auto_summarize",
        "auto_summarize_turns",
        "auto_summarize_token_ratio",
        "summary_keep_turns",
        "summary_inject_position",
        "summary_inject_depth",
        "summary_inject_role",
        "summary_inject_template",
        "summary_scan_lorebooks",
        "summary_mode",
        "summary_protocol",
        "summary_auto_retry_limit",
        "summary_chunk_turns",
        "summary_context_chunks",
        "summary_active_chunks",
        "summary_auto_archive",
        "summary_memory_token_budget",
    ):
        if key in fields_set:
            kwargs[key] = getattr(body, key)
    async with dbsession.connected() as conn:
        if "summary_provider_id" in fields_set and body.summary_provider_id and body.summary_provider_id.strip():
            provider = await store.get_provider(conn, body.summary_provider_id.strip())
            if not provider:
                raise HTTPException(400, "摘要供应商不存在")
        saved = await save_preferences(conn, **kwargs)
        pruned = (
            await store.prune_all_logs(conn, saved["log_retention_turns"])
            if body.log_retention_turns is not None
            else 0
        )
    return {**saved, "summary_prompt_templates": dict(SUMMARY_PROMPT_TEMPLATES), "pruned_logs": pruned}
