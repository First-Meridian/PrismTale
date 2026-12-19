"""Unified Smart Auto-Detect Importer API (/api/import/inspect & /api/import/commit)."""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from ..db import session as dbsession
from ..services import importers

router = APIRouter(tags=["import"])


class ImportInspectOut(BaseModel):
    kind: str
    label: str
    name: str
    summary: Dict[str, Any] = Field(default_factory=dict)
    compatibility: List[str] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)


class ImportCommitOut(BaseModel):
    kind: str
    id: str
    name: str
    route: str
    details: Dict[str, Any] = Field(default_factory=dict)


async def _read_upload(request: Request) -> bytes:
    buf = bytearray()
    async for chunk in request.stream():
        buf.extend(chunk)
        if len(buf) > importers.MAX_SMART_IMPORT_BYTES:
            raise HTTPException(413, "导入文件不能超过 25 MB")
    return bytes(buf)


@router.post("/import/inspect", response_model=ImportInspectOut)
async def inspect_import(
    request: Request,
    filename: str = Query(min_length=1, max_length=500),
):
    raw = await _read_upload(request)
    try:
        return importers.inspect_upload(raw, filename)
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/import/commit", response_model=ImportCommitOut, status_code=201)
async def commit_import(
    request: Request,
    filename: str = Query(min_length=1, max_length=500),
    name: Optional[str] = Query(default=None, max_length=200),
):
    raw = await _read_upload(request)
    async with dbsession.connected() as conn:
        try:
            return await importers.commit_upload(conn, raw, filename, name_override=name)
        except (ValueError, TypeError) as exc:
            raise HTTPException(422, str(exc)) from exc
