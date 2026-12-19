"""Character card library; application to a conversation happens only at creation."""
from __future__ import annotations

import json
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from ..db import session as dbsession, store
from ..services import character_cards

router = APIRouter(tags=["materials"])
MaterialKind = Literal["character", "world_background", "writing_style", "guidance"]


class CharacterCardIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=200)
    content: str = Field(min_length=1, max_length=character_cards.MAX_CONTENT_CHARS)
    tags: list[str] = Field(default_factory=list, max_length=30)
    kind: MaterialKind = "character"

    @field_validator("name", "content")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("名称和设定正文不能为空")
        value.encode("utf-8")
        return value

    @field_validator("tags")
    @classmethod
    def clean_tags(cls, value: list[str]) -> list[str]:
        if any(len(tag) > 100 for tag in value):
            raise ValueError("标签不能超过 100 字")
        return list(dict.fromkeys(tag.strip() for tag in value if tag.strip()))


class CharacterCardUpdate(CharacterCardIn):
    expected_revision: int = Field(ge=1)


class CharacterCardOut(CharacterCardIn):
    id: str
    revision: int
    sort_order: int = 0
    created_at: int
    updated_at: int


class CharacterCardList(BaseModel):
    items: list[CharacterCardOut]


class MaterialReorderIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: MaterialKind = "guidance"
    ids: list[str] = Field(min_length=1, max_length=5000)


@router.get("/characters", response_model=CharacterCardList)
@router.get("/materials", response_model=CharacterCardList)
async def list_cards(kind: MaterialKind = "character"):
    async with dbsession.connected() as conn:
        return {"items": await character_cards.list_cards(conn, kind)}


@router.post("/characters", response_model=CharacterCardOut, status_code=201)
@router.post("/materials", response_model=CharacterCardOut, status_code=201)
async def create_card(body: CharacterCardIn):
    async with dbsession.connected() as conn:
        return await character_cards.insert(conn, body.name.strip(), body.content, body.tags, body.kind)


@router.post("/characters/import", response_model=CharacterCardOut, status_code=201)
@router.post("/materials/import", response_model=CharacterCardOut, status_code=201)
async def import_card(request: Request, filename: str = Query(min_length=1, max_length=500), kind: MaterialKind = "character"):
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > character_cards.MAX_IMPORT_BYTES:
            raise HTTPException(413, "资料文件不能超过 10 MB")
    try:
        if kind == "character":
            parsed = character_cards.parse_import(bytes(data), filename)
        elif filename.lower().endswith((".md", ".txt")):
            parsed = {"name": filename.replace("\\", "/").rsplit("/", 1)[-1].rsplit(".", 1)[0], "content": data.decode("utf-8-sig")}
        elif filename.lower().endswith(".json"):
            parsed = json.loads(data.decode("utf-8-sig"))
            if not isinstance(parsed, dict):
                raise ValueError("资料文件必须是一个 JSON 对象")
        else:
            raise ValueError("该分类资料支持 JSON、Markdown 或 TXT 文件")
        body = CharacterCardIn.model_validate({**parsed, "kind": kind})
    except (ValueError, TypeError, ValidationError) as exc:
        raise HTTPException(422, "资料导入失败：" + str(exc)[:300]) from exc
    return await create_card(body)


@router.put("/materials/reorder", response_model=CharacterCardList)
async def reorder_cards(body: MaterialReorderIn):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        try:
            items = await character_cards.reorder(conn, body.kind, body.ids)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except LookupError as exc:
            raise HTTPException(404, str(exc)) from exc
        await conn.commit()
        return {"items": items}


@router.put("/characters/{card_id}", response_model=CharacterCardOut)
@router.put("/materials/{card_id}", response_model=CharacterCardOut)
async def update_card(card_id: str, body: CharacterCardUpdate):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        current = await character_cards.get_card(conn, card_id)
        if not current:
            raise HTTPException(404, "资料不存在")
        if current["kind"] != body.kind:
            raise HTTPException(409, "不能改变已有资料的类型，请在目标分类新建")
        if current["revision"] != body.expected_revision:
            raise HTTPException(409, "资料已被修改，请重新打开后保存；草稿仍保留")
        await conn.execute("UPDATE character_cards SET name=?,content=?,tags_json=?,revision=revision+1,updated_at=? WHERE id=?",
                           (body.name.strip(), body.content, json.dumps(body.tags, ensure_ascii=False), store.now(), card_id))
        await conn.commit()
        return await character_cards.get_card(conn, card_id)


@router.delete("/characters/{card_id}", status_code=204)
@router.delete("/materials/{card_id}", status_code=204)
async def delete_card(card_id: str):
    async with dbsession.connected() as conn:
        cursor = await conn.execute("DELETE FROM character_cards WHERE id=?", (card_id,))
        if not cursor.rowcount:
            raise HTTPException(404, "资料不存在")
        await conn.commit()
