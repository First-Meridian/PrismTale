"""App-level settings that must reach the assembler (M7).

Global macros exist because a preset imported from another host often references
macros *that host* provided (``{{current_chapter_file}}``, ``{{target_length}}`` …).
Leaving them as literal text makes the payload look like a fake prompt, so the
resolution order is:

    builtins  >  preset.macros  >  global macros  >  preset.vars  >  unknown (verbatim)

Preset values always win: a preset that defines its own value must not be
overridden by an app-wide default.
"""

from __future__ import annotations

import json
from typing import Any, Dict, List

import aiosqlite

from prompt_engine import Pipeline
from prompt_engine.constants import DEFAULT_CHAR_NAME, DEFAULT_USER_NAME

from ..db import store

GLOBAL_MACROS_KEY = "macros"
IDENTITY_KEY = "identity"
PREFERENCES_KEY = "preferences"
DEFAULT_LOG_RETENTION_TURNS = 20
DEFAULT_ALLOW_EXTERNAL_MEDIA = False
DEFAULT_ENABLE_HTML_RENDER = True
DEFAULT_ENABLE_IFRAME_SANDBOX = True
DEFAULT_IFRAME_RENDER_DEPTH = 4


def default_preferences() -> Dict[str, Any]:
    return {
        "log_retention_turns": DEFAULT_LOG_RETENTION_TURNS,
        "allow_external_media": DEFAULT_ALLOW_EXTERNAL_MEDIA,
        "enable_html_render": DEFAULT_ENABLE_HTML_RENDER,
        "enable_iframe_sandbox": DEFAULT_ENABLE_IFRAME_SANDBOX,
        "iframe_render_depth": DEFAULT_IFRAME_RENDER_DEPTH,
    }


def default_identity() -> Dict[str, Any]:
    return {
        "user_name": DEFAULT_USER_NAME,
        "characters": [{"name": DEFAULT_CHAR_NAME, "profile": ""}],
    }


def _normalise_characters(raw: Any) -> List[Dict[str, str]]:
    """Accept both the v1 ``char_names`` list and the v2 ``characters`` objects."""
    characters: List[Dict[str, str]] = []
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, dict):
                name = str(item.get("name") or "").strip()
                profile = str(item.get("profile") or "")
                if name:
                    characters.append({"name": name, "profile": profile})
            else:
                name = str(item).strip()
                if name:
                    characters.append({"name": name, "profile": ""})
    return characters or [{"name": DEFAULT_CHAR_NAME, "profile": ""}]


async def load_identity(conn: aiosqlite.Connection) -> Dict[str, Any]:
    """Reader name + cast. ``{{char}}`` is characters[0]; profiles feed {{char_profile}}."""
    raw = await store.get_setting(conn, IDENTITY_KEY)
    if not raw:
        return default_identity()
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return default_identity()
    if not isinstance(parsed, dict):
        return default_identity()

    user_name = str(parsed.get("user_name") or "").strip() or DEFAULT_USER_NAME
    source = parsed.get("characters")
    if source is None:
        source = parsed.get("char_names") or []
    return {"user_name": user_name, "characters": _normalise_characters(source)}


async def save_identity(
    conn: aiosqlite.Connection, *, user_name: str, characters: List[Any]
) -> Dict[str, Any]:
    cleaned = {
        "user_name": str(user_name or "").strip() or DEFAULT_USER_NAME,
        "characters": _normalise_characters(characters),
    }
    await store.set_setting(conn, IDENTITY_KEY, json.dumps(cleaned, ensure_ascii=False))
    return cleaned


def char_names_of(identity: Dict[str, Any]) -> List[str]:
    return [item["name"] for item in identity.get("characters") or []] or [DEFAULT_CHAR_NAME]


def char_profiles_of(identity: Dict[str, Any]) -> List[str]:
    return [item.get("profile") or "" for item in identity.get("characters") or []]


def merge_global_macros(pipeline: Pipeline, globals_: Dict[str, str]) -> Pipeline:
    if not globals_:
        return pipeline
    merged = dict(globals_)
    merged.update(pipeline.macros or {})  # preset wins
    pipeline.macros = merged
    return pipeline


async def load_global_macros(conn: aiosqlite.Connection) -> Dict[str, str]:
    raw = await store.get_setting(conn, GLOBAL_MACROS_KEY)
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    if not isinstance(parsed, dict):
        return {}
    return {str(key): str(value) for key, value in parsed.items()}


async def save_global_macros(
    conn: aiosqlite.Connection, macros: Dict[str, Any], *, commit: bool = True
) -> Dict[str, str]:
    cleaned = {str(key).strip(): str(value) for key, value in macros.items() if str(key).strip()}
    await store.set_setting(conn, GLOBAL_MACROS_KEY, json.dumps(cleaned, ensure_ascii=False), commit=commit)
    return cleaned


async def load_preferences(conn: aiosqlite.Connection) -> Dict[str, Any]:
    defaults = default_preferences()
    raw = await store.get_setting(conn, PREFERENCES_KEY)
    if not raw:
        return defaults
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return defaults
    if not isinstance(parsed, dict):
        return defaults
    turns = parsed.get("log_retention_turns", DEFAULT_LOG_RETENTION_TURNS)
    try:
        clamped = max(0, min(5000, int(turns)))
    except (TypeError, ValueError):
        clamped = DEFAULT_LOG_RETENTION_TURNS
    raw_depth = parsed.get("iframe_render_depth", DEFAULT_IFRAME_RENDER_DEPTH)
    try:
        clamped_depth = max(0, min(50, int(raw_depth)))
    except (TypeError, ValueError):
        clamped_depth = DEFAULT_IFRAME_RENDER_DEPTH
    return {
        "log_retention_turns": clamped,
        "allow_external_media": bool(parsed.get("allow_external_media", DEFAULT_ALLOW_EXTERNAL_MEDIA)),
        "enable_html_render": bool(parsed.get("enable_html_render", DEFAULT_ENABLE_HTML_RENDER)),
        "enable_iframe_sandbox": bool(parsed.get("enable_iframe_sandbox", DEFAULT_ENABLE_IFRAME_SANDBOX)),
        "iframe_render_depth": clamped_depth,
    }


async def save_preferences(
    conn: aiosqlite.Connection,
    *,
    log_retention_turns: int | None = None,
    allow_external_media: bool | None = None,
    enable_html_render: bool | None = None,
    enable_iframe_sandbox: bool | None = None,
    iframe_render_depth: int | None = None,
) -> Dict[str, Any]:
    current = await load_preferences(conn)
    if log_retention_turns is not None:
        current["log_retention_turns"] = max(0, min(5000, int(log_retention_turns)))
    if allow_external_media is not None:
        current["allow_external_media"] = bool(allow_external_media)
    if enable_html_render is not None:
        current["enable_html_render"] = bool(enable_html_render)
    if enable_iframe_sandbox is not None:
        current["enable_iframe_sandbox"] = bool(enable_iframe_sandbox)
    if iframe_render_depth is not None:
        current["iframe_render_depth"] = max(0, min(50, int(iframe_render_depth)))
    await store.set_setting(conn, PREFERENCES_KEY, json.dumps(current, ensure_ascii=False))
    return current
