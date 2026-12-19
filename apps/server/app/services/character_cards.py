"""Typed context materials share storage; structured character cards support CCv2/CCv3, avatars & greetings."""
from __future__ import annotations

import base64
import json
import re
import struct
import zlib
from pathlib import Path
from typing import Any

from prompt_engine import Fragment, Injection, Layer, Pipeline, SpecError

from ..db import session as dbsession, store
from . import preset_fields

MAX_IMPORT_BYTES = 10 * 1024 * 1024
MAX_AVATAR_BYTES = 5 * 1024 * 1024
MAX_CONTENT_CHARS = 1000000

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
STRUCTURED_TEXT_FIELDS = (
    ("description", "角色描述"),
    ("personality", "性格"),
    ("scenario", "场景"),
    ("mes_example", "对话示例"),
    ("first_mes", "开场参考"),
    ("system_prompt", "角色指令"),
    ("post_history_instructions", "补充指令"),
)
ALLOWED_CARD_SPECS = ("native", "chara_card_v1", "chara_card_v2", "chara_card_v3")
_IMAGE_MIME_BY_EXT = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}


# --------------------------------------------------------------------------- #
# Avatar asset helpers (isolated under db_path().parent / assets / avatars)
# --------------------------------------------------------------------------- #
def avatars_dir() -> Path:
    return dbsession.db_path().parent / "assets" / "avatars"


def detect_image_format(data: bytes) -> tuple[str, str] | None:
    if data.startswith(PNG_SIGNATURE):
        return ".png", "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg", "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp", "image/webp"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return ".gif", "image/gif"
    return None


def _safe_card_id_stem(card_id: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "", card_id or "")
    if not cleaned:
        raise ValueError("无效的角色卡 ID")
    return cleaned


def save_avatar(card_id: str, raw_bytes: bytes) -> str:
    if not raw_bytes:
        raise ValueError("头像图片为空")
    if len(raw_bytes) > MAX_AVATAR_BYTES:
        raise ValueError("头像图片不能超过 5 MB")
    detected = detect_image_format(raw_bytes)
    if detected is None:
        raise ValueError("头像仅支持 PNG、JPEG、WebP 或 GIF 图片")
    ext, _mime = detected
    stem = _safe_card_id_stem(card_id)
    target_dir = avatars_dir()
    target_dir.mkdir(parents=True, exist_ok=True)
    for old in target_dir.glob(f"{stem}.*"):
        try:
            old.unlink()
        except OSError:
            pass
    filename = f"{stem}{ext}"
    (target_dir / filename).write_bytes(raw_bytes)
    return filename


def resolve_avatar_file(avatar_path: str | None) -> tuple[Path, str] | None:
    if not avatar_path:
        return None
    name = Path(avatar_path).name
    if name != avatar_path or ".." in name:
        return None
    full = avatars_dir() / name
    if not full.is_file():
        return None
    mime = _IMAGE_MIME_BY_EXT.get(full.suffix.lower(), "application/octet-stream")
    return full, mime


def delete_avatar_file(avatar_path: str | None) -> None:
    resolved = resolve_avatar_file(avatar_path)
    if resolved is not None:
        try:
            resolved[0].unlink()
        except OSError:
            pass


# --------------------------------------------------------------------------- #
# Structured CCv2 / CCv3 normalization, greetings & export
# --------------------------------------------------------------------------- #
def normalize_card_data(raw: dict[str, Any] | None) -> dict[str, Any] | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError("card_data 必须是一个对象")
    def _str(key: str) -> str:
        val = raw.get(key)
        return val if isinstance(val, str) else ""

    alt_raw = raw.get("alternate_greetings")
    alt_greetings = [item for item in alt_raw if isinstance(item, str)] if isinstance(alt_raw, list) else []
    group_raw = raw.get("group_only_greetings")
    group_greetings = [item for item in group_raw if isinstance(item, str)] if isinstance(group_raw, list) else []
    ext_raw = raw.get("extensions")
    extensions = dict(ext_raw) if isinstance(ext_raw, dict) else {}
    book_raw = raw.get("character_book")
    character_book = dict(book_raw) if isinstance(book_raw, dict) else None

    data: dict[str, Any] = {
        "description": _str("description"),
        "personality": _str("personality"),
        "scenario": _str("scenario"),
        "mes_example": _str("mes_example"),
        "first_mes": _str("first_mes"),
        "alternate_greetings": alt_greetings,
        "system_prompt": _str("system_prompt"),
        "post_history_instructions": _str("post_history_instructions"),
        "creator": _str("creator"),
        "creator_notes": _str("creator_notes"),
        "character_version": _str("character_version"),
        "extensions": extensions,
    }
    if character_book is not None:
        data["character_book"] = character_book
    if group_greetings:
        data["group_only_greetings"] = group_greetings
    return data


def compile_content_from_card_data(card_data: dict[str, Any] | None, *, exclude_first_mes: bool = False) -> str:
    if not isinstance(card_data, dict):
        return ""
    parts: list[str] = []
    for key, label in STRUCTURED_TEXT_FIELDS:
        if exclude_first_mes and key == "first_mes":
            continue
        val = card_data.get(key)
        if isinstance(val, str) and val.strip():
            parts.append(f"{label}\n{val}")
    return "\n\n".join(parts)


def greetings_of(card: dict[str, Any] | None) -> list[dict[str, Any]]:
    if not isinstance(card, dict):
        return []
    card_data = card.get("card_data")
    if not isinstance(card_data, dict):
        return []
    items: list[dict[str, Any]] = []
    first_mes = card_data.get("first_mes")
    if isinstance(first_mes, str) and first_mes.strip():
        items.append({"index": len(items), "label": "主开场白", "text": first_mes})
    alt_list = card_data.get("alternate_greetings")
    if isinstance(alt_list, list):
        for alt_no, text in enumerate(alt_list, start=1):
            if isinstance(text, str) and text.strip():
                items.append({"index": len(items), "label": f"备用开场白 #{alt_no}", "text": text})
    return items


def _expand_identity_placeholders(text: str, char_name: str, user_name: str) -> str:
    return re.sub(
        r"\{\{\s*(char|user)\s*\}\}",
        lambda match: char_name if match[1].lower() == "char" else user_name,
        text,
        flags=re.IGNORECASE,
    )


def render_greeting(card: dict[str, Any], greeting_index: int, user_name: str = "用户") -> str:
    items = greetings_of(card)
    if greeting_index < 0 or greeting_index >= len(items):
        raise ValueError(f"角色卡「{card.get('name', '')}」没有编号为 {greeting_index} 的开场白")
    return _expand_identity_placeholders(items[greeting_index]["text"], str(card.get("name") or ""), user_name)


def _embedded_metadata_summary(card_data: dict[str, Any] | None) -> tuple[bool, int]:
    if not isinstance(card_data, dict):
        return False, 0
    book = card_data.get("character_book")
    has_worldbook = bool(isinstance(book, dict) and book.get("entries"))
    ext = card_data.get("extensions")
    regex_scripts = ext.get("regex_scripts") if isinstance(ext, dict) else None
    regex_count = len([r for r in regex_scripts if isinstance(r, dict)]) if isinstance(regex_scripts, list) else 0
    return has_worldbook, regex_count


def public(row) -> dict:
    result = dict(row)
    result["tags"] = json.loads(result.pop("tags_json") or "[]")
    raw_card_data = result.pop("card_data_json", None)
    card_data = json.loads(raw_card_data) if raw_card_data else None
    avatar_path = result.pop("avatar_path", None)
    result.pop("deleted_at", None)
    result["card_spec"] = result.get("card_spec") or "native"
    result["card_data"] = card_data
    result["avatar_url"] = f"/api/assets/avatars/{result['id']}" if avatar_path else None
    result["greetings"] = greetings_of({"name": result["name"], "card_data": card_data})
    has_wb, regex_count = _embedded_metadata_summary(card_data)
    result["has_embedded_worldbook"] = has_wb
    result["embedded_regex_count"] = regex_count
    result["linked_lorebook_id"] = None
    result["linked_regex_count"] = 0
    return result


async def _enrich_linked_assets(conn, cards: list[dict]) -> list[dict]:
    char_cards = [c for c in cards if c.get("kind") == "character" and c.get("id")]
    if not char_cards:
        return cards
    ids = [str(c["id"]) for c in char_cards]
    placeholders = ",".join("?" for _ in ids)
    lore_cur = await conn.execute(
        f"SELECT owner_id, id FROM lorebooks WHERE scope='character' AND owner_id IN ({placeholders}) ORDER BY created_at ASC",
        ids,
    )
    lore_by_owner: dict[str, str] = {}
    for row in await lore_cur.fetchall():
        oid = str(row["owner_id"])
        if oid not in lore_by_owner:
            lore_by_owner[oid] = str(row["id"])
    await lore_cur.close()

    rx_cur = await conn.execute(
        f"SELECT owner_id, COUNT(*) AS cnt FROM regex_rules WHERE owner_kind='character' AND owner_id IN ({placeholders}) GROUP BY owner_id",
        ids,
    )
    rx_by_owner = {str(row["owner_id"]): int(row["cnt"] or 0) for row in await rx_cur.fetchall()}
    await rx_cur.close()

    for card in char_cards:
        cid = str(card["id"])
        card["linked_lorebook_id"] = lore_by_owner.get(cid)
        card["linked_regex_count"] = rx_by_owner.get(cid, 0)
    return cards


# --------------------------------------------------------------------------- #
# DB queries
# --------------------------------------------------------------------------- #
async def list_cards(conn, kind: str = "character") -> list[dict]:
    if kind == "guidance":
        cursor = await conn.execute(
            "SELECT * FROM character_cards WHERE kind=? AND deleted_at IS NULL "
            "ORDER BY sort_order ASC, updated_at DESC, id ASC",
            (kind,),
        )
    else:
        cursor = await conn.execute(
            "SELECT * FROM character_cards WHERE kind=? AND deleted_at IS NULL ORDER BY updated_at DESC, id",
            (kind,),
        )
    items = [public(row) for row in await cursor.fetchall()]
    if kind == "character":
        await _enrich_linked_assets(conn, items)
    return items


async def get_card(conn, card_id: str, *, include_deleted: bool = False) -> dict | None:
    sql = "SELECT * FROM character_cards WHERE id=?"
    if not include_deleted:
        sql += " AND deleted_at IS NULL"
    row = await (await conn.execute(sql, (card_id,))).fetchone()
    if not row:
        return None
    card = public(row)
    if card.get("kind") == "character":
        await _enrich_linked_assets(conn, [card])
    return card


async def get_card_raw(conn, card_id: str, *, include_deleted: bool = False) -> dict | None:
    sql = "SELECT * FROM character_cards WHERE id=?"
    if not include_deleted:
        sql += " AND deleted_at IS NULL"
    row = await (await conn.execute(sql, (card_id,))).fetchone()
    return dict(row) if row else None


async def insert(
    conn,
    name: str,
    content: str,
    tags: list[str],
    kind: str = "character",
    *,
    card_spec: str = "native",
    card_data: dict[str, Any] | None = None,
    avatar_bytes: bytes | None = None,
) -> dict:
    card_id, stamp = store.new_id("char"), store.now()
    row = await (
        await conn.execute(
            "SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM character_cards WHERE kind=? AND deleted_at IS NULL",
            (kind,),
        )
    ).fetchone()
    next_order = int(row["max_order"] or 0) + 1
    normalized_data = normalize_card_data(card_data) if card_data is not None else None
    spec = card_spec if card_spec in ALLOWED_CARD_SPECS else "native"
    if normalized_data is not None and spec == "native":
        spec = "chara_card_v3"
    avatar_path = save_avatar(card_id, avatar_bytes) if avatar_bytes else None
    await conn.execute(
        "INSERT INTO character_cards(id,name,content,tags_json,created_at,updated_at,kind,sort_order,"
        "avatar_path,card_spec,card_data_json,deleted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL)",
        (
            card_id,
            name,
            content,
            json.dumps(tags, ensure_ascii=False),
            stamp,
            stamp,
            kind,
            next_order,
            avatar_path,
            spec,
            json.dumps(normalized_data, ensure_ascii=False) if normalized_data is not None else None,
        ),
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
        "UPDATE character_cards SET sort_order=? WHERE id=? AND kind=? AND deleted_at IS NULL",
        [(index, card_id, kind) for index, card_id in enumerate(final_ids, start=1)],
    )
    return await list_cards(conn, kind)


# --------------------------------------------------------------------------- #
# PNG chunk reading (tEXt / iTXt / zTXt) & CCv3 PNG/JSON export
# --------------------------------------------------------------------------- #
def _safe_zlib_decompress(compressed: bytes) -> bytes:
    decompressor = zlib.decompressobj()
    out = decompressor.decompress(compressed, MAX_IMPORT_BYTES + 1)
    if len(out) > MAX_IMPORT_BYTES or not decompressor.eof:
        raise ValueError("PNG 压缩角色数据超出允许大小")
    return out


def _extract_png_card_payload(data: bytes) -> bytes:
    if not data.startswith(PNG_SIGNATURE):
        raise ValueError("不是有效的 PNG 角色卡")
    offset, metadata = 8, {}
    while offset + 12 <= len(data):
        size = struct.unpack(">I", data[offset:offset + 4])[0]
        kind = data[offset + 4:offset + 8]
        end = offset + 8 + size
        if end + 4 > len(data):
            raise ValueError("PNG 数据不完整")
        payload = data[offset + 8:end]
        if kind in (b"tEXt", b"iTXt", b"zTXt"):
            expected_crc = struct.unpack(">I", data[end:end + 4])[0]
            if (zlib.crc32(kind + payload) & 0xFFFFFFFF) != expected_crc:
                raise ValueError("PNG 角色数据校验失败")
            if kind == b"tEXt":
                key, sep, value = payload.partition(b"\x00")
                if sep and key.lower() in (b"chara", b"ccv3"):
                    metadata[key.lower()] = value
            elif kind == b"zTXt":
                key, sep, rest = payload.partition(b"\x00")
                if sep and key.lower() in (b"chara", b"ccv3"):
                    if len(rest) < 1 or rest[0] != 0:
                        raise ValueError("不支持的 PNG zTXt 压缩方式")
                    metadata[key.lower()] = _safe_zlib_decompress(rest[1:])
            elif kind == b"iTXt":
                key, sep, rest = payload.partition(b"\x00")
                if sep and key.lower() in (b"chara", b"ccv3"):
                    if len(rest) < 2:
                        raise ValueError("PNG iTXt 数据不完整")
                    comp_flag, comp_method = rest[0], rest[1]
                    rest = rest[2:]
                    _lang, sep1, rest = rest.partition(b"\x00")
                    if not sep1:
                        raise ValueError("PNG iTXt 语言标签不完整")
                    _trans, sep2, text_bytes = rest.partition(b"\x00")
                    if not sep2:
                        raise ValueError("PNG iTXt 翻译关键字不完整")
                    if comp_flag == 1:
                        if comp_method != 0:
                            raise ValueError("不支持的 PNG iTXt 压缩方式")
                        text_bytes = _safe_zlib_decompress(text_bytes)
                    metadata[key.lower()] = text_bytes
        offset = end + 4
        if kind == b"IEND":
            break
    encoded = metadata.get(b"ccv3") or metadata.get(b"chara")
    if not encoded:
        raise ValueError("图片未包含角色卡数据")
    stripped = encoded.strip()
    if stripped.startswith(b"{"):
        return stripped
    compact = re.sub(rb"\s+", b"", stripped)
    return base64.b64decode(compact, validate=True)


def parse_import(data: bytes, filename: str) -> dict:
    if len(data) > MAX_IMPORT_BYTES:
        raise ValueError("角色卡文件不能超过 10 MB")
    avatar_bytes: bytes | None = None
    if filename.lower().endswith(".png"):
        avatar_bytes = data if len(data) <= MAX_AVATAR_BYTES else None
        payload_bytes = _extract_png_card_payload(data)
    elif filename.lower().endswith(".json"):
        payload_bytes = data
    else:
        raise ValueError("请选择 JSON 或 PNG 角色卡")
    raw = json.loads(payload_bytes.decode("utf-8-sig"))
    if not isinstance(raw, dict):
        raise ValueError("角色卡必须是一个 JSON 对象")
    raw_spec = str(raw.get("spec") or "").strip()
    card = raw.get("data", raw) if raw_spec else raw
    if not isinstance(card, dict):
        raise ValueError("角色卡 data 格式错误")
    name = card.get("name") or card.get("char_name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("角色卡缺少名称")

    if raw_spec in ("chara_card_v3", "chara_card_v2"):
        card_spec = raw_spec
    elif any(key in card for key, _ in STRUCTURED_TEXT_FIELDS) and not (card.get("content") or card.get("profile")):
        card_spec = "chara_card_v1"
    else:
        card_spec = "native"

    has_structured = card_spec != "native" or any(
        key in card for key in (
            "description", "personality", "scenario", "mes_example", "first_mes",
            "alternate_greetings", "system_prompt", "post_history_instructions",
            "creator", "creator_notes", "character_version", "extensions", "character_book",
        )
    )
    card_data = normalize_card_data(card) if has_structured else None

    explicit_content = card.get("content") or card.get("profile")
    if isinstance(explicit_content, str) and explicit_content.strip():
        content = explicit_content
    else:
        content = compile_content_from_card_data(card_data)
        if not content.strip() and isinstance(card_data, dict):
            alt_first = next((g for g in card_data.get("alternate_greetings", []) if g.strip()), "")
            content = card_data.get("creator_notes") or alt_first or name.strip()

    tags = card.get("tags") if isinstance(card.get("tags"), list) else []
    return {
        "name": name.strip(),
        "content": content,
        "tags": [tag for tag in tags if isinstance(tag, str)],
        "card_spec": card_spec,
        "card_data": card_data,
        "avatar_bytes": avatar_bytes,
    }


def _png_chunk(kind: bytes, payload: bytes) -> bytes:
    crc = zlib.crc32(kind + payload) & 0xFFFFFFFF
    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", crc)


def _minimal_png() -> bytes:
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)
    idat = zlib.compress(b"\x00\x63\x66\xf1\xff")
    return PNG_SIGNATURE + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


def _build_export_data_dict(card: dict[str, Any]) -> dict[str, Any]:
    cd = card.get("card_data") if isinstance(card.get("card_data"), dict) else {}
    description = cd.get("description") if cd else (card.get("content") or "")
    out: dict[str, Any] = {
        "name": card["name"],
        "description": description or "",
        "personality": cd.get("personality", ""),
        "scenario": cd.get("scenario", ""),
        "first_mes": cd.get("first_mes", ""),
        "mes_example": cd.get("mes_example", ""),
        "creator_notes": cd.get("creator_notes", ""),
        "system_prompt": cd.get("system_prompt", ""),
        "post_history_instructions": cd.get("post_history_instructions", ""),
        "alternate_greetings": list(cd.get("alternate_greetings") or []),
        "tags": list(card.get("tags") or []),
        "creator": cd.get("creator", ""),
        "character_version": cd.get("character_version", ""),
        "extensions": dict(cd.get("extensions") or {}),
    }
    if isinstance(cd.get("character_book"), dict):
        out["character_book"] = cd["character_book"]
    if isinstance(cd.get("group_only_greetings"), list) and cd["group_only_greetings"]:
        out["group_only_greetings"] = list(cd["group_only_greetings"])
    return out


def export_card_json(card: dict[str, Any]) -> dict[str, Any]:
    return {
        "spec": "chara_card_v3",
        "spec_version": "3.0",
        "data": _build_export_data_dict(card),
    }


def export_card_png(card: dict[str, Any], base_png_bytes: bytes | None = None) -> bytes:
    src = base_png_bytes if (base_png_bytes and base_png_bytes.startswith(PNG_SIGNATURE)) else _minimal_png()
    data_dict = _build_export_data_dict(card)
    v2_b64 = base64.b64encode(
        json.dumps({"spec": "chara_card_v2", "spec_version": "2.0", "data": data_dict}, ensure_ascii=False).encode("utf-8")
    )
    v3_b64 = base64.b64encode(
        json.dumps({"spec": "chara_card_v3", "spec_version": "3.0", "data": data_dict}, ensure_ascii=False).encode("utf-8")
    )
    out = bytearray(PNG_SIGNATURE)
    offset = 8
    inserted = False
    while offset + 12 <= len(src):
        size = struct.unpack(">I", src[offset:offset + 4])[0]
        kind = src[offset + 4:offset + 8]
        end = offset + 8 + size
        if end + 4 > len(src):
            break
        payload = src[offset + 8:end]
        raw_chunk = src[offset:end + 4]
        offset = end + 4
        if kind in (b"tEXt", b"iTXt", b"zTXt"):
            key, _, _ = payload.partition(b"\x00")
            if key.lower() in (b"chara", b"ccv3"):
                continue
        if kind == b"IEND" and not inserted:
            out.extend(_png_chunk(b"tEXt", b"chara\x00" + v2_b64))
            out.extend(_png_chunk(b"tEXt", b"ccv3\x00" + v3_b64))
            inserted = True
        out.extend(raw_chunk)
        if kind == b"IEND":
            break
    if not inserted:
        out.extend(_png_chunk(b"tEXt", b"chara\x00" + v2_b64))
        out.extend(_png_chunk(b"tEXt", b"ccv3\x00" + v3_b64))
        out.extend(_png_chunk(b"IEND", b""))
    return bytes(out)


# --------------------------------------------------------------------------- #
# Session selection, macro fields & fill-slot rendering
# --------------------------------------------------------------------------- #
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


def _card_body(card: dict[str, Any], *, exclude_first_mes: bool = False) -> str:
    if exclude_first_mes and isinstance(card.get("card_data"), dict):
        compiled = compile_content_from_card_data(card["card_data"], exclude_first_mes=True)
        if compiled.strip():
            return compiled
    return str(card.get("content") or "")


def _card_structured_field(card: dict[str, Any], key: str) -> str:
    cd = card.get("card_data")
    if isinstance(cd, dict):
        val = cd.get(key)
        if isinstance(val, str) and val.strip():
            return val
        return ""
    if key == "description":
        return str(card.get("content") or "")
    return ""


def macro_card_fields(selection: dict | None) -> dict[str, str]:
    """Return card-derived values for ST card macros ({{persona}}, {{description}}, etc.)."""
    if not isinstance(selection, dict):
        return {}
    user = selection.get("user")
    participants = selection.get("participants") or []
    user_name = user["name"] if isinstance(user, dict) and user.get("name") else "用户"
    result: dict[str, str] = {}
    if isinstance(user, dict):
        persona_raw = _card_structured_field(user, "description") or str(user.get("content") or "")
        result["persona"] = _expand_identity_placeholders(persona_raw, user_name, user_name)

    def _join_participants(field_key: str) -> str:
        chunks: list[str] = []
        for card in participants:
            if not isinstance(card, dict):
                continue
            raw_val = _card_structured_field(card, field_key)
            if not raw_val.strip():
                continue
            expanded = _expand_identity_placeholders(raw_val, str(card.get("name") or ""), user_name)
            if len(participants) > 1:
                chunks.append(f"【{card['name']}】\n{expanded}")
            else:
                chunks.append(expanded)
        return "\n\n".join(chunks)

    if participants:
        result["description"] = _join_participants("description")
        result["personality"] = _join_participants("personality")
        result["scenario"] = _join_participants("scenario")
        result["mesExamples"] = _join_participants("mes_example")
        result["charPrompt"] = _join_participants("system_prompt")
        result["charInstruction"] = _join_participants("post_history_instructions")
    return result


def render_field(field: str, selection: dict, *, exclude_first_mes: bool = False) -> str:
    """Format one material field from a selection mapping without running preset macros."""
    if not selection:
        return ""
    user = selection.get("user")
    participants = selection.get("participants") or []
    user_name = user["name"] if user else "用户"

    def render(card: dict, *, skip_first: bool = False) -> str:
        body = _card_body(card, exclude_first_mes=skip_first)
        content = _expand_identity_placeholders(body, card["name"], user_name)
        return "【" + card["name"] + "】\n" + content

    def render_detail(key: str) -> str:
        chunks: list[str] = []
        for card in participants:
            raw_val = _card_structured_field(card, key)
            if not raw_val.strip():
                continue
            expanded = _expand_identity_placeholders(raw_val, card["name"], user_name)
            if len(participants) > 1:
                chunks.append("【" + card["name"] + "】\n" + expanded)
            else:
                chunks.append(expanded)
        return "\n\n".join(chunks)

    if field == "user_profile":
        return ("用户身份资料\n" + render(user)) if user else ""
    if field == "character_profiles":
        return (
            "参与角色资料（不设主角色）\n"
            + "\n\n".join(render(card, skip_first=exclude_first_mes) for card in participants)
        ) if participants else ""
    if field == "char_description":
        return render_detail("description")
    if field == "char_personality":
        return render_detail("personality")
    if field == "char_scenario":
        return render_detail("scenario")
    if field == "dialogue_examples":
        return render_detail("mes_example")
    if field in ("world_background", "world_info_before", "world_info_after"):
        material = selection.get("world_background")
        return ("世界观与背景设定\n【" + material["name"] + "】\n" + material["content"]) if material else ""
    if field == "writing_style":
        material = selection.get("writing_style")
        return ("文风及示例\n【" + material["name"] + "】\n" + material["content"]) if material else ""
    return ""


def fill(pipeline: Pipeline, selection: dict, *, exclude_first_mes: bool = False) -> dict[str, str]:
    """Return literal fragment contents; card text must not execute preset macros."""
    result: dict[str, str] = {}
    found = preset_fields.targets(pipeline)

    if selection.get("user"):
        fragment = preset_fields.require_empty(pipeline, "user_profile")
        result[fragment.id] = render_field("user_profile", selection)

    if selection.get("participants"):
        if "character_profiles" in found:
            fragment = preset_fields.require_empty(pipeline, "character_profiles")
            result[fragment.id] = render_field("character_profiles", selection, exclude_first_mes=exclude_first_mes)
        else:
            status = preset_fields.availability(pipeline)["character_profiles"]
            if not status["available"]:
                label = next(item["label"] for item in preset_fields.FIELDS if item["value"] == "character_profiles")
                raise SpecError(label + "：" + status["reason"])
            for detail_field in preset_fields.CHAR_DETAIL_FIELDS:
                slot = found.get(detail_field)
                if slot and slot[1] and not slot[0].content.strip():
                    result[slot[0].id] = render_field(detail_field, selection, exclude_first_mes=exclude_first_mes)

    if selection.get("world_background"):
        if "world_background" in found:
            fragment = preset_fields.require_empty(pipeline, "world_background")
            result[fragment.id] = render_field("world_background", selection)
        else:
            status = preset_fields.availability(pipeline)["world_background"]
            if not status["available"]:
                label = next(item["label"] for item in preset_fields.FIELDS if item["value"] == "world_background")
                raise SpecError(label + "：" + status["reason"])
            for wi_field in ("world_info_before", "world_info_after"):
                slot = found.get(wi_field)
                if slot and slot[1] and not slot[0].content.strip():
                    result[slot[0].id] = render_field("world_background", selection)
                    break

    if selection.get("writing_style"):
        fragment = preset_fields.require_empty(pipeline, "writing_style")
        result[fragment.id] = render_field("writing_style", selection)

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
