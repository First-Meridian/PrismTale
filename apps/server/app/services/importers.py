"""Unified Smart Auto-Detect Importer for SillyTavern & community assets.

Supports:
- .charx (ZIP archive containing card.json + assets/, protected against ZipSlip & zip bombs)
- CCv1 / CCv2 / CCv3 Character Cards (.png / .json) with auto-unpack of lorebook & regexes
- SillyTavern Chat Presets (.json with prompts[] / prompt_order[])
- SillyTavern World Info Lorebooks (.json with entries)
- SillyTavern Regex Scripts (.json object or array with findRegex/replaceString)
- SillyTavern Quick Replies (.json with qrList[]) -> guidance snippets
- SillyTavern Chat Logs (.jsonl with chat_metadata / is_user / mes / swipes)
- PrismTale Session Export (.json with session + messages)
"""
from __future__ import annotations

import io
import json
import re
import zipfile
from pathlib import PurePosixPath
from typing import Any, Dict, List, Optional, Tuple

import aiosqlite
from prompt_engine import from_st_regex_scripts, from_st_world_info

from ..db import store
from . import (
    character_cards,
    lorebooks,
    presets as preset_service,
    regex_rules,
    session_import_search,
    variables as var_service,
)

MAX_SMART_IMPORT_BYTES = 25 * 1024 * 1024
MAX_ZIP_UNCOMPRESSED = 50 * 1024 * 1024
MAX_ZIP_FILES = 300
_ZIP_MAGIC = b"PK\x03\x04"

_MVU_OR_SCRIPT_RE = re.compile(
    r"(<script\b|<!doctype\s+html|<UpdateVariable|TavernHelper|<%[\s=-])",
    re.IGNORECASE,
)


def _stem(filename: str) -> str:
    base = filename.replace("\\", "/").rsplit("/", 1)[-1]
    if "." in base:
        return base.rsplit(".", 1)[0]
    return base or "未命名导入"


def _validate_zip_member_path(name: str) -> str:
    norm = name.replace("\\", "/")
    if norm.startswith("/") or re.match(r"^[A-Za-z]:", norm):
        raise ValueError(f"压缩包包含非法绝对路径：{name}")
    parts = PurePosixPath(norm).parts
    if any(p == ".." for p in parts):
        raise ValueError(f"压缩包包含路径穿越成员：{name}")
    return norm


def _parse_charx(raw_bytes: bytes, filename: str) -> Tuple[Dict[str, Any], Optional[bytes], Dict[str, Any]]:
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw_bytes))
    except zipfile.BadZipFile as exc:
        raise ValueError("不是有效的 CHARX (ZIP) 压缩包") from exc

    with zf:
        infos = zf.infolist()
        if len(infos) > MAX_ZIP_FILES:
            raise ValueError(f"CHARX 压缩包内文件过多（最多 {MAX_ZIP_FILES} 个）")
        total_uncompressed = 0
        member_map: Dict[str, zipfile.ZipInfo] = {}
        for info in infos:
            safe_name = _validate_zip_member_path(info.filename)
            if info.is_dir():
                continue
            total_uncompressed += max(0, int(info.file_size))
            if total_uncompressed > MAX_ZIP_UNCOMPRESSED:
                raise ValueError("CHARX 解压体积超出 50 MB 安全限制")
            member_map[safe_name] = info
            member_map[safe_name.lower()] = info

        card_info = member_map.get("card.json")
        if card_info is None:
            raise ValueError("CHARX 压缩包缺少根目录 card.json")
        card_raw = zf.read(card_info)
        parsed_card = character_cards.parse_import(card_raw, "card.json")

        # Locate avatar image (prefer card.data.assets icon/main, else first image in assets/)
        avatar_bytes: Optional[bytes] = None
        asset_count = 0
        raw_json = json.loads(card_raw.decode("utf-8-sig"))
        data_obj = raw_json.get("data") if isinstance(raw_json.get("data"), dict) else raw_json
        assets_list = data_obj.get("assets") if isinstance(data_obj, dict) and isinstance(data_obj.get("assets"), list) else []
        candidate_paths: List[str] = []
        for asset in assets_list:
            if not isinstance(asset, dict):
                continue
            uri = str(asset.get("uri") or "")
            if uri.startswith("embeded://") or uri.startswith("embedded://"):
                rel = uri.split("://", 1)[1].lstrip("/")
                if asset.get("type") == "icon" and asset.get("name") == "main":
                    candidate_paths.insert(0, rel)
                elif asset.get("type") == "icon":
                    candidate_paths.append(rel)

        image_members = [
            name for name, info in member_map.items()
            if name == info.filename.replace("\\", "/") and name.lower().endswith((".png", ".jpg", ".jpeg", ".webp", ".gif"))
        ]
        asset_count = len(image_members)
        for cand in candidate_paths + image_members:
            info = member_map.get(cand) or member_map.get(cand.lower())
            if info is not None and info.file_size <= character_cards.MAX_AVATAR_BYTES:
                blob = zf.read(info)
                if character_cards.detect_image_format(blob) is not None:
                    avatar_bytes = blob
                    break

        parsed_card["avatar_bytes"] = avatar_bytes
        extra = {"asset_count": asset_count, "source_filename": filename}
        return parsed_card, avatar_bytes, extra


def _parse_st_jsonl(raw_bytes: bytes, filename: str) -> Dict[str, Any]:
    text = raw_bytes.decode("utf-8-sig")
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if not lines:
        raise ValueError("JSONL 文件为空")
    records: List[Dict[str, Any]] = []
    for line in lines:
        obj = json.loads(line)
        if not isinstance(obj, dict):
            raise ValueError("JSONL 每行必须是 JSON 对象")
        records.append(obj)

    metadata: Dict[str, Any] = {}
    turns: List[Dict[str, Any]] = []
    for idx, rec in enumerate(records):
        if idx == 0 and ("chat_metadata" in rec or ("user_name" in rec and "character_name" in rec and "mes" not in rec)):
            metadata = rec
            continue
        if "mes" in rec or "is_user" in rec or "swipes" in rec:
            turns.append(rec)

    if not turns:
        raise ValueError("JSONL 文件未包含可识别的 SillyTavern 对话记录")

    char_name = str(metadata.get("character_name") or "").strip()
    if not char_name:
        first_ai = next((t for t in turns if not t.get("is_user") and t.get("name")), None)
        char_name = str(first_ai["name"]) if first_ai else _stem(filename)
    chat_meta = metadata.get("chat_metadata") if isinstance(metadata.get("chat_metadata"), dict) else {}
    raw_vars = chat_meta.get("variables") if isinstance(chat_meta.get("variables"), dict) else {}
    return {
        "title": f"{char_name} · 导入对话",
        "character_name": char_name,
        "user_name": str(metadata.get("user_name") or "用户"),
        "turns": turns,
        "variables": raw_vars,
    }


def _scan_compatibility_notes(text_blobs: List[str], *, worldbook_entries: int = 0, regex_count: int = 0, greetings_count: int = 0) -> List[str]:
    notes: List[str] = []
    if greetings_count > 1:
        notes.append(f"包含 {greetings_count} 条开场白，建会话后可在第 0 楼自由切换")
    if worldbook_entries > 0:
        notes.append(f"包含内嵌世界书（{worldbook_entries} 条），导入时将自动拆包并绑定到角色")
    if regex_count > 0:
        notes.append(f"包含 {regex_count} 条角色专属正则，导入时自动拆包并随角色上下场自动开关")
    joined = "\n".join(text_blobs)
    if _MVU_OR_SCRIPT_RE.search(joined):
        notes.append("检测到交互式 HTML / 脚本 / MVU 变量指令，已由 L2/L3 沙盒与变量引擎支持")
    return notes


def inspect_upload(raw_bytes: bytes, filename: str) -> Dict[str, Any]:
    """Sniff file format without mutating DB; returns kind, summary, and compatibility notes."""
    if not raw_bytes:
        raise ValueError("上传文件为空")
    if len(raw_bytes) > MAX_SMART_IMPORT_BYTES:
        raise ValueError("导入文件不能超过 25 MB")

    low_name = (filename or "").lower()

    # 1. CHARX (ZIP archive)
    if low_name.endswith(".charx") or raw_bytes.startswith(_ZIP_MAGIC):
        parsed, avatar, extra = _parse_charx(raw_bytes, filename)
        cd = parsed.get("card_data") or {}
        wb_entries = len((cd.get("character_book") or {}).get("entries") or [])
        rx_scripts = (cd.get("extensions") or {}).get("regex_scripts")
        rx_count = len(rx_scripts) if isinstance(rx_scripts, list) else 0
        greetings = character_cards.greetings_of({"name": parsed["name"], "card_data": cd})
        blobs = [str(parsed.get("content") or ""), json.dumps(cd, ensure_ascii=False)[:20000]]
        return {
            "kind": "charx",
            "label": "CHARX 角色卡包",
            "name": parsed["name"],
            "summary": {
                "card_spec": parsed.get("card_spec") or "chara_card_v3",
                "has_avatar": avatar is not None,
                "asset_count": extra["asset_count"],
                "greetings_count": len(greetings),
                "worldbook_entries": wb_entries,
                "regex_count": rx_count,
            },
            "compatibility": _scan_compatibility_notes(
                blobs, worldbook_entries=wb_entries, regex_count=rx_count, greetings_count=len(greetings)
            ),
            "warnings": [],
        }

    # 2. PNG Character Card
    if low_name.endswith(".png") or raw_bytes.startswith(character_cards.PNG_SIGNATURE):
        parsed = character_cards.parse_import(raw_bytes, filename if low_name.endswith(".png") else f"{filename}.png")
        cd = parsed.get("card_data") or {}
        wb_entries = len((cd.get("character_book") or {}).get("entries") or [])
        rx_scripts = (cd.get("extensions") or {}).get("regex_scripts")
        rx_count = len(rx_scripts) if isinstance(rx_scripts, list) else 0
        greetings = character_cards.greetings_of({"name": parsed["name"], "card_data": cd})
        blobs = [str(parsed.get("content") or ""), json.dumps(cd, ensure_ascii=False)[:20000]]
        return {
            "kind": "character_card",
            "label": "PNG 角色卡（CCv2/CCv3）",
            "name": parsed["name"],
            "summary": {
                "card_spec": parsed.get("card_spec") or "chara_card_v3",
                "has_avatar": parsed.get("avatar_bytes") is not None,
                "greetings_count": len(greetings),
                "worldbook_entries": wb_entries,
                "regex_count": rx_count,
            },
            "compatibility": _scan_compatibility_notes(
                blobs, worldbook_entries=wb_entries, regex_count=rx_count, greetings_count=len(greetings)
            ),
            "warnings": [],
        }

    # 3. JSONL SillyTavern Chat Log
    if low_name.endswith(".jsonl"):
        chat_data = _parse_st_jsonl(raw_bytes, filename)
        swipe_total = sum(
            len(t.get("swipes")) if isinstance(t.get("swipes"), list) and t.get("swipes") else 1
            for t in chat_data["turns"]
        )
        return {
            "kind": "st_chat_jsonl",
            "label": "SillyTavern 聊天记录（JSONL）",
            "name": chat_data["title"],
            "summary": {
                "turns_count": len(chat_data["turns"]),
                "messages_with_swipes": swipe_total,
                "character_name": chat_data["character_name"],
                "user_name": chat_data["user_name"],
            },
            "compatibility": [
                f"共识别 {len(chat_data['turns'])} 条对话楼层（含 {swipe_total} 个版本分支），导入后将保留完整多版本 swipes",
            ],
            "warnings": [],
        }

    # 4. JSON auto-classification
    try:
        parsed_json = json.loads(raw_bytes.decode("utf-8-sig"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise ValueError("无法识别的文件格式：请上传 .png / .charx / .json / .jsonl 文件") from exc

    # 4a. Array of ST Regex Scripts
    if isinstance(parsed_json, list):
        if parsed_json and all(isinstance(x, dict) and ("findRegex" in x or "find_regex" in x) for x in parsed_json):
            rules = from_st_regex_scripts(parsed_json)
            return {
                "kind": "regex_rules",
                "label": "SillyTavern 正则脚本组",
                "name": _stem(filename),
                "summary": {"regex_count": len(rules)},
                "compatibility": _scan_compatibility_notes([json.dumps(parsed_json, ensure_ascii=False)[:20000]]),
                "warnings": [],
            }
        raise ValueError("无法识别的 JSON 数组格式")

    if not isinstance(parsed_json, dict):
        raise ValueError("JSON 文件根节点必须是对象或正则数组")

    # 4b. Single ST Regex Script
    if "findRegex" in parsed_json or "find_regex" in parsed_json:
        rules = from_st_regex_scripts(parsed_json)
        return {
            "kind": "regex_rules",
            "label": "SillyTavern 正则脚本",
            "name": str(parsed_json.get("scriptName") or parsed_json.get("name") or _stem(filename)),
            "summary": {"regex_count": len(rules)},
            "compatibility": _scan_compatibility_notes([json.dumps(parsed_json, ensure_ascii=False)[:20000]]),
            "warnings": [],
        }

    # 4c. ST Quick Replies (qrList)
    if isinstance(parsed_json.get("qrList"), list):
        qrs = [q for q in parsed_json["qrList"] if isinstance(q, dict) and str(q.get("message") or "").strip()]
        return {
            "kind": "quick_replies",
            "label": "SillyTavern 快速回复（Quick Replies）",
            "name": str(parsed_json.get("name") or _stem(filename)),
            "summary": {"qr_count": len(qrs)},
            "compatibility": [f"共 {len(qrs)} 条快速回复，将导入至「资料库 → 常用指导词」供对话一键选用"],
            "warnings": [],
        }

    # 4d. PrismTale Session Export
    if isinstance(parsed_json.get("session"), dict) and isinstance(parsed_json.get("messages"), list):
        title = str(parsed_json["session"].get("title") or _stem(filename))
        return {
            "kind": "prismtale_session",
            "label": "PrismTale 会话备份",
            "name": title,
            "summary": {"messages_count": len(parsed_json["messages"])},
            "compatibility": ["将完整恢复对话消息、多版本与冻结预设快照"],
            "warnings": [],
        }

    # 4e. ST Chat Preset (prompts[] + prompt_order[]) OR native PrismTale pipeline (layers[])
    if (isinstance(parsed_json.get("prompts"), list) and isinstance(parsed_json.get("prompt_order"), list)) or isinstance(parsed_json.get("layers"), list):
        prompt_count = len(parsed_json.get("prompts") or parsed_json.get("layers") or [])
        return {
            "kind": "st_preset",
            "label": "对话预设（ST / PrismTale）",
            "name": str(parsed_json.get("name") or _stem(filename)),
            "summary": {"blocks_count": prompt_count},
            "compatibility": _scan_compatibility_notes([json.dumps(parsed_json, ensure_ascii=False)[:20000]]),
            "warnings": [],
        }

    # 4f. Character Card JSON (spec=chara_card_v2/v3 or description+first_mes)
    if (
        str(parsed_json.get("spec") or "").startswith("chara_card")
        or ("data" in parsed_json and isinstance(parsed_json["data"], dict) and ("first_mes" in parsed_json["data"] or "description" in parsed_json["data"]))
        or ("name" in parsed_json and ("first_mes" in parsed_json or "personality" in parsed_json or "mes_example" in parsed_json))
    ):
        parsed = character_cards.parse_import(raw_bytes, filename if low_name.endswith(".json") else f"{filename}.json")
        cd = parsed.get("card_data") or {}
        wb_entries = len((cd.get("character_book") or {}).get("entries") or [])
        rx_scripts = (cd.get("extensions") or {}).get("regex_scripts")
        rx_count = len(rx_scripts) if isinstance(rx_scripts, list) else 0
        greetings = character_cards.greetings_of({"name": parsed["name"], "card_data": cd})
        return {
            "kind": "character_card",
            "label": "JSON 角色卡（CCv1/V2/V3）",
            "name": parsed["name"],
            "summary": {
                "card_spec": parsed.get("card_spec") or "chara_card_v3",
                "has_avatar": False,
                "greetings_count": len(greetings),
                "worldbook_entries": wb_entries,
                "regex_count": rx_count,
            },
            "compatibility": _scan_compatibility_notes(
                [str(parsed.get("content") or ""), json.dumps(cd, ensure_ascii=False)[:20000]],
                worldbook_entries=wb_entries,
                regex_count=rx_count,
                greetings_count=len(greetings),
            ),
            "warnings": [],
        }

    # 4g. ST World Info Lorebook (entries dict or list)
    if "entries" in parsed_json and isinstance(parsed_json["entries"], (dict, list)):
        lb = from_st_world_info(parsed_json, default_name=_stem(filename))
        return {
            "kind": "lorebook",
            "label": "SillyTavern 世界书（World Info）",
            "name": lb.name,
            "summary": {"entries_count": len(lb.entries)},
            "compatibility": _scan_compatibility_notes([json.dumps(parsed_json, ensure_ascii=False)[:20000]]),
            "warnings": [],
        }

    raise ValueError("未能识别该 JSON 文件类型（支持预设、角色卡、世界书、正则、Quick Replies 与会话备份）")


async def _import_st_chat_jsonl(conn: aiosqlite.Connection, chat_data: Dict[str, Any], *, title_override: Optional[str] = None) -> Dict[str, Any]:
    providers = await store.list_providers(conn)
    provider = next((p for p in providers if p.get("enabled", 1)), providers[0] if providers else None)
    provider_id = provider["id"] if provider else None
    model_name = "imported"
    if provider:
        if provider.get("default_model"):
            model_name = str(provider["default_model"])
        else:
            prov_models = await store.list_models(conn, provider["id"])
            if prov_models:
                model_name = str(prov_models[0]["name"])
    title = (title_override or "").strip() or chat_data["title"]
    created = await store.insert_session(
        conn,
        provider_id=provider_id,
        model=model_name,
        title=title[:200],
        params={"protocol": "classic_chat", "stream": True},
        commit=False,
    )
    session_id = created["id"]
    if isinstance(chat_data.get("variables"), dict) and chat_data["variables"]:
        await var_service.set_chat_variables(conn, session_id, chat_data["variables"], merge=False, commit=False)
    last_user_id: Optional[str] = None
    msg_count = 0

    for turn in chat_data["turns"]:
        is_user = bool(turn.get("is_user"))
        is_system = bool(turn.get("is_system"))
        if is_system:
            continue
        if is_user:
            content = str(turn.get("mes") or "").strip()
            if not content:
                continue
            msg = await store.insert_message(
                conn,
                session_id=session_id,
                role="user",
                content=content,
                meta={"imported_from": "sillytavern_jsonl"},
                commit=False,
            )
            last_user_id = msg["id"]
            msg_count += 1
        else:
            raw_swipes = turn.get("swipes")
            swipes = [str(s) for s in raw_swipes if isinstance(s, str) and s.strip()] if isinstance(raw_swipes, list) else []
            primary = str(turn.get("mes") or "")
            if not swipes:
                if not primary.strip():
                    continue
                swipes = [primary]
            swipe_idx = turn.get("swipe_id")
            if not isinstance(swipe_idx, int) or swipe_idx < 0 or swipe_idx >= len(swipes):
                swipe_idx = swipes.index(primary) if primary in swipes else len(swipes) - 1
            extra_obj = turn.get("extra") if isinstance(turn.get("extra"), dict) else {}
            swipe_info = turn.get("swipe_info") if isinstance(turn.get("swipe_info"), list) else []
            for idx, body in enumerate(swipes):
                is_selected = idx == swipe_idx
                meta: Dict[str, Any] = {
                    "status": "done",
                    "imported_from": "sillytavern_jsonl",
                    "card_name": str(turn.get("name") or chat_data["character_name"]),
                }
                reasoning_val = None
                if idx < len(swipe_info) and isinstance(swipe_info[idx], dict):
                    s_extra = swipe_info[idx].get("extra")
                    if isinstance(s_extra, dict) and isinstance(s_extra.get("reasoning"), str) and s_extra["reasoning"].strip():
                        reasoning_val = s_extra["reasoning"].strip()
                if not reasoning_val and is_selected and isinstance(extra_obj.get("reasoning"), str) and extra_obj["reasoning"].strip():
                    reasoning_val = extra_obj["reasoning"].strip()
                if reasoning_val:
                    meta["reasoning"] = reasoning_val
                if last_user_id is None and is_selected:
                    meta["greeting"] = True
                    meta["greeting_index"] = 0
                await store.insert_message(
                    conn,
                    session_id=session_id,
                    role="assistant",
                    content=body,
                    meta=meta,
                    reply_to_id=last_user_id,
                    selected=is_selected,
                    commit=False,
                )
                msg_count += 1

    return {"id": session_id, "name": title, "messages_count": msg_count}


async def commit_upload(
    conn: aiosqlite.Connection,
    raw_bytes: bytes,
    filename: str,
    *,
    name_override: Optional[str] = None,
) -> Dict[str, Any]:
    """Detect format and commit asset(s) to SQLite in one clean unit."""
    inspected = inspect_upload(raw_bytes, filename)
    kind = inspected["kind"]
    final_name = (name_override or "").strip() or inspected["name"]

    if kind in ("charx", "character_card"):
        if kind == "charx":
            parsed, avatar_bytes, _extra = _parse_charx(raw_bytes, filename)
        else:
            parsed = character_cards.parse_import(raw_bytes, filename)
            avatar_bytes = parsed.pop("avatar_bytes", None)
        card = await character_cards.insert(
            conn,
            final_name,
            parsed["content"],
            parsed.get("tags") or [],
            "character",
            card_spec=parsed.get("card_spec") or "chara_card_v3",
            card_data=parsed.get("card_data"),
            avatar_bytes=avatar_bytes,
        )
        cd = card.get("card_data") if isinstance(card.get("card_data"), dict) else {}
        unpacked_lb_id: Optional[str] = None
        unpacked_lb_entries = 0
        unpacked_rx = 0
        if isinstance(cd.get("character_book"), dict) and cd["character_book"].get("entries"):
            lb = await lorebooks.unpack_character_book(
                conn,
                card_id=card["id"],
                card_name=card["name"],
                character_book=cd["character_book"],
                replace_existing=False,
                commit=False,
            )
            if lb is not None:
                unpacked_lb_id = lb["id"]
                unpacked_lb_entries = int(lb.get("entry_count") or 0)
        ext = cd.get("extensions")
        if isinstance(ext, dict) and isinstance(ext.get("regex_scripts"), list) and ext["regex_scripts"]:
            rx_list = await regex_rules.unpack_character_regexes(
                conn,
                card_id=card["id"],
                card_name=card["name"],
                extensions=ext,
                replace_existing=False,
                commit=False,
            )
            unpacked_rx = len(rx_list)
        await conn.commit()
        return {
            "kind": kind,
            "id": card["id"],
            "name": card["name"],
            "route": "/characters",
            "details": {
                "lorebook_id": unpacked_lb_id,
                "lorebook_entries": unpacked_lb_entries,
                "regex_rules_count": unpacked_rx,
            },
        }

    if kind == "st_preset":
        payload = json.loads(raw_bytes.decode("utf-8-sig"))
        created = await preset_service.import_any(conn, payload, name=final_name)
        return {
            "kind": kind,
            "id": created["id"],
            "name": created["name"],
            "route": f"/presets/{created['id']}",
            "details": {"version": created.get("version", 1)},
        }

    if kind == "lorebook":
        payload = json.loads(raw_bytes.decode("utf-8-sig"))
        created = await lorebooks.import_st_lorebook(conn, payload, name=final_name, scope="global")
        return {
            "kind": kind,
            "id": created["id"],
            "name": created["name"],
            "route": f"/lorebooks?book={created['id']}",
            "details": {"entry_count": created.get("entry_count", 0)},
        }

    if kind == "regex_rules":
        payload = json.loads(raw_bytes.decode("utf-8-sig"))
        items = await regex_rules.import_st_rules(conn, payload, owner_kind="global", folder=final_name)
        return {
            "kind": kind,
            "id": items[0]["id"] if items else "",
            "name": final_name,
            "route": "/regex",
            "details": {"regex_rules_count": len(items)},
        }

    if kind == "quick_replies":
        payload = json.loads(raw_bytes.decode("utf-8-sig"))
        created_ids: List[str] = []
        for qr in payload.get("qrList") or []:
            if not isinstance(qr, dict):
                continue
            msg_text = str(qr.get("message") or "").strip()
            if not msg_text:
                continue
            label = str(qr.get("label") or qr.get("title") or msg_text[:20]).strip()
            card = await character_cards.insert(
                conn,
                label[:200],
                msg_text,
                [final_name[:80], "QuickReply"],
                "guidance",
            )
            created_ids.append(card["id"])
        return {
            "kind": kind,
            "id": created_ids[0] if created_ids else "",
            "name": final_name,
            "route": "/materials/guidance",
            "details": {"imported_count": len(created_ids)},
        }

    if kind == "st_chat_jsonl":
        chat_data = _parse_st_jsonl(raw_bytes, filename)
        res = await _import_st_chat_jsonl(conn, chat_data, title_override=name_override)
        await conn.commit()
        return {
            "kind": kind,
            "id": res["id"],
            "name": res["name"],
            "route": f"/chat/{res['id']}",
            "details": {"messages_count": res["messages_count"]},
        }

    if kind == "prismtale_session":
        payload = json.loads(raw_bytes.decode("utf-8-sig"))
        row = await session_import_search.import_session_payload(conn, payload)
        if name_override and name_override.strip():
            await conn.execute("UPDATE sessions SET title=? WHERE id=?", (final_name[:200], row["id"]))
        await conn.commit()
        return {
            "kind": kind,
            "id": row["id"],
            "name": final_name[:200] if (name_override and name_override.strip()) else (row.get("title") or final_name),
            "route": f"/chat/{row['id']}",
            "details": {},
        }

    raise ValueError(f"不支持的导入类型：{kind}")
