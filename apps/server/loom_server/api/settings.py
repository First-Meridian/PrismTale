"""App-level settings surface (currently: global macros)."""

from __future__ import annotations

from typing import Any, Dict

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ..db import session as dbsession, store
from ..services import macro_hints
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
    log_retention_turns: int = Field(default=DEFAULT_LOG_RETENTION_TURNS, ge=0, le=5000)


class PreferencesOut(BaseModel):
    log_retention_turns: int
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
    return {"log_retention_turns": prefs["log_retention_turns"], "pruned_logs": 0}


@router.put("/settings/preferences", response_model=PreferencesOut)
async def put_preferences(body: PreferencesIn) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        saved = await save_preferences(conn, log_retention_turns=body.log_retention_turns)
        pruned = await store.prune_all_logs(conn, saved["log_retention_turns"])
    return {"log_retention_turns": saved["log_retention_turns"], "pruned_logs": pruned}
