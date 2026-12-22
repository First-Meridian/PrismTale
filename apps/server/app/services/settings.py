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
from .context import (
    DEFAULT_AUTO_SUMMARIZE_TOKEN_RATIO,
    DEFAULT_AUTO_SUMMARIZE_TURNS,
    DEFAULT_SUMMARY_ACTIVE_CHUNKS,
    DEFAULT_SUMMARY_AUTO_RETRY_LIMIT,
    DEFAULT_SUMMARY_CHUNK_TURNS,
    DEFAULT_SUMMARY_CONTEXT_CHUNKS,
    DEFAULT_SUMMARY_INJECT_DEPTH,
    DEFAULT_SUMMARY_INJECT_POSITION,
    DEFAULT_SUMMARY_INJECT_ROLE,
    DEFAULT_SUMMARY_KEEP_TURNS,
    DEFAULT_SUMMARY_MEMORY_TOKEN_BUDGET,
    DEFAULT_SUMMARY_MODE,
    DEFAULT_SUMMARY_PROTOCOL,
    SUMMARY_INJECT_POSITIONS,
    SUMMARY_INJECT_ROLES,
    SUMMARY_MODES,
    SUMMARY_PROTOCOLS,
)

GLOBAL_MACROS_KEY = "macros"
IDENTITY_KEY = "identity"
PREFERENCES_KEY = "preferences"
DEFAULT_LOG_RETENTION_TURNS = 20
DEFAULT_ALLOW_EXTERNAL_MEDIA = False
DEFAULT_ENABLE_HTML_RENDER = True
DEFAULT_ENABLE_IFRAME_SANDBOX = True
DEFAULT_IFRAME_RENDER_DEPTH = 4
_UNSET = object()


def default_preferences() -> Dict[str, Any]:
    return {
        "log_retention_turns": DEFAULT_LOG_RETENTION_TURNS,
        "allow_external_media": DEFAULT_ALLOW_EXTERNAL_MEDIA,
        "enable_html_render": DEFAULT_ENABLE_HTML_RENDER,
        "enable_iframe_sandbox": DEFAULT_ENABLE_IFRAME_SANDBOX,
        "iframe_render_depth": DEFAULT_IFRAME_RENDER_DEPTH,
        "summary_provider_id": None,
        "summary_model": None,
        "summary_prompt": "",
        "summary_max_tokens": None,
        "summary_temperature": None,
        "auto_summarize": False,
        "auto_summarize_turns": DEFAULT_AUTO_SUMMARIZE_TURNS,
        "auto_summarize_token_ratio": DEFAULT_AUTO_SUMMARIZE_TOKEN_RATIO,
        "summary_keep_turns": DEFAULT_SUMMARY_KEEP_TURNS,
        "summary_inject_position": DEFAULT_SUMMARY_INJECT_POSITION,
        "summary_inject_depth": DEFAULT_SUMMARY_INJECT_DEPTH,
        "summary_inject_role": DEFAULT_SUMMARY_INJECT_ROLE,
        "summary_inject_template": "",
        "summary_scan_lorebooks": False,
        "summary_mode": DEFAULT_SUMMARY_MODE,
        "summary_protocol": DEFAULT_SUMMARY_PROTOCOL,
        "summary_auto_retry_limit": DEFAULT_SUMMARY_AUTO_RETRY_LIMIT,
        "summary_chunk_turns": DEFAULT_SUMMARY_CHUNK_TURNS,
        "summary_context_chunks": DEFAULT_SUMMARY_CONTEXT_CHUNKS,
        "summary_active_chunks": DEFAULT_SUMMARY_ACTIVE_CHUNKS,
        "summary_auto_archive": False,
        "summary_memory_token_budget": DEFAULT_SUMMARY_MEMORY_TOKEN_BUDGET,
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
    raw_sum_tokens = parsed.get("summary_max_tokens")
    sum_max_tokens: int | None = None
    if raw_sum_tokens is not None and raw_sum_tokens != "":
        try:
            sum_max_tokens = max(128, min(32768, int(raw_sum_tokens)))
        except (TypeError, ValueError):
            sum_max_tokens = None
    raw_sum_temp = parsed.get("summary_temperature")
    sum_temperature: float | None = None
    if raw_sum_temp is not None and raw_sum_temp != "":
        try:
            sum_temperature = max(0.0, min(2.0, float(raw_sum_temp)))
        except (TypeError, ValueError):
            sum_temperature = None
    raw_sum_provider = parsed.get("summary_provider_id")
    sum_provider_id = str(raw_sum_provider).strip() if isinstance(raw_sum_provider, str) else ""
    raw_sum_model = parsed.get("summary_model")
    sum_model = str(raw_sum_model).strip() if isinstance(raw_sum_model, str) else ""
    raw_sum_prompt = parsed.get("summary_prompt")
    sum_prompt = str(raw_sum_prompt) if isinstance(raw_sum_prompt, str) else ""
    raw_auto_turns = parsed.get("auto_summarize_turns", DEFAULT_AUTO_SUMMARIZE_TURNS)
    try:
        auto_turns = max(1, min(500, int(raw_auto_turns)))
    except (TypeError, ValueError):
        auto_turns = DEFAULT_AUTO_SUMMARIZE_TURNS
    raw_auto_ratio = parsed.get("auto_summarize_token_ratio", DEFAULT_AUTO_SUMMARIZE_TOKEN_RATIO)
    auto_ratio: float | None = DEFAULT_AUTO_SUMMARIZE_TOKEN_RATIO
    if raw_auto_ratio is None or raw_auto_ratio == "":
        auto_ratio = None
    else:
        try:
            auto_ratio = max(0.2, min(0.95, float(raw_auto_ratio)))
        except (TypeError, ValueError):
            auto_ratio = DEFAULT_AUTO_SUMMARIZE_TOKEN_RATIO
    raw_keep = parsed.get("summary_keep_turns", DEFAULT_SUMMARY_KEEP_TURNS)
    try:
        keep_turns = max(1, min(10000, int(raw_keep)))
    except (TypeError, ValueError):
        keep_turns = DEFAULT_SUMMARY_KEEP_TURNS
    raw_pos = str(parsed.get("summary_inject_position") or DEFAULT_SUMMARY_INJECT_POSITION)
    inject_pos = raw_pos if raw_pos in SUMMARY_INJECT_POSITIONS else DEFAULT_SUMMARY_INJECT_POSITION
    raw_inject_depth = parsed.get("summary_inject_depth", DEFAULT_SUMMARY_INJECT_DEPTH)
    try:
        inject_depth = max(0, min(999, int(raw_inject_depth)))
    except (TypeError, ValueError):
        inject_depth = DEFAULT_SUMMARY_INJECT_DEPTH
    raw_role = str(parsed.get("summary_inject_role") or DEFAULT_SUMMARY_INJECT_ROLE)
    inject_role = raw_role if raw_role in SUMMARY_INJECT_ROLES else DEFAULT_SUMMARY_INJECT_ROLE
    raw_tpl = parsed.get("summary_inject_template")
    inject_template = str(raw_tpl) if isinstance(raw_tpl, str) else ""
    raw_mode = str(parsed.get("summary_mode") or DEFAULT_SUMMARY_MODE)
    sum_mode = raw_mode if raw_mode in SUMMARY_MODES else DEFAULT_SUMMARY_MODE
    raw_protocol = str(parsed.get("summary_protocol") or DEFAULT_SUMMARY_PROTOCOL)
    sum_protocol = raw_protocol if raw_protocol in SUMMARY_PROTOCOLS else DEFAULT_SUMMARY_PROTOCOL
    try:
        retry_limit = max(0, min(10, int(parsed.get("summary_auto_retry_limit", DEFAULT_SUMMARY_AUTO_RETRY_LIMIT))))
    except (TypeError, ValueError):
        retry_limit = DEFAULT_SUMMARY_AUTO_RETRY_LIMIT
    try:
        chunk_turns = max(1, min(200, int(parsed.get("summary_chunk_turns", DEFAULT_SUMMARY_CHUNK_TURNS))))
    except (TypeError, ValueError):
        chunk_turns = DEFAULT_SUMMARY_CHUNK_TURNS
    try:
        ctx_chunks = max(0, min(20, int(parsed.get("summary_context_chunks", DEFAULT_SUMMARY_CONTEXT_CHUNKS))))
    except (TypeError, ValueError):
        ctx_chunks = DEFAULT_SUMMARY_CONTEXT_CHUNKS
    try:
        active_chunks = max(1, min(50, int(parsed.get("summary_active_chunks", DEFAULT_SUMMARY_ACTIVE_CHUNKS))))
    except (TypeError, ValueError):
        active_chunks = DEFAULT_SUMMARY_ACTIVE_CHUNKS
    try:
        mem_budget = max(0, min(50000, int(parsed.get("summary_memory_token_budget", DEFAULT_SUMMARY_MEMORY_TOKEN_BUDGET))))
    except (TypeError, ValueError):
        mem_budget = DEFAULT_SUMMARY_MEMORY_TOKEN_BUDGET
    return {
        "log_retention_turns": clamped,
        "allow_external_media": bool(parsed.get("allow_external_media", DEFAULT_ALLOW_EXTERNAL_MEDIA)),
        "enable_html_render": bool(parsed.get("enable_html_render", DEFAULT_ENABLE_HTML_RENDER)),
        "enable_iframe_sandbox": bool(parsed.get("enable_iframe_sandbox", DEFAULT_ENABLE_IFRAME_SANDBOX)),
        "iframe_render_depth": clamped_depth,
        "summary_provider_id": sum_provider_id or None,
        "summary_model": sum_model or None,
        "summary_prompt": sum_prompt,
        "summary_max_tokens": sum_max_tokens,
        "summary_temperature": sum_temperature,
        "auto_summarize": bool(parsed.get("auto_summarize", False)),
        "auto_summarize_turns": auto_turns,
        "auto_summarize_token_ratio": auto_ratio,
        "summary_keep_turns": keep_turns,
        "summary_inject_position": inject_pos,
        "summary_inject_depth": inject_depth,
        "summary_inject_role": inject_role,
        "summary_inject_template": inject_template,
        "summary_scan_lorebooks": bool(parsed.get("summary_scan_lorebooks", False)),
        "summary_mode": sum_mode,
        "summary_protocol": sum_protocol,
        "summary_auto_retry_limit": retry_limit,
        "summary_chunk_turns": chunk_turns,
        "summary_context_chunks": ctx_chunks,
        "summary_active_chunks": active_chunks,
        "summary_auto_archive": bool(parsed.get("summary_auto_archive", False)),
        "summary_memory_token_budget": mem_budget,
    }


async def save_preferences(
    conn: aiosqlite.Connection,
    *,
    log_retention_turns: int | None = None,
    allow_external_media: bool | None = None,
    enable_html_render: bool | None = None,
    enable_iframe_sandbox: bool | None = None,
    iframe_render_depth: int | None = None,
    summary_provider_id: Any = _UNSET,
    summary_model: Any = _UNSET,
    summary_prompt: Any = _UNSET,
    summary_max_tokens: Any = _UNSET,
    summary_temperature: Any = _UNSET,
    auto_summarize: Any = _UNSET,
    auto_summarize_turns: Any = _UNSET,
    auto_summarize_token_ratio: Any = _UNSET,
    summary_keep_turns: Any = _UNSET,
    summary_inject_position: Any = _UNSET,
    summary_inject_depth: Any = _UNSET,
    summary_inject_role: Any = _UNSET,
    summary_inject_template: Any = _UNSET,
    summary_scan_lorebooks: Any = _UNSET,
    summary_mode: Any = _UNSET,
    summary_protocol: Any = _UNSET,
    summary_auto_retry_limit: Any = _UNSET,
    summary_chunk_turns: Any = _UNSET,
    summary_context_chunks: Any = _UNSET,
    summary_active_chunks: Any = _UNSET,
    summary_auto_archive: Any = _UNSET,
    summary_memory_token_budget: Any = _UNSET,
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
    if summary_provider_id is not _UNSET:
        cleaned_pid = str(summary_provider_id).strip() if isinstance(summary_provider_id, str) else ""
        current["summary_provider_id"] = cleaned_pid or None
    if summary_model is not _UNSET:
        cleaned_model = str(summary_model).strip() if isinstance(summary_model, str) else ""
        current["summary_model"] = cleaned_model or None
    if summary_prompt is not _UNSET:
        current["summary_prompt"] = str(summary_prompt or "")
    if summary_max_tokens is not _UNSET:
        current["summary_max_tokens"] = (
            max(128, min(32768, int(summary_max_tokens)))
            if summary_max_tokens is not None and summary_max_tokens != ""
            else None
        )
    if summary_temperature is not _UNSET:
        current["summary_temperature"] = (
            max(0.0, min(2.0, float(summary_temperature)))
            if summary_temperature is not None and summary_temperature != ""
            else None
        )
    if auto_summarize is not _UNSET:
        current["auto_summarize"] = bool(auto_summarize)
    if auto_summarize_turns is not _UNSET and auto_summarize_turns is not None:
        current["auto_summarize_turns"] = max(1, min(500, int(auto_summarize_turns)))
    if auto_summarize_token_ratio is not _UNSET:
        current["auto_summarize_token_ratio"] = (
            max(0.2, min(0.95, float(auto_summarize_token_ratio)))
            if auto_summarize_token_ratio is not None and auto_summarize_token_ratio != ""
            else None
        )
    if summary_keep_turns is not _UNSET and summary_keep_turns is not None:
        current["summary_keep_turns"] = max(1, min(10000, int(summary_keep_turns)))
    if summary_inject_position is not _UNSET and summary_inject_position in SUMMARY_INJECT_POSITIONS:
        current["summary_inject_position"] = str(summary_inject_position)
    if summary_inject_depth is not _UNSET and summary_inject_depth is not None:
        current["summary_inject_depth"] = max(0, min(999, int(summary_inject_depth)))
    if summary_inject_role is not _UNSET and summary_inject_role in SUMMARY_INJECT_ROLES:
        current["summary_inject_role"] = str(summary_inject_role)
    if summary_inject_template is not _UNSET:
        current["summary_inject_template"] = str(summary_inject_template or "")
    if summary_scan_lorebooks is not _UNSET:
        current["summary_scan_lorebooks"] = bool(summary_scan_lorebooks)
    if summary_mode is not _UNSET and summary_mode in SUMMARY_MODES:
        current["summary_mode"] = str(summary_mode)
    if summary_protocol is not _UNSET and summary_protocol in SUMMARY_PROTOCOLS:
        current["summary_protocol"] = str(summary_protocol)
    if summary_auto_retry_limit is not _UNSET and summary_auto_retry_limit is not None:
        current["summary_auto_retry_limit"] = max(0, min(10, int(summary_auto_retry_limit)))
    if summary_chunk_turns is not _UNSET and summary_chunk_turns is not None:
        current["summary_chunk_turns"] = max(1, min(200, int(summary_chunk_turns)))
    if summary_context_chunks is not _UNSET and summary_context_chunks is not None:
        current["summary_context_chunks"] = max(0, min(20, int(summary_context_chunks)))
    if summary_active_chunks is not _UNSET and summary_active_chunks is not None:
        current["summary_active_chunks"] = max(1, min(50, int(summary_active_chunks)))
    if summary_auto_archive is not _UNSET:
        current["summary_auto_archive"] = bool(summary_auto_archive)
    if summary_memory_token_budget is not _UNSET and summary_memory_token_budget is not None:
        current["summary_memory_token_budget"] = max(0, min(50000, int(summary_memory_token_budget)))
    await store.set_setting(conn, PREFERENCES_KEY, json.dumps(current, ensure_ascii=False))
    return current
