"""Character card library; structured CCv2/CCv3 fields, local avatars, and import/export."""
from __future__ import annotations

import json
from typing import Any, Literal, Optional
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from ..db import session as dbsession, store
from ..services import character_cards, lorebooks, regex_rules

router = APIRouter(tags=["materials"])
MaterialKind = Literal["character", "world_background", "writing_style", "guidance"]
CardSpec = Literal["native", "chara_card_v1", "chara_card_v2", "chara_card_v3"]


class GreetingItemOut(BaseModel):
    index: int
    label: str
    text: str


class CharacterCardIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=200)
    content: str = Field(default="", max_length=character_cards.MAX_CONTENT_CHARS)
    tags: list[str] = Field(default_factory=list, max_length=30)
    kind: MaterialKind = "character"
    card_spec: Optional[CardSpec] = None
    card_data: Optional[dict[str, Any]] = None

    @field_validator("name")
    @classmethod
    def nonblank_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("名称不能为空")
        value.encode("utf-8")
        return value

    @field_validator("tags")
    @classmethod
    def clean_tags(cls, value: list[str]) -> list[str]:
        if any(len(tag) > 100 for tag in value):
            raise ValueError("标签不能超过 100 字")
        return list(dict.fromkeys(tag.strip() for tag in value if tag.strip()))

    @model_validator(mode="after")
    def ensure_content_or_structured(self) -> "CharacterCardIn":
        if self.card_data is not None:
            normalized = character_cards.normalize_card_data(self.card_data)
            self.card_data = normalized
            if not self.content.strip():
                compiled = character_cards.compile_content_from_card_data(normalized)
                if compiled.strip():
                    self.content = compiled
        if not self.content.strip():
            raise ValueError("名称和设定正文不能为空")
        self.content.encode("utf-8")
        return self


class CharacterCardUpdate(CharacterCardIn):
    expected_revision: int = Field(ge=1)


class CharacterCardOut(BaseModel):
    id: str
    name: str
    content: str
    tags: list[str] = Field(default_factory=list)
    kind: MaterialKind = "character"
    card_spec: Optional[CardSpec] = None
    card_data: Optional[dict[str, Any]] = None
    avatar_url: Optional[str] = None
    greetings: list[GreetingItemOut] = Field(default_factory=list)
    has_embedded_worldbook: bool = False
    embedded_regex_count: int = 0
    linked_lorebook_id: Optional[str] = None
    linked_regex_count: int = 0
    revision: int
    sort_order: int = 0
    created_at: int
    updated_at: int


class CharacterUnpackIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    replace_existing: bool = False


class CharacterUnpackOut(BaseModel):
    lorebook_id: Optional[str] = None
    lorebook_entries: int = 0
    regex_rules_count: int = 0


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
        return await character_cards.insert(
            conn,
            body.name.strip(),
            body.content,
            body.tags,
            body.kind,
            card_spec=body.card_spec or "native",
            card_data=body.card_data,
        )


async def _unpack_card_assets(conn, card: dict[str, Any], *, replace_existing: bool = False) -> dict[str, Any]:
    cd = card.get("card_data")
    if not isinstance(cd, dict):
        return {"lorebook_id": None, "lorebook_entries": 0, "regex_rules_count": 0}
    lore_id: Optional[str] = None
    lore_entries = 0
    book_raw = cd.get("character_book")
    if isinstance(book_raw, dict) and book_raw.get("entries"):
        unpacked_book = await lorebooks.unpack_character_book(
            conn,
            card_id=card["id"],
            card_name=card["name"],
            character_book=book_raw,
            replace_existing=replace_existing,
            commit=False,
        )
        if unpacked_book is not None:
            lore_id = unpacked_book["id"]
            lore_entries = int(unpacked_book.get("entry_count") or len(unpacked_book.get("entries") or []))
    rx_count = 0
    ext = cd.get("extensions")
    if isinstance(ext, dict) and isinstance(ext.get("regex_scripts"), list) and ext["regex_scripts"]:
        unpacked_rx = await regex_rules.unpack_character_regexes(
            conn,
            card_id=card["id"],
            card_name=card["name"],
            extensions=ext,
            replace_existing=replace_existing,
            commit=False,
        )
        rx_count = len(unpacked_rx)
    return {
        "lorebook_id": lore_id,
        "lorebook_entries": lore_entries,
        "regex_rules_count": rx_count,
    }


@router.post("/characters/import", response_model=CharacterCardOut, status_code=201)
@router.post("/materials/import", response_model=CharacterCardOut, status_code=201)
async def import_card(
    request: Request,
    filename: str = Query(min_length=1, max_length=500),
    kind: MaterialKind = "character",
):
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > character_cards.MAX_IMPORT_BYTES:
            raise HTTPException(413, "资料文件不能超过 10 MB")
    avatar_bytes: bytes | None = None
    try:
        if kind == "character":
            parsed = character_cards.parse_import(bytes(data), filename)
            avatar_bytes = parsed.pop("avatar_bytes", None)
        elif filename.lower().endswith((".md", ".txt")):
            parsed = {
                "name": filename.replace("\\", "/").rsplit("/", 1)[-1].rsplit(".", 1)[0],
                "content": data.decode("utf-8-sig"),
            }
        elif filename.lower().endswith(".json"):
            parsed = json.loads(data.decode("utf-8-sig"))
            if not isinstance(parsed, dict):
                raise ValueError("资料文件必须是一个 JSON 对象")
        else:
            raise ValueError("该分类资料支持 JSON、Markdown 或 TXT 文件")
        body = CharacterCardIn.model_validate({**parsed, "kind": kind})
    except (ValueError, TypeError, ValidationError) as exc:
        raise HTTPException(422, "资料导入失败：" + str(exc)[:300]) from exc
    async with dbsession.connected() as conn:
        created = await character_cards.insert(
            conn,
            body.name.strip(),
            body.content,
            body.tags,
            body.kind,
            card_spec=body.card_spec or "native",
            card_data=body.card_data,
            avatar_bytes=avatar_bytes,
        )
        if body.kind == "character" and isinstance(created.get("card_data"), dict):
            await _unpack_card_assets(conn, created, replace_existing=False)
            await conn.commit()
            created = await character_cards.get_card(conn, created["id"]) or created
        return created


@router.post("/characters/{card_id}/unpack", response_model=CharacterUnpackOut)
@router.post("/materials/{card_id}/unpack", response_model=CharacterUnpackOut)
async def unpack_card(card_id: str, body: Optional[CharacterUnpackIn] = None):
    replace_existing = bool(body.replace_existing) if body is not None else False
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        card = await character_cards.get_card(conn, card_id)
        if not card:
            raise HTTPException(404, "资料不存在")
        result = await _unpack_card_assets(conn, card, replace_existing=replace_existing)
        await conn.commit()
        return result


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
        fields_set = body.model_fields_set
        if "card_data" in fields_set:
            next_card_data = body.card_data
        else:
            next_card_data = current.get("card_data")
        if "card_spec" in fields_set and body.card_spec is not None:
            next_spec = body.card_spec
        else:
            next_spec = current.get("card_spec") or ("chara_card_v3" if next_card_data is not None else "native")
        if next_card_data is not None and next_spec == "native":
            next_spec = "chara_card_v3"
        await conn.execute(
            "UPDATE character_cards SET name=?,content=?,tags_json=?,card_spec=?,card_data_json=?,"
            "revision=revision+1,updated_at=? WHERE id=? AND deleted_at IS NULL",
            (
                body.name.strip(),
                body.content,
                json.dumps(body.tags, ensure_ascii=False),
                next_spec,
                json.dumps(next_card_data, ensure_ascii=False) if next_card_data is not None else None,
                store.now(),
                card_id,
            ),
        )
        await conn.commit()
        return await character_cards.get_card(conn, card_id)


@router.put("/characters/{card_id}/avatar", response_model=CharacterCardOut)
@router.put("/materials/{card_id}/avatar", response_model=CharacterCardOut)
async def upload_card_avatar(card_id: str, request: Request):
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > character_cards.MAX_AVATAR_BYTES:
            raise HTTPException(413, "头像图片不能超过 5 MB")
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        current = await character_cards.get_card(conn, card_id)
        if not current:
            raise HTTPException(404, "资料不存在")
        try:
            avatar_path = character_cards.save_avatar(card_id, bytes(data))
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        await conn.execute(
            "UPDATE character_cards SET avatar_path=?,updated_at=? WHERE id=? AND deleted_at IS NULL",
            (avatar_path, store.now(), card_id),
        )
        await conn.commit()
        return await character_cards.get_card(conn, card_id)


@router.delete("/characters/{card_id}/avatar", response_model=CharacterCardOut)
@router.delete("/materials/{card_id}/avatar", response_model=CharacterCardOut)
async def delete_card_avatar(card_id: str):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        raw = await character_cards.get_card_raw(conn, card_id)
        if not raw:
            raise HTTPException(404, "资料不存在")
        character_cards.delete_avatar_file(raw.get("avatar_path"))
        await conn.execute(
            "UPDATE character_cards SET avatar_path=NULL,updated_at=? WHERE id=? AND deleted_at IS NULL",
            (store.now(), card_id),
        )
        await conn.commit()
        return await character_cards.get_card(conn, card_id)


@router.get("/assets/avatars/{card_id}")
async def get_card_avatar(card_id: str):
    async with dbsession.connected() as conn:
        raw = await character_cards.get_card_raw(conn, card_id, include_deleted=True)
    if not raw or not raw.get("avatar_path"):
        raise HTTPException(404, "头像不存在")
    resolved = character_cards.resolve_avatar_file(raw.get("avatar_path"))
    if resolved is None:
        raise HTTPException(404, "头像文件缺失")
    path, media_type = resolved
    return FileResponse(path, media_type=media_type, headers={"Cache-Control": "no-cache"})


@router.get("/characters/{card_id}/export")
@router.get("/materials/{card_id}/export")
async def export_card(
    card_id: str,
    fmt: Literal["json", "png"] = Query(default="json", alias="format"),
):
    async with dbsession.connected() as conn:
        raw = await character_cards.get_card_raw(conn, card_id)
        if not raw:
            raise HTTPException(404, "资料不存在")
        card = character_cards.public(raw)
        if card.get("kind") == "character":
            cd = dict(card.get("card_data") or {})
            linked_books = await lorebooks.list_lorebooks(conn, scope="character", owner_id=card_id)
            if linked_books:
                exported_book = await lorebooks.export_st_lorebook(conn, linked_books[0]["id"])
                if exported_book is not None:
                    cd["character_book"] = exported_book
            linked_rx = await regex_rules.export_st_rules(conn, owner_kind="character", owner_id=card_id)
            if linked_rx:
                ext = dict(cd.get("extensions") or {})
                ext["regex_scripts"] = linked_rx
                cd["extensions"] = ext
            if cd:
                card["card_data"] = cd
    safe_name = quote(f"{card['name']}.{fmt}", safe=".-_")
    disposition = f"attachment; filename*=UTF-8''{safe_name}"
    if fmt == "json":
        payload = character_cards.export_card_json(card)
        return Response(
            content=json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"),
            media_type="application/json; charset=utf-8",
            headers={"Content-Disposition": disposition},
        )
    base_png: bytes | None = None
    resolved = character_cards.resolve_avatar_file(raw.get("avatar_path"))
    if resolved is not None and resolved[1] == "image/png":
        base_png = resolved[0].read_bytes()
    png_bytes = character_cards.export_card_png(card, base_png_bytes=base_png)
    return Response(
        content=png_bytes,
        media_type="image/png",
        headers={"Content-Disposition": disposition},
    )


@router.delete("/characters/{card_id}", status_code=204)
@router.delete("/materials/{card_id}", status_code=204)
async def delete_card(card_id: str):
    async with dbsession.connected() as conn:
        cursor = await conn.execute(
            "UPDATE character_cards SET deleted_at=?, updated_at=? WHERE id=? AND deleted_at IS NULL",
            (store.now(), store.now(), card_id),
        )
        if not cursor.rowcount:
            raise HTTPException(404, "资料不存在")
        await conn.commit()
