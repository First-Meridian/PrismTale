"""Preset library: seeding, versioning, and the preview assembly.

Preview is the product's core promise ("发送前必须可视化"), so it runs the exact
same ``assemble`` the chat path will use in M2's follow-up -- no parallel
renderers.
"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

import aiosqlite

from prompt_engine import (
    Fragment,
    Injection,
    Layer,
    PROTOCOL_CLASSIC_CHAT,
    Pipeline,
    SpecError,
    assemble,
    build_pipeline,
    inspect_st_preset,
)

from ..db import store
from .assembly_policy import apply_app_defaults
from . import preset_fields, tool_chat
from .settings import (
    char_names_of,
    char_profiles_of,
    load_global_macros,
    load_identity,
    merge_global_macros,
)
from prompt_engine.constants import DEFAULT_CHAR_NAME, DEFAULT_USER_NAME

APP_ROOT = Path(__file__).resolve().parents[4]
PRESETS_DIR = APP_ROOT / "presets"
BUILTIN_FILES = ("default.json", "tool_probe.json")

APPROX_CHARS_PER_TOKEN = 3.5


class PresetNotFound(LookupError):
    pass


def load_builtin(filename: str) -> Pipeline:
    """Load a shipped preset: either a native pipeline or a SillyTavern preset."""
    path = PRESETS_DIR / filename
    raw = json.loads(path.read_text(encoding="utf-8-sig"))
    stem = path.stem

    if isinstance(raw.get("layers"), list) and str(raw.get("schema") or "").startswith("pipeline/"):
        pipeline = Pipeline.from_dict(raw)
        pipeline.id = pipeline.id or "pipe_%s" % stem
        pipeline.name = pipeline.name or stem
        return pipeline

    return build_pipeline(raw, pipeline_id="pipe_%s" % stem, name=stem)


async def seed_builtin(conn: aiosqlite.Connection) -> int:
    """Import the shipped presets once, on an empty library."""
    cursor = await conn.execute("SELECT COUNT(*) AS n FROM presets")
    row = await cursor.fetchone()
    await cursor.close()
    if row and int(row["n"]) > 0:
        return 0

    seeded = 0
    for filename in BUILTIN_FILES:
        if not (PRESETS_DIR / filename).exists():
            continue
        pipeline = load_builtin(filename)
        await store.insert_preset(
            conn,
            name=pipeline.name,
            spec_json=pipeline.to_json(),
            lineage_id="lin_%s" % Path(filename).stem,
            version=1,
            is_builtin=1,
        )
        seeded += 1
    return seeded


def apply_overrides(pipeline: Pipeline, overrides: Dict[str, bool]) -> Pipeline:
    """Toggle layers/fragments for a preview WITHOUT persisting anything."""
    clone = Pipeline.from_dict(pipeline.to_dict())
    for layer in clone.layers:
        if layer.id in overrides:
            layer.enabled = bool(overrides[layer.id])
        for fragment in layer.fragments:
            if fragment.id in overrides:
                fragment.enabled = bool(overrides[fragment.id])
    return clone


def _summary(row: Dict[str, Any], *, import_report: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    pipeline = preset_fields.ensure_chat_layers(Pipeline.from_json(row["spec_json"]))
    groups = pipeline.groups()
    return {
        "id": row["id"],
        "name": row["name"],
        "version": row["version"],
        "lineage_id": row["lineage_id"],
        "is_builtin": bool(row["is_builtin"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "layers": len(pipeline.layers),
        "groups": len(groups),
        "fragments": len(pipeline.fragments()),
        "protocol": pipeline.protocol,
        "stream": pipeline.stream,
        "macro_mode": pipeline.macro_mode,
        **({"import_report": import_report} if import_report is not None else {}),
    }


async def list_presets(conn: aiosqlite.Connection) -> List[Dict[str, Any]]:
    rows = await store.list_latest_presets(conn)
    return [_summary(row) for row in rows]


async def get_row(conn: aiosqlite.Connection, preset_id: str) -> Dict[str, Any]:
    row = await store.get_preset(conn, preset_id)
    if row is None:
        raise PresetNotFound(preset_id)
    return row


async def get_detail(conn: aiosqlite.Connection, preset_id: str) -> Dict[str, Any]:
    row = await get_row(conn, preset_id)
    detail = _summary(row)
    detail["spec"] = preset_fields.normalize_bindings(preset_fields.ensure_chat_layers(Pipeline.from_json(row["spec_json"]))).to_dict()
    detail["fill_slots"] = preset_fields.availability(Pipeline.from_json(row["spec_json"]))
    return detail


async def save_version(
    conn: aiosqlite.Connection,
    preset_id: str,
    *,
    spec: Optional[Dict[str, Any]] = None,
    name: Optional[str] = None,
) -> Dict[str, Any]:
    row = await store.get_preset(conn, preset_id)
    if row is None:
        raise PresetNotFound(preset_id)

    lineage = row["lineage_id"] or ("lin_%s" % preset_id)
    version = (await store.max_version(conn, lineage)) + 1
    spec_json = json.dumps(spec, ensure_ascii=False) if spec is not None else row["spec_json"]
    pipeline = preset_fields.normalize_bindings(preset_fields.ensure_chat_layers(Pipeline.from_json(spec_json)))
    pipeline.validate()
    ids = [fragment.id for fragment in pipeline.fragments()]
    if len(ids) != len(set(ids)):
        raise SpecError("层 ID 重复")
    created = await store.insert_preset(
        conn,
        name=name or row["name"],
        spec_json=pipeline.to_json(),
        lineage_id=lineage,
        version=version,
        is_builtin=0,
    )
    saved = await store.get_preset(conn, created["id"])
    assert saved is not None
    return _summary(saved)


async def duplicate(
    conn: aiosqlite.Connection, preset_id: str, *, name: Optional[str] = None
) -> Dict[str, Any]:
    """Copy a preset into a brand-new lineage so experiments never touch the original."""
    row = await store.get_preset(conn, preset_id)
    if row is None:
        raise PresetNotFound(preset_id)

    created = await store.insert_preset(
        conn,
        name=name or ("%s 副本" % row["name"]),
        spec_json=row["spec_json"],
        lineage_id=store.new_id("lin"),
        version=1,
        is_builtin=0,
    )
    saved = await store.get_preset(conn, created["id"])
    assert saved is not None
    return _summary(saved)


async def create_blank(conn: aiosqlite.Connection, name: str) -> Dict[str, Any]:
    clean_name = (name or "").strip() or "新建预设"
    pipe_id = store.new_id("pipe")
    pipeline = preset_fields.ensure_chat_layers(
        Pipeline(
            id=pipe_id,
            name=clean_name,
            version=1,
            layers=[
                Layer(
                    id="layer_system",
                    name="基础设定",
                    injection=Injection(mode="anchor", anchor="pre_history"),
                    fragments=[
                        Fragment(
                            id="frag_system_main",
                            name="核心角色与叙事规则",
                            role="system",
                            content=store.SYSTEM_PROMPT,
                            order=0,
                        )
                    ],
                ),
                Layer(
                    id="layer_materials",
                    name="会话资料",
                    collapse="never",
                    injection=Injection(mode="anchor", anchor="pre_history"),
                    fragments=[
                        Fragment(id="frag_user_profile", name="用户身份", fill_field="user_profile", order=1),
                        Fragment(id="frag_char_profiles", name="参与角色", fill_field="character_profiles", order=2),
                        Fragment(id="frag_world_bg", name="世界观与背景设定", fill_field="world_background", order=3),
                        Fragment(id="frag_writing_style", name="文风及示例", fill_field="writing_style", order=4),
                    ],
                ),
            ],
            postprocess={"strip_tags": ["pose", "choices"], "rules": []},
        )
    )
    pipeline.validate()
    created = await store.insert_preset(
        conn,
        name=clean_name,
        spec_json=pipeline.to_json(),
        lineage_id=store.new_id("lin"),
        version=1,
        is_builtin=0,
    )
    saved = await store.get_preset(conn, created["id"])
    assert saved is not None
    return _summary(saved)


async def import_st(
    conn: aiosqlite.Connection, preset_json: Dict[str, Any], *, name: Optional[str] = None
) -> Dict[str, Any]:
    pipe_id = store.new_id("pipe")
    inferred_name = (name or "").strip() or str(preset_json.get("name") or "").strip() or "导入的预设"
    report = inspect_st_preset(preset_json)
    pipeline = preset_fields.ensure_chat_layers(
        build_pipeline(
            preset_json,
            pipeline_id=pipe_id,
            name=inferred_name,
            honour_squash=True,
            default_protocol=PROTOCOL_CLASSIC_CHAT,
        )
    )
    pipeline.validate()
    lineage = store.new_id("lin")
    created = await store.insert_preset(
        conn,
        name=pipeline.name,
        spec_json=pipeline.to_json(),
        lineage_id=lineage,
        version=1,
        is_builtin=0,
    )
    saved = await store.get_preset(conn, created["id"])
    assert saved is not None
    return _summary(saved, import_report=report)


async def import_any(
    conn: aiosqlite.Connection, raw_json: Dict[str, Any], *, name: Optional[str] = None
) -> Dict[str, Any]:
    if isinstance(raw_json.get("layers"), list):
        pipeline = Pipeline.from_dict(raw_json)
        pipeline.id = store.new_id("pipe")
        pipeline.name = (name or "").strip() or (pipeline.name or "").strip() or "导入的预设"
        pipeline = preset_fields.normalize_bindings(preset_fields.ensure_chat_layers(pipeline))
        pipeline.validate()
        created = await store.insert_preset(
            conn,
            name=pipeline.name,
            spec_json=pipeline.to_json(),
            lineage_id=store.new_id("lin"),
            version=1,
            is_builtin=0,
        )
        saved = await store.get_preset(conn, created["id"])
        assert saved is not None
        return _summary(saved)
    if isinstance(raw_json.get("prompts"), list):
        return await import_st(conn, raw_json, name=name)
    raise SpecError("不是受支持的预设文件：需为 SillyTavern 预设（含 prompts）或原生预设（含 layers）")


async def delete_preset(conn: aiosqlite.Connection, preset_id: str) -> None:
    row = await get_row(conn, preset_id)
    lineage_id = row.get("lineage_id")
    if lineage_id:
        cursor = await conn.execute(
            "SELECT 1 FROM presets WHERE lineage_id = ? AND is_builtin = 1 LIMIT 1",
            (lineage_id,),
        )
        is_builtin = await cursor.fetchone() is not None
        await cursor.close()
    else:
        is_builtin = bool(row.get("is_builtin"))
    if is_builtin:
        raise ValueError("内置预设不可删除")
    if lineage_id:
        await conn.execute("DELETE FROM presets WHERE lineage_id = ?", (lineage_id,))
    else:
        await conn.execute("DELETE FROM presets WHERE id = ?", (preset_id,))
    await conn.commit()


async def versions(conn: aiosqlite.Connection, preset_id: str) -> List[Dict[str, Any]]:
    row = await store.get_preset(conn, preset_id)
    if row is None:
        raise PresetNotFound(preset_id)
    rows = await store.list_versions(conn, row["lineage_id"] or preset_id)
    return [_summary(item) for item in rows]


def _run_preview(
    pipeline: Pipeline,
    *,
    history: Optional[List[Dict[str, str]]] = None,
    seed: Optional[int] = None,
    overrides: Optional[Dict[str, bool]] = None,
    include_traces: bool = False,
    preview_guidance: bool = False,
    identity: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Assemble and shape the preview payload (used by both preview routes)."""
    preset_fields.ensure_chat_layers(pipeline)
    if overrides:
        pipeline = apply_overrides(pipeline, overrides)

    identity = identity or {}
    if (preset_fields.MATERIAL_FIELDS | preset_fields.CHAR_DETAIL_FIELDS).intersection(preset_fields.targets(pipeline)):
        identity = {"user_name": "用户", "characters": [{"name": "参与角色", "profile": ""}]}
    classic = pipeline.protocol == PROTOCOL_CLASSIC_CHAT
    if not classic:
        pipeline.prefill = {}
    else:
        for frag in pipeline.fragments():
            if frag.fill_field == "reply_instruction":
                frag.enabled = False
    warnings = pipeline.validate()
    result = assemble(
        pipeline,
        list(history or []) if classic else [],
        seed,
        user_name=str(identity.get("user_name") or DEFAULT_USER_NAME),
        char_names=char_names_of(identity) if identity else [DEFAULT_CHAR_NAME],
        char_profiles=char_profiles_of(identity) if identity else [],
        render_prefill=True,
        now=datetime.now().astimezone(),
        model="（创建对话时所选模型）",
        runtime_guidance={"preview": True} if preview_guidance else None,
        protocol=pipeline.protocol,
    )
    layer_by_fragment = {frag.id: layer for layer in pipeline.layers for frag in layer.fragments}

    items = []
    for block in result.report:
        layer = layer_by_fragment.get(block.identifier)
        items.append(
            {
                **block.as_dict(),
                "layer_id": layer.id if layer else "",
                "layer_name": layer.name if layer else "",
            }
        )

    if classic:
        messages = [
            {
                "role": m.role,
                "content": m.content,
                "sources": list(m.sources),
                "source_ids": list(m.source_ids),
            }
            for m in result.messages
        ]
    else:
        messages = tool_chat.expand_messages(result.messages, tool_chat.context_content(history or []),
                                             pipeline.tools.get("mode") == "simulated", sources=True)
        if pipeline.tools.get("mode") != "simulated":
            messages = tool_chat.ensure_tool_turns(messages)
    chars = sum(len(message["content"]) for message in messages)
    payload: Dict[str, Any] = {
        "messages": messages,
        "rendered_fragments": result.rendered_fragments,
        "report": {
            "items": items,
            "counts": result.counts(),
            "unknown": result.unknown,
            "stats": result.stats,
        },
        "chars": chars,
        "approx_tokens": int(round(chars / APPROX_CHARS_PER_TOKEN)),
        "warnings": warnings,
        "layers": len(pipeline.layers),
        "groups": len(pipeline.groups()),
    }
    if include_traces:
        payload["traces"] = [trace.as_dict() for trace in result.traces]
    return payload


async def preview(
    conn: aiosqlite.Connection,
    preset_id: str,
    *,
    history: Optional[List[Dict[str, str]]] = None,
    seed: Optional[int] = None,
    overrides: Optional[Dict[str, bool]] = None,
    include_traces: bool = False,
    preview_guidance: bool = False,
) -> Dict[str, Any]:
    row = await store.get_preset(conn, preset_id)
    if row is None:
        raise PresetNotFound(preset_id)

    pipeline = Pipeline.from_json(row["spec_json"])
    merge_global_macros(pipeline, await load_global_macros(conn))
    apply_app_defaults(pipeline, json.loads(row["spec_json"]))
    return _run_preview(
        pipeline,
        history=history,
        seed=seed,
        overrides=overrides,
        include_traces=include_traces,
        preview_guidance=preview_guidance,
        identity=await load_identity(conn),
    )


def preview_spec(
    spec: Dict[str, Any],
    *,
    history: Optional[List[Dict[str, str]]] = None,
    seed: Optional[int] = None,
    overrides: Optional[Dict[str, bool]] = None,
    include_traces: bool = False,
    preview_guidance: bool = False,
    globals_: Optional[Dict[str, str]] = None,
    identity: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Preview an unsaved pipeline (Composer edits before "save as new version")."""
    pipeline = Pipeline.from_dict(spec)
    if globals_:
        merge_global_macros(pipeline, globals_)
    apply_app_defaults(pipeline, spec)
    return _run_preview(
        pipeline,
        history=history,
        seed=seed,
        overrides=overrides,
        include_traces=include_traces,
        preview_guidance=preview_guidance,
        identity=identity,
    )
