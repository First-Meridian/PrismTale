"""Typed context materials share storage, but only character cards expand identity placeholders."""
from __future__ import annotations

import base64
import json
import re
import struct
import zlib

from prompt_engine import Fragment, Injection, Layer, Pipeline, SpecError

from ..db import store
from . import preset_fields

MAX_IMPORT_BYTES = 10 * 1024 * 1024
MAX_CONTENT_CHARS = 1000000


def public(row) -> dict:
    result = dict(row)
    result["tags"] = json.loads(result.pop("tags_json"))
    return result


async def list_cards(conn, kind: str = "character") -> list[dict]:
    if kind == "guidance":
        cursor = await conn.execute(
            "SELECT * FROM character_cards WHERE kind=? ORDER BY sort_order ASC, updated_at DESC, id ASC",
            (kind,),
        )
    else:
        cursor = await conn.execute("SELECT * FROM character_cards WHERE kind=? ORDER BY updated_at DESC,id", (kind,))
    return [public(row) for row in await cursor.fetchall()]


async def get_card(conn, card_id: str) -> dict | None:
    row = await (await conn.execute("SELECT * FROM character_cards WHERE id=?", (card_id,))).fetchone()
    return public(row) if row else None


async def insert(conn, name: str, content: str, tags: list[str], kind: str = "character") -> dict:
    card_id, stamp = store.new_id("char"), store.now()
    row = await (await conn.execute("SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM character_cards WHERE kind=?", (kind,))).fetchone()
    next_order = int(row["max_order"] or 0) + 1
    await conn.execute(
        "INSERT INTO character_cards(id,name,content,tags_json,created_at,updated_at,kind,sort_order) VALUES (?,?,?,?,?,?,?,?)",
        (card_id, name, content, json.dumps(tags, ensure_ascii=False), stamp, stamp, kind, next_order),
    )
    await conn.commit()
    return await get_card(conn, card_id)


async def reorder(conn, kind: str, ids: list[str]) -> list[dict]:
    if len(ids) != len(set(ids)):
        raise ValueError("排序列表中包含重复的资料 ID")
    existing = await list_cards(conn, kind)
    existing_ids = [item["id"] for item in existing]
    existing_set = set(existing_ids)
    unknown = [card_id for card_id in ids if card_id not in existing_set]
    if unknown:
        raise LookupError("部分资料不存在或不属于当前分类")
    seen = set(ids)
    final_ids = list(ids) + [card_id for card_id in existing_ids if card_id not in seen]
    await conn.executemany(
        "UPDATE character_cards SET sort_order=? WHERE id=? AND kind=?",
        [(index, card_id, kind) for index, card_id in enumerate(final_ids, start=1)],
    )
    return await list_cards(conn, kind)


def parse_import(data: bytes, filename: str) -> dict:
    if len(data) > MAX_IMPORT_BYTES:
        raise ValueError("角色卡文件不能超过 10 MB")
    if filename.lower().endswith(".png"):
        if not data.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError("不是有效的 PNG 角色卡")
        offset, metadata = 8, {}
        while offset + 12 <= len(data):
            size = struct.unpack(">I", data[offset:offset + 4])[0]
            kind = data[offset + 4:offset + 8]
            end = offset + 8 + size
            if end + 4 > len(data):
                raise ValueError("PNG 数据不完整")
            payload = data[offset + 8:end]
            if kind == b"tEXt":
                if zlib.crc32(kind + payload) & 0xFFFFFFFF != struct.unpack(">I", data[end:end + 4])[0]:
                    raise ValueError("PNG 角色数据校验失败")
                key, _, value = payload.partition(b"\x00")
                if key.lower() in (b"chara", b"ccv3"):
                    metadata[key.lower()] = value
            offset = end + 4
            if kind == b"IEND":
                break
        encoded = metadata.get(b"ccv3") or metadata.get(b"chara")
        if not encoded:
            raise ValueError("图片未包含角色卡数据")
        data = base64.b64decode(encoded, validate=True)
    elif not filename.lower().endswith(".json"):
        raise ValueError("请选择 JSON 或 PNG 角色卡")
    raw = json.loads(data.decode("utf-8-sig"))
    if not isinstance(raw, dict):
        raise ValueError("角色卡必须是一个 JSON 对象")
    card = raw.get("data", raw) if raw.get("spec") else raw
    if not isinstance(card, dict):
        raise ValueError("角色卡 data 格式错误")
    name = card.get("name") or card.get("char_name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("角色卡缺少名称")
    content = card.get("content") or card.get("profile")
    if not isinstance(content, str):
        fields = [("description", "角色描述"), ("personality", "性格"), ("scenario", "场景"),
                  ("mes_example", "对话示例"), ("first_mes", "开场参考"),
                  ("system_prompt", "角色指令"), ("post_history_instructions", "补充指令")]
        content = "\n\n".join(label + "\n" + card[key] for key, label in fields if isinstance(card.get(key), str) and card[key].strip())
    tags = card.get("tags") if isinstance(card.get("tags"), list) else []
    return {"name": name.strip(), "content": content, "tags": [tag for tag in tags if isinstance(tag, str)]}


async def selected(conn, user_card_id: str | None, character_ids: list[str],
                   world_card_id: str | None = None, style_card_id: str | None = None) -> dict:
    if len(character_ids) != len(set(character_ids)):
        raise SpecError("参与角色重复，请每张卡只选择一次")
    if user_card_id and user_card_id in character_ids:
        raise SpecError("用户身份卡不能同时作为参与角色")
    cards = {}
    for card_id in ([user_card_id] if user_card_id else []) + character_ids:
        card = await get_card(conn, card_id)
        if not card or card["kind"] != "character":
            raise SpecError("所选角色卡不存在或类型不符，请重新选择")
        cards[card_id] = card
    result = {"user": cards.get(user_card_id), "participants": [cards[card_id] for card_id in character_ids]}
    for key, card_id in (("world_background", world_card_id), ("writing_style", style_card_id)):
        result[key] = None
        if card_id:
            material = await get_card(conn, card_id)
            if not material or material["kind"] != key:
                raise SpecError("所选资料不存在或类型不符，请重新选择")
            result[key] = material
    return result


def render_field(field: str, selection: dict) -> str:
    """Format one material field from a selection mapping without running preset macros."""
    if not selection:
        return ""
    user = selection.get("user")
    participants = selection.get("participants") or []
    user_name = user["name"] if user else "用户"

    def render(card: dict) -> str:
        content = re.sub(
            r"\{\{\s*(char|user)\s*\}\}",
            lambda match: card["name"] if match[1].lower() == "char" else user_name,
            card["content"],
            flags=re.IGNORECASE,
        )
        return "【" + card["name"] + "】\n" + content

    if field == "user_profile":
        return ("用户身份资料\n" + render(user)) if user else ""
    if field == "character_profiles":
        return ("参与角色资料（不设主角色）\n" + "\n\n".join(render(card) for card in participants)) if participants else ""
    if field == "world_background":
        material = selection.get("world_background")
        return ("世界观与背景设定\n【" + material["name"] + "】\n" + material["content"]) if material else ""
    if field == "writing_style":
        material = selection.get("writing_style")
        return ("文风及示例\n【" + material["name"] + "】\n" + material["content"]) if material else ""
    return ""


def fill(pipeline: Pipeline, selection: dict) -> dict[str, str]:
    """Return literal fragment contents; card text must not execute preset macros."""
    result = {}
    if selection.get("user"):
        fragment = preset_fields.require_empty(pipeline, "user_profile")
        result[fragment.id] = render_field("user_profile", selection)
    if selection.get("participants"):
        fragment = preset_fields.require_empty(pipeline, "character_profiles")
        result[fragment.id] = render_field("character_profiles", selection)
    for key in ("world_background", "writing_style"):
        if selection.get(key):
            fragment = preset_fields.require_empty(pipeline, key)
            result[fragment.id] = render_field(key, selection)
    return result


def default_pipeline() -> Pipeline:
    return Pipeline(id="session_materials", name="会话资料配置", layers=[
        Layer(id="base", name="基础提示", fragments=[Fragment(id="base_prompt", name="基础提示", content=store.SYSTEM_PROMPT)]),
        Layer(id="roles", name="会话资料", collapse="never", injection=Injection(mode="ordered"), fragments=[
            Fragment(id="user_profile", name="用户身份", fill_field="user_profile", order=1),
            Fragment(id="character_profiles", name="参与角色", fill_field="character_profiles", order=2),
            Fragment(id="world_background", name="世界观与背景设定", fill_field="world_background", order=3),
            Fragment(id="writing_style", name="文风及示例", fill_field="writing_style", order=4),
        ]),
    ])
