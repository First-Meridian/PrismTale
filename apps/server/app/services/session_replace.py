"""Batch literal find-and-replace across a session's messages, summary, and frozen preset."""
from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Dict, List, Optional, Tuple

import aiosqlite
from prompt_engine import Pipeline

from ..db import store
from . import frozen_presets

MAX_EXCERPTS_PER_ITEM = 3
EXCERPT_CONTEXT_CHARS = 28


def _compile_literal(find_text: str, case_sensitive: bool) -> re.Pattern[str]:
    if not find_text:
        raise ValueError("查找内容不能为空")
    flags = 0 if case_sensitive else re.IGNORECASE
    return re.compile(re.escape(find_text), flags)


def _extract_excerpts(
    text: str,
    pattern: re.Pattern[str],
    *,
    max_excerpts: int = MAX_EXCERPTS_PER_ITEM,
    context_chars: int = EXCERPT_CONTEXT_CHARS,
) -> Tuple[int, List[Dict[str, str]]]:
    if not text:
        return 0, []
    count = 0
    excerpts: List[Dict[str, str]] = []
    for match in pattern.finditer(text):
        count += 1
        if len(excerpts) < max_excerpts:
            start, end = match.span()
            before_start = max(0, start - context_chars)
            after_end = min(len(text), end + context_chars)
            before = text[before_start:start].replace("\r\n", " ").replace("\n", " ")
            after = text[end:after_end].replace("\r\n", " ").replace("\n", " ")
            if before_start > 0:
                before = "…" + before
            if after_end < len(text):
                after = after + "…"
            excerpts.append({
                "before": before,
                "match": match.group(0),
                "after": after,
            })
    return count, excerpts


def _replace_literal(text: str, pattern: re.Pattern[str], replace_text: str) -> Tuple[str, int]:
    if not text:
        return text, 0
    return pattern.subn(lambda _: replace_text, text)


def _scan_snapshot_matches(snapshot: Dict[str, Any], pattern: re.Pattern[str]) -> List[Dict[str, Any]]:
    matches: List[Dict[str, Any]] = []
    raw_pipeline = snapshot.get("pipeline")
    if isinstance(raw_pipeline, dict):
        pipeline = Pipeline.from_dict(raw_pipeline)
        for layer in pipeline.layers:
            for frag in layer.fragments:
                count, excerpts = _extract_excerpts(frag.content or "", pattern)
                if count > 0:
                    matches.append({
                        "target_id": f"fragment:{frag.id}",
                        "label": f"预设层 · {layer.name} / {frag.name}",
                        "occurrences": count,
                        "excerpts": excerpts,
                    })
        prefill_text = (pipeline.prefill or {}).get("text")
        if isinstance(prefill_text, str) and prefill_text:
            count, excerpts = _extract_excerpts(prefill_text, pattern)
            if count > 0:
                matches.append({
                    "target_id": "prefill",
                    "label": "预设预填充文本",
                    "occurrences": count,
                    "excerpts": excerpts,
                })

    materials = snapshot.get("materials")
    if isinstance(materials, dict):
        slot_labels = {
            "user": "用户身份卡快照",
            "world_background": "世界观卡快照",
            "writing_style": "文风卡快照",
        }
        for key, label in slot_labels.items():
            card = materials.get(key)
            if isinstance(card, dict):
                combined = f"{card.get('name') or ''}\n{card.get('content') or ''}"
                count, excerpts = _extract_excerpts(combined, pattern)
                if count > 0:
                    matches.append({
                        "target_id": f"material:{key}",
                        "label": f"会话资料 · {label}",
                        "occurrences": count,
                        "excerpts": excerpts,
                    })
        participants = materials.get("participants")
        if isinstance(participants, list):
            for idx, card in enumerate(participants):
                if isinstance(card, dict):
                    combined = f"{card.get('name') or ''}\n{card.get('content') or ''}"
                    count, excerpts = _extract_excerpts(combined, pattern)
                    if count > 0:
                        matches.append({
                            "target_id": f"material:participant:{idx}",
                            "label": f"会话资料 · 参与角色卡（{card.get('name') or idx + 1}）",
                            "occurrences": count,
                            "excerpts": excerpts,
                        })
    return matches


def _replace_in_snapshot(snapshot: Dict[str, Any], pattern: re.Pattern[str], replace_text: str) -> Tuple[Dict[str, Any], int]:
    updated = json.loads(json.dumps(snapshot, ensure_ascii=False))
    replaced_count = 0

    raw_pipeline = updated.get("pipeline")
    if isinstance(raw_pipeline, dict):
        pipeline = Pipeline.from_dict(raw_pipeline)
        for layer in pipeline.layers:
            for frag in layer.fragments:
                if frag.content:
                    next_text, cnt = _replace_literal(frag.content, pattern, replace_text)
                    if cnt > 0:
                        frag.content = next_text
                        replaced_count += cnt
        prefill_text = (pipeline.prefill or {}).get("text")
        if isinstance(prefill_text, str) and prefill_text:
            next_prefill, cnt = _replace_literal(prefill_text, pattern, replace_text)
            if cnt > 0:
                pipeline.prefill["text"] = next_prefill
                replaced_count += cnt
        spec = pipeline.to_dict()
        updated["pipeline"] = spec
        if isinstance(updated.get("info"), dict):
            updated["info"]["digest"] = hashlib.sha256(
                json.dumps(spec, ensure_ascii=False, sort_keys=True).encode("utf-8")
            ).hexdigest()

    materials = updated.get("materials")
    if isinstance(materials, dict):
        def _patch_card(card: Any) -> int:
            if not isinstance(card, dict):
                return 0
            local = 0
            if isinstance(card.get("name"), str) and card["name"]:
                next_name, c_name = _replace_literal(card["name"], pattern, replace_text)
                if c_name > 0:
                    if not next_name.strip():
                        raise ValueError("替换会导致会话资料卡名称变为空白，请调整替换词或取消勾选冻结预设")
                    card["name"] = next_name
                    local += c_name
            if isinstance(card.get("content"), str) and card["content"]:
                next_content, c_content = _replace_literal(card["content"], pattern, replace_text)
                if c_content > 0:
                    card["content"] = next_content
                    local += c_content
            return local

        for key in ("user", "world_background", "writing_style"):
            replaced_count += _patch_card(materials.get(key))
        if isinstance(materials.get("participants"), list):
            for participant in materials["participants"]:
                replaced_count += _patch_card(participant)

    return updated, replaced_count


async def preview_replace(
    conn: aiosqlite.Connection,
    session_row: Dict[str, Any],
    *,
    find_text: str,
    case_sensitive: bool = True,
    include_preset: bool = False,
) -> Dict[str, Any]:
    pattern = _compile_literal(find_text, case_sensitive)
    session_id = session_row["id"]
    rows = await store.list_messages(conn, session_id, include_superseded=True, document_content=True)

    message_matches: List[Dict[str, Any]] = []
    total_occurrences = 0
    for row in rows:
        content = row.get("content") or ""
        count, excerpts = _extract_excerpts(content, pattern)
        if count > 0:
            message_matches.append({
                "message_id": row["id"],
                "role": row["role"],
                "seq": int(row["seq"]),
                "selected": bool(row.get("selected", 1)),
                "occurrences": count,
                "excerpts": excerpts,
            })
            total_occurrences += count

    params = json.loads(session_row.get("params_json") or "{}")
    ctx_obj = params.get("context") if isinstance(params.get("context"), dict) else {}
    summary_text = str(ctx_obj.get("summary") or "")
    summary_occurrences, summary_excerpts = _extract_excerpts(summary_text, pattern)
    for chunk in (ctx_obj.get("summary_chunks") if isinstance(ctx_obj.get("summary_chunks"), list) else []):
        if not isinstance(chunk, dict):
            continue
        for fld in ("title", "summary"):
            c_cnt, c_ex = _extract_excerpts(str(chunk.get(fld) or ""), pattern)
            if c_cnt:
                summary_occurrences += c_cnt
                if len(summary_excerpts) < MAX_EXCERPTS_PER_ITEM:
                    summary_excerpts.extend(c_ex[: MAX_EXCERPTS_PER_ITEM - len(summary_excerpts)])
    total_occurrences += summary_occurrences

    preset_matches: List[Dict[str, Any]] = []
    if include_preset and params.get("mode") != "plain":
        snapshot = frozen_presets.snapshot_of(session_row)
        if snapshot:
            preset_matches = _scan_snapshot_matches(snapshot, pattern)
            total_occurrences += sum(item["occurrences"] for item in preset_matches)

    return {
        "total_occurrences": total_occurrences,
        "message_matches": message_matches,
        "summary_occurrences": summary_occurrences,
        "summary_excerpts": summary_excerpts,
        "preset_matches": preset_matches,
    }


async def apply_replace(
    conn: aiosqlite.Connection,
    session_row: Dict[str, Any],
    *,
    find_text: str,
    replace_text: str,
    case_sensitive: bool = True,
    message_ids: Optional[List[str]] = None,
    include_summary: bool = True,
    include_preset: bool = False,
) -> Dict[str, int]:
    pattern = _compile_literal(find_text, case_sensitive)
    if case_sensitive and find_text == replace_text:
        return {
            "replaced_messages": 0,
            "message_occurrences": 0,
            "summary_occurrences": 0,
            "preset_occurrences": 0,
            "total_occurrences": 0,
        }

    session_id = session_row["id"]
    rows = await store.list_messages(conn, session_id, include_superseded=True, document_content=True)
    allowed_ids = set(message_ids) if message_ids is not None else None

    planned_messages: List[Tuple[Dict[str, Any], str, int]] = []
    for row in rows:
        if allowed_ids is not None and row["id"] not in allowed_ids:
            continue
        effective = row.get("content") or ""
        next_effective, cnt = _replace_literal(effective, pattern, replace_text)
        if cnt > 0 and next_effective != effective:
            if not next_effective.strip():
                raise ValueError("替换会导致消息 #%d 正文变为空白，请取消勾选该条消息或修改替换词" % int(row["seq"]))
            planned_messages.append((row, next_effective, cnt))

    # Validate preset replacement before mutating any database rows.
    # Note: SQLite trigger keeps preset_frozen_json immutable; overrides write to preset_synced_json,
    # which frozen_presets.snapshot_of() reads transparently across chat, preset viewer, sync, and export.
    params = json.loads(session_row.get("params_json") or "{}")
    preset_occurrences = 0
    next_synced_json: Optional[str] = None
    if include_preset and params.get("mode") != "plain":
        active_snapshot = frozen_presets.snapshot_of(session_row)
        if active_snapshot:
            updated_snap, cnt = _replace_in_snapshot(active_snapshot, pattern, replace_text)
            if cnt > 0:
                next_synced_json = json.dumps(updated_snap, ensure_ascii=False)
                preset_occurrences = cnt

    replaced_messages = 0
    message_occurrences = 0
    for row, next_effective, cnt in planned_messages:
        mid = row["id"]
        raw_row = await (
            await conn.execute("SELECT content, document_offset FROM messages WHERE id=?", (mid,))
        ).fetchone()
        if raw_row is None:
            continue
        if raw_row["document_offset"] is not None:
            await conn.execute(
                "UPDATE messages SET content=?, document_offset=NULL, document_length=NULL WHERE id=?",
                (next_effective, mid),
            )
        else:
            raw_content = raw_row["content"] or ""
            next_raw, raw_cnt = _replace_literal(raw_content, pattern, replace_text)
            if raw_cnt > 0:
                safe_raw = next_raw if next_raw.strip() else next_effective
                await conn.execute("UPDATE messages SET content=? WHERE id=?", (safe_raw, mid))

        rev_cursor = await conn.execute(
            "SELECT revision, content FROM document_message_revisions WHERE message_id=?",
            (mid,),
        )
        for rev in await rev_cursor.fetchall():
            next_rev, rev_cnt = _replace_literal(rev["content"] or "", pattern, replace_text)
            if rev_cnt > 0:
                safe_rev = next_rev if next_rev.strip() else next_effective
                await conn.execute(
                    "UPDATE document_message_revisions SET content=? WHERE message_id=? AND revision=?",
                    (safe_rev, mid, rev["revision"]),
                )

        replaced_messages += 1
        message_occurrences += cnt

    summary_occurrences = 0
    if include_summary and isinstance(params.get("context"), dict):
        summary_changed = False
        summary_text = str(params["context"].get("summary") or "")
        if summary_text:
            next_summary, s_cnt = _replace_literal(summary_text, pattern, replace_text)
            if s_cnt > 0 and next_summary != summary_text:
                params["context"]["summary"] = next_summary
                summary_occurrences += s_cnt
                summary_changed = True
        chunks_list = params["context"].get("summary_chunks")
        if isinstance(chunks_list, list):
            for chunk in chunks_list:
                if not isinstance(chunk, dict):
                    continue
                for fld in ("title", "summary"):
                    raw_val = str(chunk.get(fld) or "")
                    if not raw_val:
                        continue
                    next_val, c_cnt = _replace_literal(raw_val, pattern, replace_text)
                    if c_cnt > 0 and next_val != raw_val:
                        chunk[fld] = next_val
                        summary_occurrences += c_cnt
                        summary_changed = True
        if summary_changed:
            await conn.execute(
                "UPDATE sessions SET params_json=? WHERE id=?",
                (json.dumps(params, ensure_ascii=False), session_id),
            )

    if next_synced_json is not None:
        await conn.execute(
            "UPDATE sessions SET preset_synced_json=? WHERE id=?",
            (next_synced_json, session_id),
        )

    total_occurrences = message_occurrences + summary_occurrences + preset_occurrences
    if total_occurrences > 0:
        await store.touch_session(conn, session_id)

    return {
        "replaced_messages": replaced_messages,
        "message_occurrences": message_occurrences,
        "summary_occurrences": summary_occurrences,
        "preset_occurrences": preset_occurrences,
        "total_occurrences": total_occurrences,
    }
