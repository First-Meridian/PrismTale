"""Compile preset templates once; chat only assembles the resulting literal blocks."""

from __future__ import annotations

import hashlib
import json
import random
import secrets
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import aiosqlite
from prompt_engine import (
    Fragment,
    Injection,
    Layer,
    MACRO_MODE_STRICT,
    MacroEngine,
    Pipeline,
    SpecError,
    assemble,
)
from prompt_engine.constants import GUIDANCE_PLACEHOLDERS, TURN_DYNAMIC_MACROS
from prompt_engine.macros import MacroResolutionError

from ..db import session as dbsession, store
from .assembly_policy import apply_app_defaults
from . import character_cards, preset_fields, tool_chat
from .settings import char_names_of, char_profiles_of, load_global_macros, load_identity, merge_global_macros


def snapshot_of(row: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    raw = row.get("preset_synced_json") or row.get("preset_frozen_json")
    return json.loads(raw) if raw else None


async def compile_snapshot(
    conn: aiosqlite.Connection, spec_json: str, *, source: Dict[str, Any],
    model: str, seed: Optional[int], origin: str,
    cards: Optional[dict] = None,
    has_opening_greeting: bool = False,
) -> Dict[str, Any]:
    pipeline = preset_fields.normalize_bindings(Pipeline.from_json(spec_json))
    pipeline.validate()
    ids = [fragment.id for fragment in pipeline.fragments()]
    if len(ids) != len(set(ids)):
        raise SpecError("片段 ID 重复，无法冻结预设")
    apply_app_defaults(pipeline, json.loads(spec_json))
    merge_global_macros(pipeline, await load_global_macros(conn))
    filled = character_cards.fill(pipeline, cards, exclude_first_mes=has_opening_greeting) if cards else {}
    # Derive {{user}} / {{char}} / card field macros cleanly from selected cards when present.
    selected_user = (cards or {}).get("user") if isinstance(cards, dict) else None
    selected_participants = list((cards or {}).get("participants") or []) if isinstance(cards, dict) else []
    if selected_user or selected_participants:
        identity = {
            "user_name": selected_user["name"] if selected_user else "用户",
            "characters": [
                {"name": c["name"], "profile": c.get("content") or ""}
                for c in selected_participants
            ] or [{"name": "参与角色", "profile": ""}],
        }
    elif (preset_fields.MATERIAL_FIELDS | preset_fields.CHAR_DETAIL_FIELDS).intersection(preset_fields.targets(pipeline)):
        identity = {"user_name": "用户", "characters": [{"name": "参与角色", "profile": ""}]}
    else:
        identity = await load_identity(conn)
    card_macro_fields = character_cards.macro_card_fields(cards) if cards else {}
    preset_fields.ensure_chat_layers(pipeline)
    frozen_at = datetime.now().astimezone()
    actual_seed = secrets.randbelow(2**53) if seed is None else seed
    strict_macros = (pipeline.macro_mode or "lenient") == MACRO_MODE_STRICT
    result = assemble(
        pipeline, [], actual_seed, model=model, now=frozen_at, strict=strict_macros,
        render_prefill=True, trace=False, user_name=identity["user_name"],
        char_names=char_names_of(identity), char_profiles=char_profiles_of(identity),
        preserve_turn_macros=True,
        card_fields=card_macro_fields,
    )
    # Empty/state-only blocks retain their position; disabled source is not executable.
    for fragment in pipeline.fragments():
        fragment.content = filled.get(fragment.id, result.rendered_fragments.get(fragment.id, ""))
        fragment.origin = {}
        fragment.notes = ""
    pipeline.macros = {}
    pipeline.vars = {}
    pipeline.prefill["text"] = result.rendered_prefill or ""
    for key, value in result.rendered_settings.items():
        setattr(pipeline, key, value)
    spec = pipeline.to_dict()
    digest = hashlib.sha256(json.dumps(spec, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    warnings: List[str] = []
    if result.unknown:
        listing = "、".join("%s(×%d)" % (k, v) for k, v in sorted(result.unknown.items())[:10])
        warnings.append("预设包含未定义宏，已原样保留：%s" % listing)
    return {
        "format": 1,
        "info": {"id": source.get("id"), "name": source.get("name") or pipeline.name,
                 "version": source.get("version") or pipeline.version,
                 "frozen_at": frozen_at.isoformat(), "origin": origin,
                 "model": model, "seed": actual_seed, "digest": digest,
                 "warnings": warnings},
        "pipeline": spec,
        **({"materials": cards} if cards and any(cards.values()) else {}),
    }


async def ensure_frozen(conn: aiosqlite.Connection, row: Dict[str, Any], *, retry: bool = False) -> Dict[str, Any]:
    """Caller owns the write transaction. Never fall back to live macro resolution."""
    if row.get("preset_frozen_json") or not row.get("preset_snapshot_json"):
        return row
    if row.get("preset_freeze_error") and not retry:
        return row
    params = json.loads(row.get("params_json") or "{}")
    source = await store.get_preset(conn, params["preset_id"]) if params.get("preset_id") else None
    try:
        frozen = await compile_snapshot(
            conn, row["preset_snapshot_json"], source=source or {},
            model=row["model_name"] or "", seed=params.get("seed"), origin="migrated",
        )
    except (MacroResolutionError, SpecError, ValueError, TypeError, KeyError) as exc:
        error = "旧对话预设尚未冻结：%s。请补全全局宏后重试冻结，或使用修正后的预设新建对话。" % exc
        await conn.execute("UPDATE sessions SET preset_freeze_error=? WHERE id=?", (error, row["id"]))
        return {**row, "preset_freeze_error": error}
    encoded = json.dumps(frozen, ensure_ascii=False)
    await conn.execute("UPDATE sessions SET preset_frozen_json=?, preset_freeze_error=NULL WHERE id=?", (encoded, row["id"]))
    return {**row, "preset_frozen_json": encoded, "preset_freeze_error": None}


async def migrate_existing() -> None:
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        cursor = await conn.execute(
            "SELECT * FROM sessions WHERE preset_snapshot_json IS NOT NULL "
            "AND preset_frozen_json IS NULL AND preset_freeze_error IS NULL"
        )
        for row in await cursor.fetchall():
            await ensure_frozen(conn, dict(row))
        await conn.commit()


_ANCHOR_LABELS = {
    "start": "请求开头",
    "pre_history": "历史之前",
    "post_history": "历史之后",
    "end": "请求结尾",
}


def _match_key(layer: Layer, frag: Fragment) -> str:
    field = frag.fill_field or layer.fill_field
    return "field:%s" % field if field else "id:%s" % frag.id


def _position_label(layer: Layer, frag: Fragment) -> str:
    injection = frag.injection or layer.injection
    if injection.mode == "depth":
        pos = "距末尾 %d 条" % injection.depth
    elif injection.mode == "anchor":
        pos = _ANCHOR_LABELS.get(injection.anchor, "按层顺序")
    else:
        pos = "按层顺序 · 历史之前"
    return ("随所属块 · %s" % pos) if frag.injection is None else pos


def _effective_enabled(layer: Layer, frag: Fragment) -> bool:
    return bool(frag.enabled and (layer.enabled or frag.locked))


async def _latest_source_preset(conn: aiosqlite.Connection, row: Dict[str, Any], snapshot: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    params = json.loads(row.get("params_json") or "{}")
    source_id = (snapshot.get("info") or {}).get("id") or params.get("preset_id")
    if not source_id:
        return None
    source_row = await store.get_preset(conn, source_id)
    if not source_row:
        return None
    lineage_id = source_row.get("lineage_id")
    if not lineage_id:
        return source_row
    cursor = await conn.execute(
        "SELECT * FROM presets WHERE lineage_id = ? ORDER BY version DESC LIMIT 1",
        (lineage_id,),
    )
    latest = await cursor.fetchone()
    await cursor.close()
    return dict(latest) if latest else source_row


async def _resolve_unfrozen_materials(
    conn: aiosqlite.Connection,
    latest_pipeline: Pipeline,
    snapshot: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    stored = snapshot.get("materials")
    if not isinstance(stored, dict):
        return None
    unfrozen_material_fields = {
        (frag.fill_field or layer.fill_field)
        for layer in latest_pipeline.layers
        for frag in layer.fragments
        if (frag.fill_field or layer.fill_field) in preset_fields.MATERIAL_FIELDS
        and not frag.is_frozen(layer.fill_field)
        and _effective_enabled(layer, frag)
        and not (frag.content or "").strip()
    }
    effective: Dict[str, Any] = dict(stored)
    if "user_profile" in unfrozen_material_fields and isinstance(stored.get("user"), dict):
        card_id = stored["user"].get("id")
        latest_card = await character_cards.get_card(conn, str(card_id)) if card_id else None
        if latest_card and latest_card.get("kind") == "character":
            effective["user"] = latest_card
    if "character_profiles" in unfrozen_material_fields and isinstance(stored.get("participants"), list):
        refreshed_participants = []
        for item in stored["participants"]:
            card_id = item.get("id") if isinstance(item, dict) else None
            latest_card = await character_cards.get_card(conn, str(card_id)) if card_id else None
            refreshed_participants.append(
                latest_card if (latest_card and latest_card.get("kind") == "character") else item
            )
        effective["participants"] = refreshed_participants
    for field in ("world_background", "writing_style"):
        if field in unfrozen_material_fields and isinstance(stored.get(field), dict):
            card_id = stored[field].get("id")
            latest_card = await character_cards.get_card(conn, str(card_id)) if card_id else None
            if latest_card and latest_card.get("kind") == field:
                effective[field] = latest_card
    return effective


async def _compile_unfrozen(
    conn: aiosqlite.Connection,
    latest_pipeline: Pipeline,
    snapshot: Dict[str, Any],
    row: Dict[str, Any],
) -> Tuple[Dict[str, str], Optional[Dict[str, Any]]]:
    info = snapshot.get("info") or {}
    model = str(info.get("model") or row.get("model_name") or "")
    seed = info.get("seed")
    try:
        frozen_at = datetime.fromisoformat(str(info.get("frozen_at") or ""))
    except ValueError:
        frozen_at = datetime.now().astimezone()
    effective_materials = await _resolve_unfrozen_materials(conn, latest_pipeline, snapshot)
    selected_user = (effective_materials or {}).get("user") if isinstance(effective_materials, dict) else None
    selected_participants = list((effective_materials or {}).get("participants") or []) if isinstance(effective_materials, dict) else []
    if selected_user or selected_participants:
        identity = {
            "user_name": selected_user["name"] if selected_user else "用户",
            "characters": [
                {"name": c["name"], "profile": c.get("content") or ""}
                for c in selected_participants
            ] or [{"name": "参与角色", "profile": ""}],
        }
    elif (preset_fields.MATERIAL_FIELDS | preset_fields.CHAR_DETAIL_FIELDS).intersection(preset_fields.targets(latest_pipeline)):
        identity = {"user_name": "用户", "characters": [{"name": "参与角色", "profile": ""}]}
    else:
        identity = await load_identity(conn)
    chars = char_names_of(identity)
    profiles = char_profiles_of(identity)
    strict_macros = (latest_pipeline.macro_mode or "lenient") == MACRO_MODE_STRICT
    card_macro_fields = character_cards.macro_card_fields(effective_materials) if effective_materials else {}
    engine = MacroEngine(
        random.Random(seed),
        user=identity["user_name"],
        char=chars[0] if chars else "Assistant",
        chars=chars,
        char_profiles=profiles,
        model=model,
        extra=dict(latest_pipeline.vars or {}),
        macros=dict(latest_pipeline.macros or {}),
        trace=False,
        now=frozen_at,
        strict=strict_macros,
        card_fields=card_macro_fields,
    )
    compiled: Dict[str, str] = {}
    params = json.loads(row.get("params_json") or "{}")
    exclude_first = bool(params.get("greeting"))
    for layer in latest_pipeline.layers:
        for frag in layer.fragments:
            if frag.is_frozen(layer.fill_field):
                continue
            field = frag.fill_field or layer.fill_field
            if not _effective_enabled(layer, frag) or field == "conversation_context":
                compiled[frag.id] = ""
                continue
            if field in (preset_fields.MATERIAL_FIELDS | preset_fields.CHAR_DETAIL_FIELDS) and not (frag.content or "").strip():
                materials_for_render = effective_materials or {}
                if field in preset_fields.ALL_CHAR_MATERIAL_FIELDS and isinstance(materials_for_render.get("participants"), list):
                    if isinstance(params.get("active_character_ids"), list):
                        active_set = {str(cid) for cid in params["active_character_ids"] if cid}
                        materials_for_render = {
                            **materials_for_render,
                            "participants": [
                                item
                                for item in materials_for_render["participants"]
                                if isinstance(item, dict) and str(item.get("id")) in active_set
                            ],
                        }
                compiled[frag.id] = character_cards.render_field(field, materials_for_render, exclude_first_mes=exclude_first)
                continue
            passthrough = set(GUIDANCE_PLACEHOLDERS.get(field, ())) | set(TURN_DYNAMIC_MACROS)
            try:
                engine.passthrough = passthrough
                try:
                    out = engine.render(frag.content or "", frag=frag.id)
                finally:
                    engine.passthrough = set()
                if strict_macros:
                    check = out
                    for token in passthrough:
                        check = check.replace("{{%s}}" % token, "")
                    if "{{" in check:
                        raise MacroResolutionError("仍有未展开或格式不完整的宏：%s" % check[check.index("{{"):][:100])
                compiled[frag.id] = out
            except MacroResolutionError as exc:
                raise MacroResolutionError("%s [%s]：%s" % (frag.name, frag.id, exc)) from exc

    # Render macros only on enabled postprocess rules so compiled snapshot matches compile_snapshot:
    if isinstance(latest_pipeline.postprocess, dict) and isinstance(latest_pipeline.postprocess.get("rules"), list):
        rendered_rules = []
        for idx, rule in enumerate(latest_pipeline.postprocess["rules"]):
            if not isinstance(rule, dict) or not rule.get("enabled"):
                rendered_rules.append(rule)
                continue
            rendered_rule = dict(rule)
            for field_key in ("name", "find", "replace", "pattern", "replacement"):
                if isinstance(rendered_rule.get(field_key), str) and "{{" in rendered_rule[field_key]:
                    rendered_rule[field_key] = engine.render(
                        rendered_rule[field_key], frag="postprocess.rules[%d].%s" % (idx, field_key)
                    )
            rendered_rules.append(rendered_rule)
        latest_pipeline.postprocess = {**latest_pipeline.postprocess, "rules": rendered_rules}

    return compiled, effective_materials


def _merge_unfrozen(
    active_source: Pipeline,
    latest_pipeline: Pipeline,
    compiled_unfrozen: Dict[str, str],
) -> Tuple[Pipeline, List[Dict[str, Any]]]:
    before = preset_fields.normalize_bindings(Pipeline.from_dict(active_source.to_dict()))
    merged = preset_fields.normalize_bindings(Pipeline.from_dict(active_source.to_dict()))

    latest_all = {_match_key(layer, frag): (layer, frag) for layer in latest_pipeline.layers for frag in layer.fragments}
    latest_unfrozen = [
        (layer, frag)
        for layer in latest_pipeline.layers
        for frag in layer.fragments
        if not frag.is_frozen(layer.fill_field)
    ]
    before_unfrozen = {
        _match_key(layer, frag): (layer, frag)
        for layer in before.layers
        for frag in layer.fragments
        if not frag.is_frozen(layer.fill_field)
    }
    removed_keys = [key for key in before_unfrozen if key not in latest_all]
    if removed_keys:
        removed_set = set(removed_keys)
        for layer in merged.layers:
            layer.fragments = [frag for frag in layer.fragments if _match_key(layer, frag) not in removed_set]

    latest_global = sorted(
        ((layer, frag) for layer in latest_pipeline.layers for frag in layer.fragments),
        key=lambda item: (item[1].order, item[1].id),
    )

    for latest_layer, latest_frag in sorted(latest_unfrozen, key=lambda item: (item[1].order, item[1].id)):
        key = _match_key(latest_layer, latest_frag)
        field = latest_frag.fill_field or latest_layer.fill_field
        existing_pair = next(
            ((layer, frag) for layer in merged.layers for frag in layer.fragments if _match_key(layer, frag) == key),
            None,
        )
        # Choose destination block in merged snapshot
        target_layer = next((layer for layer in merged.layers if layer.id == latest_layer.id), None)
        if target_layer is None:
            if existing_pair is not None:
                target_layer = existing_pair[0]
            elif field in ("turn_direction", "reply_revision"):
                target_layer = next(
                    (layer for layer in merged.layers if any(f.fill_field == "conversation_context" for f in layer.fragments)),
                    None,
                ) or next((layer for layer in reversed(preset_fields.ordered_blocks(merged)) if layer.enabled), merged.layers[-1] if merged.layers else None)
            elif field == "reply_instruction":
                ordered_candidates = preset_fields.ordered_blocks(merged)
                target_layer = next((layer for layer in reversed(ordered_candidates) if layer.enabled), ordered_candidates[-1] if ordered_candidates else None)
            if target_layer is None:
                used_layer_ids = {layer.id for layer in merged.layers} | {f.id for f in merged.fragments()}
                lid = latest_layer.id or "synced_block"
                while lid in used_layer_ids:
                    lid += "_"
                target_layer = Layer(
                    id=lid,
                    name=latest_layer.name,
                    enabled=latest_layer.enabled,
                    injection=Injection(
                        mode=latest_layer.injection.mode,
                        anchor=latest_layer.injection.anchor,
                        depth=latest_layer.injection.depth,
                    ),
                    collapse=latest_layer.collapse,
                    tags=list(latest_layer.tags),
                    display_order=latest_layer.display_order,
                )
                merged.layers.append(target_layer)

        if existing_pair is not None:
            old_layer, synced_frag = existing_pair
            if old_layer is not target_layer:
                old_layer.fragments = [f for f in old_layer.fragments if f is not synced_frag]
                target_layer.fragments.append(synced_frag)
        else:
            used_ids = {layer.id for layer in merged.layers} | {f.id for f in merged.fragments()}
            fid = latest_frag.id or field or "synced_layer"
            while fid in used_ids:
                fid += "_"
            synced_frag = Fragment(id=fid, name=latest_frag.name)
            target_layer.fragments.append(synced_frag)

        eff = _effective_enabled(latest_layer, latest_frag)
        eff_inj = latest_frag.injection or latest_layer.injection
        eff_col = latest_frag.collapse or latest_layer.collapse
        synced_frag.name = latest_frag.name
        synced_frag.role = latest_frag.role
        synced_frag.content = compiled_unfrozen.get(latest_frag.id, "")
        synced_frag.fill_field = field
        synced_frag.tags = list(latest_frag.tags)
        synced_frag.enabled = latest_frag.enabled if target_layer.enabled == latest_layer.enabled else eff
        synced_frag.locked = latest_frag.locked or (eff and not target_layer.enabled)
        synced_frag.injection = (
            Injection(mode=eff_inj.mode, anchor=eff_inj.anchor, depth=eff_inj.depth)
            if (latest_frag.injection is not None or target_layer.injection != latest_layer.injection)
            else None
        )
        synced_frag.collapse = eff_col if (latest_frag.collapse is not None or target_layer.collapse != latest_layer.collapse) else None
        synced_frag.frozen = False if latest_frag.frozen is False else None

        # Anchor global order relative to neighbors in latest_pipeline
        merged_pairs = [
            (layer, frag)
            for layer in merged.layers
            for frag in layer.fragments
            if frag is not synced_frag
        ]
        merged_ordered = sorted(merged_pairs, key=lambda item: (item[1].order, item[1].id))
        merged_by_key = {_match_key(layer, frag): frag for layer, frag in merged_ordered}
        latest_idx = next(i for i, (_l, f) in enumerate(latest_global) if f is latest_frag)
        insert_at: Optional[int] = None
        for prev_idx in range(latest_idx - 1, -1, -1):
            anchor_frag = merged_by_key.get(_match_key(*latest_global[prev_idx]))
            if anchor_frag is not None:
                insert_at = next(i for i, (_l, f) in enumerate(merged_ordered) if f is anchor_frag) + 1
                break
        if insert_at is None:
            for next_idx in range(latest_idx + 1, len(latest_global)):
                anchor_frag = merged_by_key.get(_match_key(*latest_global[next_idx]))
                if anchor_frag is not None:
                    insert_at = next(i for i, (_l, f) in enumerate(merged_ordered) if f is anchor_frag)
                    break
        if insert_at is None:
            insert_at = len(merged_ordered)
        final_sequence = [f for _l, f in merged_ordered]
        final_sequence.insert(insert_at, synced_frag)
        for idx, frag in enumerate(final_sequence):
            frag.order = idx

    found = preset_fields.targets(merged)
    if "reply_instruction" in found or latest_pipeline.reply_instruction_initialized:
        merged.reply_instruction_initialized = True
        merged.reply_instruction_position_version = max(
            merged.reply_instruction_position_version,
            latest_pipeline.reply_instruction_position_version,
        )
    if "turn_direction" in found or "reply_revision" in found or latest_pipeline.turn_guidance_initialized:
        merged.turn_guidance_initialized = True

    before_seq = [
        _match_key(layer, frag)
        for layer, frag in sorted(
            ((layer, frag) for layer in before.layers for frag in layer.fragments),
            key=lambda item: (item[1].order, item[1].id),
        )
    ]
    merged_seq = [
        _match_key(layer, frag)
        for layer, frag in sorted(
            ((layer, frag) for layer in merged.layers for frag in layer.fragments),
            key=lambda item: (item[1].order, item[1].id),
        )
    ]

    def _neighbors(seq: List[str], target_key: str) -> Tuple[Optional[str], Optional[str]]:
        if target_key not in seq:
            return None, None
        idx = seq.index(target_key)
        return (seq[idx - 1] if idx > 0 else None, seq[idx + 1] if idx + 1 < len(seq) else None)

    changes: List[Dict[str, Any]] = []
    merged_unfrozen = [
        (layer, frag)
        for layer, frag in sorted(
            ((layer, frag) for layer in merged.layers for frag in layer.fragments if not frag.is_frozen(layer.fill_field)),
            key=lambda item: (item[1].order, item[1].id),
        )
    ]
    for m_layer, m_frag in merged_unfrozen:
        key = _match_key(m_layer, m_frag)
        field = m_frag.fill_field or m_layer.fill_field
        m_enabled = _effective_enabled(m_layer, m_frag)
        m_pos = _position_label(m_layer, m_frag)
        if key not in before_unfrozen:
            changes.append({
                "kind": "added",
                "fragment_id": m_frag.id,
                "name": m_frag.name,
                "fill_field": field,
                "role": m_frag.role,
                "layer_name": m_layer.name,
                "position": m_pos,
                "before_content": None,
                "after_content": m_frag.content,
                "enabled": m_enabled,
            })
            continue
        b_layer, b_frag = before_unfrozen[key]
        b_enabled = _effective_enabled(b_layer, b_frag)
        changed = (
            b_frag.name != m_frag.name
            or b_frag.role != m_frag.role
            or b_frag.content != m_frag.content
            or b_enabled != m_enabled
            or (b_frag.injection or b_layer.injection) != (m_frag.injection or m_layer.injection)
            or (b_frag.collapse or b_layer.collapse) != (m_frag.collapse or m_layer.collapse)
            or b_layer.id != m_layer.id
            or _neighbors(before_seq, key) != _neighbors(merged_seq, key)
        )
        if changed:
            changes.append({
                "kind": "updated",
                "fragment_id": m_frag.id,
                "name": m_frag.name,
                "fill_field": field,
                "role": m_frag.role,
                "layer_name": m_layer.name,
                "position": m_pos,
                "before_content": b_frag.content,
                "after_content": m_frag.content,
                "enabled": m_enabled,
            })

    for key in removed_keys:
        b_layer, b_frag = before_unfrozen[key]
        changes.append({
            "kind": "removed",
            "fragment_id": b_frag.id,
            "name": b_frag.name,
            "fill_field": b_frag.fill_field or b_layer.fill_field,
            "role": b_frag.role,
            "layer_name": b_layer.name,
            "position": _position_label(b_layer, b_frag),
            "before_content": b_frag.content,
            "after_content": None,
            "enabled": False,
        })

    def _effective_postprocess(raw: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        data = raw or {}
        tags = list(tool_chat.normalize_strip_tags(data))
        raw_rules = data.get("rules") if isinstance(data.get("rules"), list) else []
        active_rules: List[Dict[str, Any]] = []
        for r in raw_rules:
            if not isinstance(r, dict) or not r.get("enabled"):
                continue
            find_expr = str(r.get("find") or r.get("pattern") or "")
            if not find_expr:
                continue
            repl_val = r.get("replace") if "replace" in r else r.get("replacement")
            active_rules.append({
                "name": str(r.get("name") or ""),
                "find": find_expr,
                "replace": str(repl_val or ""),
                "scope": str(r.get("scope") or "both").lower(),
            })
        return {"strip_tags": tags, "rules": active_rules}

    before_post = _effective_postprocess(before.postprocess)
    after_post = _effective_postprocess(latest_pipeline.postprocess)
    if before_post != after_post:
        merged.postprocess = json.loads(json.dumps(latest_pipeline.postprocess or {}, ensure_ascii=False))
        changes.append({
            "kind": "updated",
            "fragment_id": "__postprocess__",
            "name": "剥离标签与后处理正则",
            "fill_field": "",
            "role": "system",
            "layer_name": "后处理配置",
            "position": "上下文与界面渲染",
            "before_content": json.dumps(before_post, ensure_ascii=False, indent=2),
            "after_content": json.dumps(after_post, ensure_ascii=False, indent=2),
            "enabled": True,
        })

    return merged, changes


async def check_preset_sync(conn: aiosqlite.Connection, row: Dict[str, Any]) -> Dict[str, Any]:
    params = json.loads(row.get("params_json") or "{}")
    if not row.get("preset_frozen_json") or params.get("mode") == "plain":
        return {"has_update": False, "changes": []}
    snapshot = snapshot_of(row)
    if not snapshot:
        return {"has_update": False, "changes": []}
    info = snapshot.get("info") or {}
    sync_meta = snapshot.get("sync") or {}
    latest_row = await _latest_source_preset(conn, row, snapshot)
    if not latest_row:
        return {
            "has_update": False,
            "current_version": info.get("version"),
            "synced_version": sync_meta.get("version"),
            "changes": [],
        }
    try:
        raw_spec = json.loads(latest_row["spec_json"])
        latest_pipeline = preset_fields.normalize_bindings(
            preset_fields.ensure_chat_layers(Pipeline.from_dict(raw_spec))
        )
        apply_app_defaults(latest_pipeline, raw_spec)
        merge_global_macros(latest_pipeline, await load_global_macros(conn))
        compiled, _materials = await _compile_unfrozen(conn, latest_pipeline, snapshot, row)
        _merged, changes = _merge_unfrozen(Pipeline.from_dict(snapshot["pipeline"]), latest_pipeline, compiled)
    except (MacroResolutionError, SpecError, ValueError, TypeError, KeyError) as exc:
        return {
            "has_update": False,
            "latest_preset_id": latest_row["id"],
            "latest_version": latest_row["version"],
            "current_version": info.get("version"),
            "synced_version": sync_meta.get("version"),
            "changes": [],
            "error": str(exc),
        }
    return {
        "has_update": bool(changes),
        "latest_preset_id": latest_row["id"],
        "latest_version": latest_row["version"],
        "current_version": info.get("version"),
        "synced_version": sync_meta.get("version"),
        "changes": changes,
    }


async def apply_preset_sync(conn: aiosqlite.Connection, row: Dict[str, Any]) -> Dict[str, Any]:
    params = json.loads(row.get("params_json") or "{}")
    if not row.get("preset_frozen_json") or params.get("mode") == "plain":
        raise SpecError("当前对话未使用可同步的冻结预设")
    snapshot = snapshot_of(row)
    assert snapshot is not None
    latest_row = await _latest_source_preset(conn, row, snapshot)
    if not latest_row:
        raise SpecError("原预设不存在，无法同步更新")
    raw_spec = json.loads(latest_row["spec_json"])
    latest_pipeline = preset_fields.normalize_bindings(
        preset_fields.ensure_chat_layers(Pipeline.from_dict(raw_spec))
    )
    apply_app_defaults(latest_pipeline, raw_spec)
    merge_global_macros(latest_pipeline, await load_global_macros(conn))
    compiled, effective_materials = await _compile_unfrozen(conn, latest_pipeline, snapshot, row)
    merged, changes = _merge_unfrozen(Pipeline.from_dict(snapshot["pipeline"]), latest_pipeline, compiled)
    if not changes:
        return row
    spec = merged.to_dict()
    digest = hashlib.sha256(json.dumps(spec, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    synced_at = datetime.now().astimezone().isoformat()
    updated_snapshot = {
        **snapshot,
        "info": {**snapshot["info"], "digest": digest},
        "pipeline": spec,
        "sync": {
            "preset_id": latest_row["id"],
            "version": latest_row["version"],
            "synced_at": synced_at,
        },
        **({"materials": effective_materials} if effective_materials and any(effective_materials.values()) else {}),
    }
    encoded = json.dumps(updated_snapshot, ensure_ascii=False)
    await conn.execute(
        "UPDATE sessions SET preset_synced_json=?, updated_at=? WHERE id=?",
        (encoded, store.now(), row["id"]),
    )
    return {**row, "preset_synced_json": encoded}
