"""Multi-scope SillyTavern-compatible Regex rule persistence, import/export & execution."""
from __future__ import annotations

import json
from typing import Any, Dict, List, Optional, Sequence

import aiosqlite
from prompt_engine import (
    RegexRule,
    apply_regex_rules,
    from_st_regex_scripts,
    to_st_regex_script,
)

from ..db import store


def _row_to_rule(row: Dict[str, Any]) -> RegexRule:
    placement = json.loads(row.get("placement") or "[2]")
    trim_strings = json.loads(row.get("trim_strings_json") or "[]")
    return RegexRule.from_dict({
        "id": row["id"],
        "name": row["name"],
        "find_regex": row["find"],
        "replace_string": row["replace"],
        "trim_strings": trim_strings,
        "placement": placement,
        "disabled": not bool(row.get("enabled", 1)),
        "markdown_only": bool(row.get("markdown_only", 0)),
        "prompt_only": bool(row.get("prompt_only", 0)),
        "run_on_edit": bool(row.get("run_on_edit", 0)),
        "substitute_regex": int(row.get("substitute_regex") or 0),
        "min_depth": row.get("min_depth"),
        "max_depth": row.get("max_depth"),
        "sort_order": int(row.get("sort_order") or 0),
        "folder": row.get("folder") or "",
        "owner_kind": row.get("owner_kind") or "global",
        "owner_id": row.get("owner_id"),
    })


def _row_public(row: Dict[str, Any]) -> Dict[str, Any]:
    rule = _row_to_rule(row)
    out = rule.to_dict()
    out["enabled"] = not rule.disabled
    out["created_at"] = int(row.get("created_at") or 0)
    out["updated_at"] = int(row.get("updated_at") or 0)
    return out


async def list_rules(
    conn: aiosqlite.Connection,
    *,
    owner_kind: Optional[str] = None,
    owner_id: Optional[str] = None,
    folder: Optional[str] = None,
) -> List[Dict[str, Any]]:
    sql = "SELECT * FROM regex_rules WHERE 1=1"
    params: List[Any] = []
    if owner_kind:
        sql += " AND owner_kind = ?"
        params.append(owner_kind)
    if owner_id is not None:
        sql += " AND owner_id = ?"
        params.append(owner_id)
    if folder is not None:
        sql += " AND folder = ?"
        params.append(folder)
    sql += " ORDER BY sort_order ASC, created_at ASC, id ASC"
    cur = await conn.execute(sql, params)
    rows = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    return [_row_public(r) for r in rows]


async def get_rule(conn: aiosqlite.Connection, rule_id: str) -> Optional[Dict[str, Any]]:
    cur = await conn.execute("SELECT * FROM regex_rules WHERE id = ?", (rule_id,))
    row = await cur.fetchone()
    await cur.close()
    return _row_public(dict(row)) if row else None


async def create_rule(
    conn: aiosqlite.Connection,
    raw: Dict[str, Any],
    *,
    commit: bool = True,
) -> Dict[str, Any]:
    rule = RegexRule.from_dict(raw)
    rule_id = store.new_id("rx")
    stamp = store.now()
    max_row = await (
        await conn.execute(
            "SELECT COALESCE(MAX(sort_order), 0) AS max_sort FROM regex_rules WHERE owner_kind = ? AND COALESCE(owner_id, '') = ?",
            (rule.owner_kind, rule.owner_id or ""),
        )
    ).fetchone()
    sort_order = rule.sort_order or (int(max_row["max_sort"] or 0) + 1)
    scope_legacy = rule.owner_kind if not rule.owner_id else f"{rule.owner_kind}:{rule.owner_id}"
    await conn.execute(
        "INSERT INTO regex_rules(id, name, find, replace, placement, enabled, scope, "
        "owner_kind, owner_id, trim_strings_json, markdown_only, prompt_only, run_on_edit, "
        "substitute_regex, min_depth, max_depth, sort_order, folder, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            rule_id,
            rule.name,
            rule.find_regex,
            rule.replace_string,
            json.dumps(rule.placement),
            int(not rule.disabled),
            scope_legacy,
            rule.owner_kind,
            rule.owner_id,
            json.dumps(rule.trim_strings, ensure_ascii=False),
            int(rule.markdown_only),
            int(rule.prompt_only),
            int(rule.run_on_edit),
            int(rule.substitute_regex),
            rule.min_depth,
            rule.max_depth,
            sort_order,
            rule.folder,
            stamp,
            stamp,
        ),
    )
    if commit:
        await conn.commit()
    res = await get_rule(conn, rule_id)
    assert res is not None
    return res


async def update_rule(
    conn: aiosqlite.Connection,
    rule_id: str,
    patch: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    existing = await get_rule(conn, rule_id)
    if existing is None:
        return None
    merged = {**existing, **patch, "id": rule_id}
    if "enabled" in patch and "disabled" not in patch:
        merged["disabled"] = not bool(patch["enabled"])
    rule = RegexRule.from_dict(merged)
    scope_legacy = rule.owner_kind if not rule.owner_id else f"{rule.owner_kind}:{rule.owner_id}"
    await conn.execute(
        "UPDATE regex_rules SET name=?, find=?, replace=?, placement=?, enabled=?, scope=?, "
        "owner_kind=?, owner_id=?, trim_strings_json=?, markdown_only=?, prompt_only=?, "
        "run_on_edit=?, substitute_regex=?, min_depth=?, max_depth=?, sort_order=?, folder=?, updated_at=? "
        "WHERE id=?",
        (
            rule.name,
            rule.find_regex,
            rule.replace_string,
            json.dumps(rule.placement),
            int(not rule.disabled),
            scope_legacy,
            rule.owner_kind,
            rule.owner_id,
            json.dumps(rule.trim_strings, ensure_ascii=False),
            int(rule.markdown_only),
            int(rule.prompt_only),
            int(rule.run_on_edit),
            int(rule.substitute_regex),
            rule.min_depth,
            rule.max_depth,
            rule.sort_order,
            rule.folder,
            store.now(),
            rule_id,
        ),
    )
    await conn.commit()
    return await get_rule(conn, rule_id)


async def delete_rule(conn: aiosqlite.Connection, rule_id: str) -> bool:
    cur = await conn.execute("DELETE FROM regex_rules WHERE id = ?", (rule_id,))
    await conn.commit()
    return cur.rowcount > 0


async def toggle_folder(
    conn: aiosqlite.Connection,
    *,
    folder: str,
    enabled: bool,
    owner_kind: str = "global",
    owner_id: Optional[str] = None,
) -> int:
    sql = "UPDATE regex_rules SET enabled=?, updated_at=? WHERE owner_kind=? AND folder=?"
    params: List[Any] = [int(bool(enabled)), store.now(), owner_kind, folder]
    if owner_id is not None:
        sql += " AND owner_id=?"
        params.append(owner_id)
    cur = await conn.execute(sql, params)
    await conn.commit()
    return cur.rowcount


async def import_st_rules(
    conn: aiosqlite.Connection,
    payload: Any,
    *,
    owner_kind: str = "global",
    owner_id: Optional[str] = None,
    folder: str = "",
    commit: bool = True,
) -> List[Dict[str, Any]]:
    parsed = from_st_regex_scripts(payload, owner_kind=owner_kind, owner_id=owner_id, folder=folder)
    created: List[Dict[str, Any]] = []
    for rule in parsed:
        created.append(await create_rule(conn, rule.to_dict(), commit=False))
    if commit:
        await conn.commit()
    return created


async def unpack_character_regexes(
    conn: aiosqlite.Connection,
    *,
    card_id: str,
    card_name: str,
    extensions: Dict[str, Any],
    replace_existing: bool = False,
    commit: bool = True,
) -> List[Dict[str, Any]]:
    """Extract ST ``extensions.regex_scripts`` from a character card into character-scoped regex rules."""
    scripts = extensions.get("regex_scripts") if isinstance(extensions, dict) else None
    if not isinstance(scripts, list) or not scripts:
        return []
    existing = await list_rules(conn, owner_kind="character", owner_id=card_id)
    if existing and not replace_existing:
        return existing
    if existing and replace_existing:
        await conn.execute(
            "DELETE FROM regex_rules WHERE owner_kind = 'character' AND owner_id = ?",
            (card_id,),
        )
    return await import_st_rules(
        conn,
        scripts,
        owner_kind="character",
        owner_id=card_id,
        folder=card_name,
        commit=commit,
    )


async def export_st_rules(
    conn: aiosqlite.Connection,
    *,
    owner_kind: Optional[str] = None,
    owner_id: Optional[str] = None,
    folder: Optional[str] = None,
) -> List[Dict[str, Any]]:
    items = await list_rules(conn, owner_kind=owner_kind, owner_id=owner_id, folder=folder)
    return [to_st_regex_script(RegexRule.from_dict(item)) for item in items]


async def effective_engine_rules(
    conn: aiosqlite.Connection,
    *,
    preset_postprocess: Optional[Dict[str, Any]] = None,
    active_character_ids: Sequence[str] = (),
) -> List[RegexRule]:
    """Assemble ordered multi-scope rules: Global -> Active Preset -> Active Characters."""
    rules: List[RegexRule] = []
    # 1. Global enabled rules
    for item in await list_rules(conn, owner_kind="global"):
        r = RegexRule.from_dict(item)
        if not r.disabled:
            rules.append(r)
    # 2. Active preset postprocess rules (convert cleanly into RegexRule)
    if isinstance(preset_postprocess, dict) and isinstance(preset_postprocess.get("rules"), list):
        for raw in preset_postprocess["rules"]:
            if not isinstance(raw, dict):
                continue
            r = RegexRule.from_dict({**raw, "owner_kind": "preset"})
            if not r.disabled:
                rules.append(r)
    # 3. Active character-scoped rules
    for cid in active_character_ids:
        for item in await list_rules(conn, owner_kind="character", owner_id=str(cid)):
            r = RegexRule.from_dict(item)
            if not r.disabled:
                rules.append(r)
    return rules


def serialize_display_rules(rules: Sequence[RegexRule]) -> List[Dict[str, Any]]:
    """Serialize display-applicable rules for frontend execution."""
    return [
        r.to_dict()
        for r in rules
        if r.matches_channel("display")
    ]


def test_rules_preview(
    text: str,
    rules: Sequence[RegexRule],
    *,
    placement: int = 2,
    channel: str = "display",
    depth: int = 0,
    user_name: str = "User",
    char_name: str = "Assistant",
) -> str:
    chan = channel if channel in ("prompt", "display", "persist") else "display"
    return apply_regex_rules(
        text,
        rules,
        placement=placement,
        channel=chan,  # type: ignore[arg-type]
        depth=depth,
        user_name=user_name,
        char_name=char_name,
    )
