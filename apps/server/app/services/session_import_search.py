"""Cross-session full-text search and exported-JSON session restoration."""
from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

import aiosqlite

from ..db import store


async def search_sessions(conn: aiosqlite.Connection, query: str, *, limit: int = 50) -> List[Dict[str, Any]]:
    needle = (query or "").strip()
    if not needle:
        return []
    needle_lower = needle.lower()
    sessions = await store.list_sessions(conn)
    if not sessions:
        return []

    session_by_id = {row["id"]: row for row in sessions}
    results: List[Dict[str, Any]] = []
    matched_session_ids: set[str] = set()

    # 1. Title / model matches first (preserving pinned + updated_at order):
    for row in sessions:
        haystack = f"{row.get('title') or ''} {row.get('model_name') or ''}".lower()
        if needle_lower in haystack:
            results.append({
                "session_id": row["id"],
                "title": row.get("title") or "未命名会话",
                "model": row.get("model_name") or "",
                "pinned": bool(row.get("pinned_at")),
                "match_source": "title",
                "message_id": None,
                "snippet": None,
            })
            matched_session_ids.add(row["id"])
            if len(results) >= limit:
                return results

    # 2. Full-text scan across effective message content (latest revision or original content):
    like_pattern = f"%{needle.replace('%', '').replace('_', '')}%"
    cursor = await conn.execute(
        "SELECT DISTINCT m.session_id FROM messages m "
        "LEFT JOIN document_message_revisions r ON r.message_id = m.id "
        "AND r.revision = (SELECT MAX(v.revision) FROM document_message_revisions v WHERE v.message_id = m.id) "
        "WHERE COALESCE(r.content, m.content) LIKE ?",
        (like_pattern,),
    )
    candidate_ids = {row[0] for row in await cursor.fetchall() if row[0] in session_by_id}
    await cursor.close()

    # Maintain session list order (pinned first, then recent):
    for session_row in sessions:
        sid = session_row["id"]
        if sid not in candidate_ids:
            continue
        rows = await store.list_messages(conn, sid, include_superseded=True, document_content=True)
        for msg in rows:
            content = msg.get("content") or ""
            idx = content.lower().find(needle_lower)
            if idx < 0:
                continue
            start = max(0, idx - 22)
            end = min(len(content), idx + len(needle) + 34)
            snippet = content[start:end].replace("\r\n", " ").replace("\n", " ")
            if start > 0:
                snippet = "…" + snippet
            if end < len(content):
                snippet = snippet + "…"
            turn_anchor_id = msg["id"] if msg["role"] == "user" else (msg.get("reply_to_id") or msg["id"])
            if sid in matched_session_ids:
                # Enrich existing title match with first message snippet if available:
                for existing in results:
                    if existing["session_id"] == sid and existing["snippet"] is None:
                        existing["message_id"] = turn_anchor_id
                        existing["snippet"] = snippet
                        break
            else:
                results.append({
                    "session_id": sid,
                    "title": session_row.get("title") or "未命名会话",
                    "model": session_row.get("model_name") or "",
                    "pinned": bool(session_row.get("pinned_at")),
                    "match_source": "message",
                    "message_id": turn_anchor_id,
                    "snippet": snippet,
                })
                matched_session_ids.add(sid)
            break
        if len(results) >= limit:
            break

    return results


async def import_session_payload(conn: aiosqlite.Connection, payload: Dict[str, Any]) -> Dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("导入文件格式错误：根结构必须是 JSON 对象")

    raw_session = payload.get("session")
    if not isinstance(raw_session, dict):
        raise ValueError("导入文件缺少 session 字段（请使用本应用导出的 JSON 会话文件）")

    raw_messages = payload.get("all_messages")
    if not isinstance(raw_messages, list) or not raw_messages:
        raw_messages = payload.get("messages")
    if not isinstance(raw_messages, list):
        raise ValueError("导入文件缺少 messages 列表")

    providers = await store.list_providers(conn)
    provider_by_id = {p["id"]: p for p in providers}
    orig_provider_id = raw_session.get("provider_id")
    chosen_provider: Optional[Dict[str, Any]] = None
    if isinstance(orig_provider_id, str) and orig_provider_id in provider_by_id:
        chosen_provider = provider_by_id[orig_provider_id]
    else:
        enabled_providers = [p for p in providers if p.get("enabled", 1)]
        chosen_provider = enabled_providers[0] if enabled_providers else (providers[0] if providers else None)

    provider_id = chosen_provider["id"] if chosen_provider else None
    model_name = (
        str(raw_session.get("model") or "").strip()
        or (str(chosen_provider.get("default_model") or "").strip() if chosen_provider else "")
        or "imported-model"
    )
    base_title = str(raw_session.get("title") or "导入会话").strip()[:190] or "导入会话"

    params: Dict[str, Any] = {}
    if raw_session.get("mode") in ("preset", "preset_no_prefill", "plain"):
        params["mode"] = raw_session["mode"]
    if isinstance(raw_session.get("seed"), int):
        params["seed"] = raw_session["seed"]
    if isinstance(raw_session.get("preset_id"), str) and raw_session["preset_id"]:
        params["preset_id"] = raw_session["preset_id"]
    if isinstance(raw_session.get("context"), dict):
        params["context"] = raw_session["context"]
    if isinstance(raw_session.get("sampling"), dict):
        params["sampling"] = raw_session["sampling"]
    if isinstance(raw_session.get("characters"), list):
        params["active_character_ids"] = [
            str(item["id"])
            for item in raw_session["characters"]
            if isinstance(item, dict) and item.get("id") and item.get("active", True)
        ]

    preset_snapshot = payload.get("preset_snapshot")
    preset_frozen_json = (
        json.dumps(preset_snapshot, ensure_ascii=False)
        if isinstance(preset_snapshot, dict) and isinstance(preset_snapshot.get("pipeline"), dict)
        else None
    )

    new_sid = store.new_id("sess")
    stamp = store.now()
    await conn.execute(
        "INSERT INTO sessions(id, provider_id, model_name, title, params_json, preset_frozen_json, created_at, updated_at, document_mode) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)",
        (
            new_sid,
            provider_id,
            model_name,
            base_title,
            json.dumps(params, ensure_ascii=False),
            preset_frozen_json,
            stamp,
            stamp,
        ),
    )

    id_map: Dict[str, str] = {}
    normalized_items: List[Dict[str, Any]] = []
    for index, item in enumerate(raw_messages, start=1):
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "")
        content = str(item.get("content") or "")
        if role not in ("user", "assistant", "system", "tool") or not content:
            continue
        old_id = str(item.get("id") or f"old_{index}")
        new_mid = store.new_id("msg")
        id_map[old_id] = new_mid
        seq = int(item.get("seq")) if isinstance(item.get("seq"), int) and item["seq"] > 0 else index
        created_at = int(item.get("created_at")) if isinstance(item.get("created_at"), int) else stamp
        selected = 1 if item.get("selected", True) else 0
        excluded = 1 if item.get("excluded", False) else 0
        meta = dict(item.get("meta")) if isinstance(item.get("meta"), dict) else {}
        for k in ("run_id", "submit_call_id"):
            meta.pop(k, None)
        normalized_items.append({
            "old_id": old_id,
            "new_id": new_mid,
            "seq": seq,
            "role": role,
            "content": content,
            "meta": meta,
            "created_at": created_at,
            "old_reply_to": item.get("reply_to_id") or item.get("reply_to"),
            "selected": selected,
            "excluded": excluded,
        })

    # If importing plain `messages` without `reply_to_id`, infer assistant -> preceding user link!
    has_any_reply_to = any(item["old_reply_to"] for item in normalized_items)
    last_user_old_id: Optional[str] = None
    for item in normalized_items:
        if item["role"] == "user":
            last_user_old_id = item["old_id"]
        elif item["role"] == "assistant" and not has_any_reply_to and last_user_old_id:
            item["old_reply_to"] = last_user_old_id

    for item in normalized_items:
        guidance = item["meta"].get("guidance")
        if isinstance(guidance, dict) and guidance.get("based_on_message_id") in id_map:
            item["meta"]["guidance"] = {
                **guidance,
                "based_on_message_id": id_map[guidance["based_on_message_id"]],
            }

    await conn.executemany(
        "INSERT INTO messages(id, session_id, seq, role, content, meta_json, created_at, selected, excluded) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                item["new_id"],
                new_sid,
                item["seq"],
                item["role"],
                item["content"],
                json.dumps(item["meta"], ensure_ascii=False),
                item["created_at"],
                item["selected"],
                item["excluded"],
            )
            for item in normalized_items
        ],
    )
    reply_links = [
        (id_map[str(item["old_reply_to"])], item["new_id"])
        for item in normalized_items
        if item["old_reply_to"] and str(item["old_reply_to"]) in id_map
    ]
    if reply_links:
        await conn.executemany("UPDATE messages SET reply_to_id=? WHERE id=?", reply_links)

    row = await store.get_session(conn, new_sid)
    assert row is not None
    return row
