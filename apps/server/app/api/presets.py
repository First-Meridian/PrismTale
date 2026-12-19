"""Preset library API: list, import, version, preview.

Route order matters: ``/presets/import/st`` is declared before ``/presets/{preset_id}``
so the literal path wins.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Body, HTTPException, Query
from pydantic import BaseModel, Field

from prompt_engine import Pipeline, SpecError, export_st

from ..db import session as dbsession
from ..services import presets as preset_service
from ..services import preset_fields
from ..services.settings import load_global_macros, load_identity

router = APIRouter(tags=["presets"])


# --------------------------------------------------------------------------- #
# models
# --------------------------------------------------------------------------- #
class PresetSummary(BaseModel):
    id: str
    name: str
    version: int
    lineage_id: Optional[str] = None
    is_builtin: bool
    created_at: int
    updated_at: int
    layers: int
    groups: int
    fragments: int
    protocol: str = "tool_context"
    stream: bool = True
    macro_mode: str = "lenient"
    import_report: Optional[Dict[str, Any]] = None


class PresetDetail(PresetSummary):
    spec: Dict[str, Any]
    fill_slots: Dict[str, "FillSlot"] = Field(default_factory=dict)


class FillSlot(BaseModel):
    available: bool
    reason: str


class PresetField(BaseModel):
    value: str
    label: str
    description: str
    default_content: str = ""
    default_frozen: bool = True


class PresetFieldList(BaseModel):
    items: List[PresetField]


class PresetList(BaseModel):
    items: List[PresetSummary]


class SaveVersionIn(BaseModel):
    preset_id: str
    name: Optional[str] = None
    spec: Optional[Dict[str, Any]] = None


class DuplicateIn(BaseModel):
    name: Optional[str] = None


class CreatePresetIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)


class PreviewIn(BaseModel):
    history: List[Dict[str, str]] = Field(default_factory=list)
    seed: Optional[int] = None
    overrides: Dict[str, bool] = Field(default_factory=dict)
    include_traces: bool = False
    preview_guidance: bool = False


class PreviewSpecIn(PreviewIn):
    """Preview an unsaved pipeline (Composer edits before saving a version)."""

    spec: Dict[str, Any]


class PreviewMessage(BaseModel):
    role: str
    content: str
    sources: List[str]
    source_ids: List[str] = Field(default_factory=list)
    tool_calls: Optional[List[Dict[str, Any]]] = None
    tool_call_id: Optional[str] = None


class ReportRow(BaseModel):
    index: int
    identifier: str
    name: str
    role: str
    raw: int
    out: int
    state: str
    layer_id: str
    layer_name: str


class PreviewReport(BaseModel):
    items: List[ReportRow]
    counts: Dict[str, int]
    unknown: Dict[str, int]
    stats: Dict[str, int]


class TraceRow(BaseModel):
    frag: str
    raw: str
    kind: str
    args: List[str]
    result: str
    offset: int


class PreviewOut(BaseModel):
    messages: List[PreviewMessage]
    report: PreviewReport
    chars: int
    approx_tokens: int
    warnings: List[str]
    layers: int
    groups: int
    traces: Optional[List[TraceRow]] = None
    rendered_fragments: Dict[str, str] = Field(default_factory=dict)


def _not_found(preset_id: str) -> HTTPException:
    return HTTPException(status_code=404, detail="preset not found: %s" % preset_id)


# --------------------------------------------------------------------------- #
# routes
# --------------------------------------------------------------------------- #
@router.get("/presets/fields", response_model=PresetFieldList)
async def list_fields():
    return {"items": preset_fields.FIELDS}


@router.get("/presets", response_model=PresetList)
async def list_presets() -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        items = await preset_service.list_presets(conn)
    return {"items": items}


@router.post("/presets/new", status_code=201, response_model=PresetSummary)
async def create_new_preset(body: CreatePresetIn) -> Dict[str, Any]:
    if not body.name.strip():
        raise HTTPException(status_code=422, detail="预设名称不能为空")
    async with dbsession.connected() as conn:
        try:
            return await preset_service.create_blank(conn, body.name.strip())
        except (SpecError, ValueError, TypeError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/presets/import", status_code=201, response_model=PresetSummary)
async def import_preset(
    preset_json: Dict[str, Any] = Body(...),
    name: Optional[str] = Query(default=None),
) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        try:
            return await preset_service.import_any(conn, preset_json, name=name)
        except (SpecError, ValueError, TypeError, AttributeError) as exc:
            raise HTTPException(status_code=422, detail="预设导入失败：" + str(exc)) from exc


@router.post("/presets/import/st", status_code=201, response_model=PresetSummary)
async def import_st(
    preset_json: Dict[str, Any] = Body(...),
    name: Optional[str] = Query(default=None),
) -> Dict[str, Any]:
    if not isinstance(preset_json.get("prompts"), list):
        raise HTTPException(status_code=400, detail="不是 SillyTavern 预设：缺少 prompts 数组")
    async with dbsession.connected() as conn:
        try:
            created = await preset_service.import_st(conn, preset_json, name=name)
        except (SpecError, ValueError, TypeError, AttributeError) as exc:
            raise HTTPException(422, "预设格式错误：" + str(exc)) from exc
    return created


@router.post("/presets", status_code=201, response_model=PresetSummary)
async def save_version(body: SaveVersionIn) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        try:
            created = await preset_service.save_version(
                conn, body.preset_id, spec=body.spec, name=body.name
            )
        except preset_service.PresetNotFound:
            raise _not_found(body.preset_id) from None
        except (SpecError, ValueError, TypeError) as exc:
            raise HTTPException(422, str(exc)) from exc
    return created


@router.post("/presets/{preset_id}/duplicate", status_code=201, response_model=PresetSummary)
async def duplicate_preset(preset_id: str, body: Optional[DuplicateIn] = None) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        try:
            created = await preset_service.duplicate(
                conn, preset_id, name=(body.name if body else None)
            )
        except preset_service.PresetNotFound:
            raise _not_found(preset_id) from None
    return created


@router.delete("/presets/{preset_id}", status_code=204)
async def delete_preset(preset_id: str) -> None:
    async with dbsession.connected() as conn:
        try:
            await preset_service.delete_preset(conn, preset_id)
        except preset_service.PresetNotFound:
            raise _not_found(preset_id) from None
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/presets/{preset_id}", response_model=PresetDetail)
async def get_preset(preset_id: str) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        try:
            return await preset_service.get_detail(conn, preset_id)
        except preset_service.PresetNotFound:
            raise _not_found(preset_id) from None


@router.get("/presets/{preset_id}/versions", response_model=PresetList)
async def list_versions(preset_id: str) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        try:
            items = await preset_service.versions(conn, preset_id)
        except preset_service.PresetNotFound:
            raise _not_found(preset_id) from None
    return {"items": items}


@router.post("/presets/preview", response_model=PreviewOut)
async def preview_spec(body: PreviewSpecIn) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        globals_ = await load_global_macros(conn)
        identity = await load_identity(conn)
    try:
        return preset_service.preview_spec(
            body.spec, history=body.history, seed=body.seed, overrides=body.overrides,
            include_traces=body.include_traces, preview_guidance=body.preview_guidance,
            globals_=globals_, identity=identity,
        )
    except (SpecError, ValueError, TypeError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/presets/{preset_id}/export/st")
async def export_preset_st(preset_id: str) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        row = await preset_service.get_row(conn, preset_id)
    return export_st(preset_fields.ensure_chat_layers(Pipeline.from_json(row["spec_json"])))


@router.post("/presets/{preset_id}/preview", response_model=PreviewOut)
async def preview(preset_id: str, body: PreviewIn) -> Dict[str, Any]:
    async with dbsession.connected() as conn:
        try:
            return await preset_service.preview(
                conn,
                preset_id,
                history=body.history,
                seed=body.seed,
                overrides=body.overrides,
                include_traces=body.include_traces,
                preview_guidance=body.preview_guidance,
            )
        except preset_service.PresetNotFound:
            raise _not_found(preset_id) from None
