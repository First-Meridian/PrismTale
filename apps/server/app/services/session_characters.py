"""Dynamic per-session character roster and active-in-scene toggles."""
from __future__ import annotations

import hashlib
import json
from typing import Any, Dict, List, Optional, Tuple

import aiosqlite
from prompt_engine import Fragment, Injection, Layer, Pipeline, SpecError

from ..db import store
from . import character_cards, frozen_presets, preset_fields

MAX_SESSION_CHARACTERS = 50


def _dedup_cards(raw_list: Any) -> List[Dict[str, Any]]:
    if not isinstance(raw_list, list):
        return []
    seen: set[str] = set()
    result: List[Dict[str, Any]] = []
    for item in raw_list:
        if not isinstance(item, dict):
            continue
        cid = str(item.get("id") or "").strip()
        name = str(item.get("name") or "").strip()
        if not cid or not name or cid in seen:
            continue
        seen.add(cid)
        result.append(item)
    return result


def extract_from_parts(
    snapshot: Optional[Dict[str, Any]],
    params: Dict[str, Any],
) -> Tuple[List[Dict[str, Any]], List[str], Optional[str], Optional[Dict[str, Any]], bool]:
    """Return (participants, active_ids, user_card_id, user_card, managed)."""
    if isinstance(snapshot, dict):
        materials = snapshot.get("materials") if isinstance(snapshot.get("materials"), dict) else {}
        participants = _dedup_cards(materials.get("participants"))
        user_card = materials.get("user") if isinstance(materials.get("user"), dict) else None
    else:
        participants = _dedup_cards(params.get("session_characters"))
        user_card = params.get("session_user_card") if isinstance(params.get("session_user_card"), dict) else None

    participant_ids = [str(card["id"]) for card in participants]
    if isinstance(params.get("active_character_ids"), list):
        wanted = {str(cid) for cid in params["active_character_ids"] if cid}
        active_ids = [cid for cid in participant_ids if cid in wanted]
    else:
        active_ids = list(participant_ids)

    user_card_id = str(user_card["id"]) if user_card and user_card.get("id") else None
    managed = (
        bool(participants)
        or ("active_character_ids" in params)
        or ("session_characters" in params)
    )
    return participants, active_ids, user_card_id, user_card, managed


def extract_session_characters(
    row: Dict[str, Any],
) -> Tuple[List[Dict[str, Any]], List[str], Optional[str], Optional[Dict[str, Any]]]:
    try:
        params = json.loads(row.get("params_json") or "{}")
    except json.JSONDecodeError:
        params = {}
    snapshot = frozen_presets.snapshot_of(row)
    participants, active_ids, user_card_id, user_card, _ = extract_from_parts(snapshot, params)
    return participants, active_ids, user_card_id, user_card


def public_characters(row: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], Optional[str]]:
    participants, active_ids, user_card_id, _ = extract_session_characters(row)
    active_set = set(active_ids)
    items = [
        {
            "id": str(card["id"]),
            "name": str(card.get("name") or ""),
            "tags": [str(tag) for tag in (card.get("tags") or []) if isinstance(tag, str)],
            "active": str(card["id"]) in active_set,
            "avatar_url": card.get("avatar_url"),
        }
        for card in participants
    ]
    return items, user_card_id


def active_selection_for_turn(
    snapshot: Optional[Dict[str, Any]],
    session_params: Dict[str, Any],
) -> Tuple[Optional[Dict[str, Any]], List[Dict[str, Any]], bool]:
    participants, active_ids, _uid, user_card, managed = extract_from_parts(snapshot, session_params)
    active_set = set(active_ids)
    active_participants = [card for card in participants if str(card.get("id")) in active_set]
    return user_card, active_participants, managed


def ensure_character_profiles_slot(pipeline: Pipeline) -> Tuple[Layer, Fragment]:
    for layer in pipeline.layers:
        for frag in layer.fragments:
            if (frag.fill_field or layer.fill_field) == "character_profiles":
                return layer, frag

    preset_fields.normalize_bindings(pipeline)
    preset_fields.ensure_context_slot(pipeline)
    used = {layer.id for layer in pipeline.layers} | {frag.id for frag in pipeline.fragments()}

    def unique_id(base: str) -> str:
        ident = base
        while ident in used:
            ident += "_"
        used.add(ident)
        return ident

    ctx_frag = next(
        (frag for layer in pipeline.layers for frag in layer.fragments if frag.fill_field == "conversation_context"),
        None,
    )
    if ctx_frag is not None:
        insert_order = ctx_frag.order
        for frag in pipeline.fragments():
            if frag.order >= insert_order:
                frag.order += 1
    else:
        insert_order = max((frag.order for frag in pipeline.fragments()), default=-1) + 1

    char_frag = Fragment(
        id=unique_id("character_profiles"),
        name="参与角色资料",
        role="system",
        fill_field="character_profiles",
        collapse="never",
        order=insert_order,
    )
    char_layer = Layer(
        id=unique_id("session_characters"),
        name="会话角色资料",
        collapse="never",
        injection=Injection(mode="ordered"),
        fragments=[char_frag],
    )
    pipeline.layers.append(char_layer)
    return char_layer, char_frag


def apply_active_characters_to_pipeline(
    pipeline: Pipeline,
    snapshot: Optional[Dict[str, Any]],
    session_params: Dict[str, Any],
    *,
    insert_slot_if_missing: bool = False,
) -> bool:
    user_card, active_participants, managed = active_selection_for_turn(snapshot, session_params)
    if not managed:
        return False

    selection = {"user": user_card, "participants": active_participants}
    exclude_first = bool(session_params.get("greeting"))

    pair = next(
        (
            (layer, frag)
            for layer in pipeline.layers
            for frag in layer.fragments
            if (frag.fill_field or layer.fill_field) == "character_profiles"
        ),
        None,
    )
    if pair is not None:
        layer, frag = pair
        frag.content = character_cards.render_field(
            "character_profiles",
            selection,
            exclude_first_mes=exclude_first,
        )
        if active_participants and not (frag.enabled and (layer.enabled or frag.locked)):
            frag.enabled = True
            if not layer.enabled:
                frag.locked = True
        return True

    detail_pairs = [
        (layer, frag, frag.fill_field or layer.fill_field)
        for layer in pipeline.layers
        for frag in layer.fragments
        if (frag.fill_field or layer.fill_field) in preset_fields.CHAR_DETAIL_FIELDS
    ]
    if detail_pairs:
        for layer, frag, field in detail_pairs:
            if not (frag.enabled and (layer.enabled or frag.locked)):
                continue
            frag.content = character_cards.render_field(field, selection, exclude_first_mes=exclude_first)
        return True

    if insert_slot_if_missing or active_participants:
        layer, frag = ensure_character_profiles_slot(pipeline)
    else:
        return False

    frag.content = character_cards.render_field(
        "character_profiles",
        selection,
        exclude_first_mes=exclude_first,
    )
    if active_participants and not (frag.enabled and (layer.enabled or frag.locked)):
        frag.enabled = True
        if not layer.enabled:
            frag.locked = True
    return True


async def update_session_characters(
    conn: aiosqlite.Connection,
    row: Dict[str, Any],
    *,
    active_ids: Optional[List[str]] = None,
    add_card_ids: Optional[List[str]] = None,
    remove_card_ids: Optional[List[str]] = None,
    refresh_from_library: bool = False,
) -> Dict[str, Any]:
    params = json.loads(row.get("params_json") or "{}")
    snapshot = frozen_presets.snapshot_of(row)
    participants, cur_active_ids, user_card_id, _user_card, _managed = extract_from_parts(snapshot, params)

    remove_set = {str(cid) for cid in (remove_card_ids or []) if cid}
    if remove_set:
        participants = [c for c in participants if str(c.get("id")) not in remove_set]
        cur_active_ids = [cid for cid in cur_active_ids if cid not in remove_set]

    added_ids: set[str] = set()
    to_add = [
        cid
        for cid in dict.fromkeys(str(cid) for cid in (add_card_ids or []) if cid)
        if cid not in remove_set
    ]
    if to_add:
        by_id = {str(c["id"]): idx for idx, c in enumerate(participants)}
        for cid in to_add:
            if user_card_id and cid == user_card_id:
                raise SpecError("用户身份卡不能同时作为参与角色")
            card = await character_cards.get_card(conn, cid)
            if not card or card.get("kind") != "character":
                raise SpecError("所选角色卡不存在或类型不符，请重新选择")
            if cid in by_id:
                participants[by_id[cid]] = card
            else:
                if len(participants) >= MAX_SESSION_CHARACTERS:
                    raise SpecError(f"单个会话最多绑定 {MAX_SESSION_CHARACTERS} 张参与角色卡")
                by_id[cid] = len(participants)
                participants.append(card)
            added_ids.add(cid)
            if cid not in cur_active_ids:
                cur_active_ids.append(cid)

    if refresh_from_library and participants:
        refreshed: List[Dict[str, Any]] = []
        for card in participants:
            cid = str(card.get("id") or "")
            latest = await character_cards.get_card(conn, cid) if cid else None
            refreshed.append(latest if (latest and latest.get("kind") == "character") else card)
        participants = refreshed

    participant_ids = [str(c["id"]) for c in participants]
    if active_ids is not None:
        wanted = ({str(cid) for cid in active_ids if cid} | added_ids) - remove_set
        final_active_ids = [cid for cid in participant_ids if cid in wanted]
    else:
        active_set = set(cur_active_ids)
        final_active_ids = [cid for cid in participant_ids if cid in active_set]

    params["active_character_ids"] = final_active_ids
    fields: Dict[str, Any] = {}

    if snapshot is not None:
        params.pop("session_characters", None)
        updated_snapshot = json.loads(json.dumps(snapshot, ensure_ascii=False))
        materials = dict(updated_snapshot.get("materials") or {})
        materials["participants"] = participants
        if any(materials.values()):
            updated_snapshot["materials"] = materials
        else:
            updated_snapshot.pop("materials", None)

        raw_pipeline = updated_snapshot.get("pipeline")
        if isinstance(raw_pipeline, dict):
            pipeline = preset_fields.normalize_bindings(Pipeline.from_dict(raw_pipeline))
            apply_active_characters_to_pipeline(
                pipeline,
                updated_snapshot,
                params,
                insert_slot_if_missing=bool(participants),
            )
            spec = pipeline.to_dict()
            digest = hashlib.sha256(
                json.dumps(spec, ensure_ascii=False, sort_keys=True).encode("utf-8")
            ).hexdigest()
            updated_snapshot["pipeline"] = spec
            if isinstance(updated_snapshot.get("info"), dict):
                updated_snapshot["info"] = {**updated_snapshot["info"], "digest": digest}

        fields["preset_synced_json"] = json.dumps(updated_snapshot, ensure_ascii=False)
    else:
        if participants:
            params["session_characters"] = participants
        else:
            params.pop("session_characters", None)

    fields["params_json"] = json.dumps(params, ensure_ascii=False)
    await store.update_session(conn, row["id"], fields)
    updated_row = await store.get_session(conn, row["id"])
    assert updated_row is not None
    return updated_row


_MATERIAL_SLOT_TITLES = {
    "user_profile": ("user_profile", "用户身份资料"),
    "world_background": ("world_background", "世界观背景"),
    "writing_style": ("writing_style", "文风指导"),
}


def ensure_material_slot(pipeline: Pipeline, field: str) -> Tuple[Layer, Fragment]:
    for layer in pipeline.layers:
        for frag in layer.fragments:
            if (frag.fill_field or layer.fill_field) == field:
                return layer, frag

    preset_fields.normalize_bindings(pipeline)
    preset_fields.ensure_context_slot(pipeline)
    used = {layer.id for layer in pipeline.layers} | {frag.id for frag in pipeline.fragments()}

    def unique_id(base: str) -> str:
        ident = base
        while ident in used:
            ident += "_"
        used.add(ident)
        return ident

    ctx_frag = next(
        (frag for layer in pipeline.layers for frag in layer.fragments if frag.fill_field == "conversation_context"),
        None,
    )
    if ctx_frag is not None:
        insert_order = ctx_frag.order
        for frag in pipeline.fragments():
            if frag.order >= insert_order:
                frag.order += 1
    else:
        insert_order = max((frag.order for frag in pipeline.fragments()), default=-1) + 1

    base_id, label = _MATERIAL_SLOT_TITLES.get(field, (field, field))
    frag = Fragment(
        id=unique_id(base_id),
        name=label,
        role="system",
        fill_field=field,
        collapse="never",
        order=insert_order,
    )
    layer = Layer(
        id=unique_id(f"session_{base_id}"),
        name=f"会话{label}",
        collapse="never",
        injection=Injection(mode="ordered"),
        fragments=[frag],
    )
    pipeline.layers.append(layer)
    return layer, frag


def extract_session_material_ids(row: Dict[str, Any]) -> Tuple[Optional[str], Optional[str]]:
    """Return (world_card_id, style_card_id) currently attached to the session."""
    snapshot = frozen_presets.snapshot_of(row)
    if isinstance(snapshot, dict):
        materials = snapshot.get("materials") if isinstance(snapshot.get("materials"), dict) else {}
        world = materials.get("world_background") if isinstance(materials.get("world_background"), dict) else None
        style = materials.get("writing_style") if isinstance(materials.get("writing_style"), dict) else None
        return (
            str(world["id"]) if world and world.get("id") else None,
            str(style["id"]) if style and style.get("id") else None,
        )
    try:
        params = json.loads(row.get("params_json") or "{}")
    except json.JSONDecodeError:
        params = {}
    world = params.get("session_world_card") if isinstance(params.get("session_world_card"), dict) else None
    style = params.get("session_style_card") if isinstance(params.get("session_style_card"), dict) else None
    return (
        str(world["id"]) if world and world.get("id") else None,
        str(style["id"]) if style and style.get("id") else None,
    )


async def update_session_materials(
    conn: aiosqlite.Connection,
    row: Dict[str, Any],
    *,
    fields_set: set[str],
    user_card_id: Optional[str] = None,
    world_card_id: Optional[str] = None,
    style_card_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Hot-swap session user persona, world background, or writing style mid-conversation."""
    params = json.loads(row.get("params_json") or "{}")
    snapshot = frozen_presets.snapshot_of(row)
    participants, _active_ids, cur_user_id, cur_user_card, _managed = extract_from_parts(snapshot, params)
    participant_ids = {str(c.get("id")) for c in participants if c.get("id")}

    cur_materials = dict((snapshot or {}).get("materials") or {})
    next_user = cur_user_card
    next_world = cur_materials.get("world_background") if isinstance(cur_materials.get("world_background"), dict) else params.get("session_world_card")
    next_style = cur_materials.get("writing_style") if isinstance(cur_materials.get("writing_style"), dict) else params.get("session_style_card")

    if "user_card_id" in fields_set:
        if not user_card_id:
            next_user = None
        else:
            if user_card_id in participant_ids:
                raise SpecError("用户身份卡不能同时作为参与角色")
            card = await character_cards.get_card(conn, user_card_id)
            if not card or card.get("kind") != "character":
                raise SpecError("所选用户身份卡不存在或类型不符")
            next_user = card

    if "world_card_id" in fields_set:
        if not world_card_id:
            next_world = None
        else:
            card = await character_cards.get_card(conn, world_card_id)
            if not card or card.get("kind") != "world_background":
                raise SpecError("所选世界观资料不存在或类型不符")
            next_world = card

    if "style_card_id" in fields_set:
        if not style_card_id:
            next_style = None
        else:
            card = await character_cards.get_card(conn, style_card_id)
            if not card or card.get("kind") != "writing_style":
                raise SpecError("所选文风资料不存在或类型不符")
            next_style = card

    fields: Dict[str, Any] = {}
    if snapshot is not None:
        updated_snapshot = json.loads(json.dumps(snapshot, ensure_ascii=False))
        materials = dict(updated_snapshot.get("materials") or {})
        materials["user"] = next_user
        materials["participants"] = participants
        materials["world_background"] = next_world
        materials["writing_style"] = next_style
        if any(materials.values()):
            updated_snapshot["materials"] = materials
        else:
            updated_snapshot.pop("materials", None)

        raw_pipeline = updated_snapshot.get("pipeline")
        if isinstance(raw_pipeline, dict):
            pipeline = preset_fields.normalize_bindings(Pipeline.from_dict(raw_pipeline))
            selection = {
                "user": next_user,
                "participants": participants,
                "world_background": next_world,
                "writing_style": next_style,
            }
            for target_field, card_obj, req_key in (
                ("user_profile", next_user, "user_card_id"),
                ("world_background", next_world, "world_card_id"),
                ("writing_style", next_style, "style_card_id"),
            ):
                if req_key not in fields_set:
                    continue
                rendered_val = character_cards.render_field(target_field, selection)
                matched_slots = [
                    (layer, frag)
                    for layer in pipeline.layers
                    for frag in layer.fragments
                    if (frag.fill_field or layer.fill_field) == target_field
                ]
                if not matched_slots and card_obj is not None and rendered_val.strip():
                    matched_slots = [ensure_material_slot(pipeline, target_field)]
                for layer, frag in matched_slots:
                    frag.content = rendered_val
                    if card_obj is not None and rendered_val.strip() and not (frag.enabled and (layer.enabled or frag.locked)):
                        frag.enabled = True
                        if not layer.enabled:
                            frag.locked = True
            if "user_card_id" in fields_set:
                apply_active_characters_to_pipeline(pipeline, updated_snapshot, params)
            spec = pipeline.to_dict()
            digest = hashlib.sha256(
                json.dumps(spec, ensure_ascii=False, sort_keys=True).encode("utf-8")
            ).hexdigest()
            updated_snapshot["pipeline"] = spec
            if isinstance(updated_snapshot.get("info"), dict):
                updated_snapshot["info"] = {**updated_snapshot["info"], "digest": digest}
        fields["preset_synced_json"] = json.dumps(updated_snapshot, ensure_ascii=False)
    else:
        if next_user:
            params["session_user_card"] = next_user
        else:
            params.pop("session_user_card", None)
        if next_world:
            params["session_world_card"] = next_world
        else:
            params.pop("session_world_card", None)
        if next_style:
            params["session_style_card"] = next_style
        else:
            params.pop("session_style_card", None)

    fields["params_json"] = json.dumps(params, ensure_ascii=False)
    await store.update_session(conn, row["id"], fields)
    updated_row = await store.get_session(conn, row["id"])
    assert updated_row is not None
    return updated_row
