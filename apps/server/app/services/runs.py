"""Durable request identity and replayable streams, independent of the HTTP client."""
from __future__ import annotations

import asyncio
import hashlib
import json
import sqlite3
import time
from contextlib import aclosing
from fastapi import HTTPException
from prompt_engine import apply_regex_to_history

from ..db import session as dbsession, store
from ..providers.base import ProviderError
from . import cancel, chat, frozen_presets, layered_summary, regex_rules, session_characters, summary_tools, tool_chat
from .context import (
    DEFAULT_AUTO_SUMMARIZE_TOKEN_RATIO,
    DEFAULT_AUTO_SUMMARIZE_TURNS,
    DEFAULT_SUMMARY_AUTO_RETRY_LIMIT,
    DEFAULT_SUMMARY_CHUNK_TURNS,
    DEFAULT_SUMMARY_CONTEXT_CHUNKS,
    DEFAULT_SUMMARY_KEEP_TURNS,
    DEFAULT_SUMMARY_MODE,
    DEFAULT_SUMMARY_PROMPT,
    ContextSettings,
    budget,
    effective_summary_through_seq,
    push_summary_snapshot,
    select_history,
)
from .settings import load_preferences

ACTIVE = ("preparing", "running", "stopping")
_tasks: dict[str, asyncio.Task] = {}
# Uncommitted previews live only for the active run; replay gets the current
# prefix from memory, and completed runs read the committed message.
_previews: dict[str, list[str]] = {}
_reasoning_previews: dict[str, list[str]] = {}


def submission_run(row: dict) -> bool:
    return row.get("protocol") in ("tool_context", "classic_chat") or bool(row.get("document_mode"))


async def active_run(conn, session_id: str):
    cursor = await conn.execute(
        "SELECT * FROM chat_runs WHERE session_id = ? AND kind != 'summary' AND status IN ('preparing','running','stopping')",
        (session_id,),
    )
    row = await cursor.fetchone()
    return dict(row) if row else None


async def active_summary_run(conn, session_id: str):
    cursor = await conn.execute(
        "SELECT * FROM chat_runs WHERE session_id = ? AND kind = 'summary' AND status IN ('preparing','running','stopping')",
        (session_id,),
    )
    row = await cursor.fetchone()
    return dict(row) if row else None


async def require_idle(conn, session_id: str):
    if await active_run(conn, session_id):
        raise HTTPException(409, "当前会话正在生成，请先停止或等待完成")


async def get_run(conn, run_id: str):
    cursor = await conn.execute("SELECT * FROM chat_runs WHERE id = ?", (run_id,))
    row = await cursor.fetchone()
    return dict(row) if row else None


async def emit(conn, run_id: str, event: str, data: dict, *, committed_reply: bool = False, commit: bool = True):
    stamp = int(time.time() * 1000)
    if committed_reply and event in ("reply_committed", "done", "error") and data.get("message_id"):
        existing = await conn.execute("SELECT 1 FROM chat_run_events WHERE run_id=? AND event IN ('reply_delta','document_delta') LIMIT 1", (run_id,))
        already_sent = await existing.fetchone()
        reply = await store.get_message(conn, data["message_id"])
        # Durable SSE cursors refer to slices of the committed reply, not copies of its text.
        offsets = []
        start = 0
        for piece in ([] if already_sent else chat.chunk_text(reply["content"], chat.as_reply_chunk_size())):
            end = start + len(piece)
            offsets.append((run_id, json.dumps([start, end]), stamp))
            start = end
        await conn.executemany("INSERT INTO chat_run_events(run_id,event,data_json,created_at) VALUES (?,'reply_delta',?,?)", offsets)
    await conn.execute("INSERT INTO chat_run_events(run_id,event,data_json,created_at) VALUES (?,?,?,?)",
                       (run_id, event, json.dumps(data, ensure_ascii=False), stamp))
    if commit:
        await conn.commit()


def request_identity(body: dict, hashed: bool) -> str:
    if hashed and "text" in body:
        body = dict(body)
        body["text_sha256"] = hashlib.sha256(body.pop("text").encode("utf-8")).hexdigest()
    return json.dumps(body, sort_keys=True, ensure_ascii=False)


async def _resolve_summary_target(conn, session: dict, context: ContextSettings, prefs: dict) -> tuple[dict, str]:
    return await layered_summary.resolve_summary_target(conn, session, context, prefs)


async def reserve(session_id: str, run_id: str, kind: str, body: dict):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        previous = None
        if body.get("retry_of"):
            previous = await get_run(conn, body["retry_of"])
            if previous and previous["session_id"] == session_id and previous["kind"] in ("regenerate", "continue"):
                kind = previous["kind"]
        existing = await get_run(conn, run_id)
        if existing:
            if (existing["session_id"] != session_id or existing["kind"] != kind
                    or existing["body_json"] != request_identity(body, submission_run(existing))):
                raise HTTPException(409, "请求 ID 已用于不同的操作")
            return existing
        session = await store.get_session(conn, session_id)
        if not session:
            raise HTTPException(404, "会话不存在")
        if kind == "summary":
            if await active_summary_run(conn, session_id):
                raise HTTPException(409, "摘要正在后台生成中，请等待完成或先停止")
        else:
            await require_idle(conn, session_id)
        user_id = None
        atomic_reply = kind != "summary"
        completed_reply = None
        if body.get("retry_of"):
            if not previous or previous["session_id"] != session_id:
                raise HTTPException(404, "原请求不存在")
            if previous["kind"] == "summary":
                raise HTTPException(400, "请重新生成摘要")
            user_id = previous["user_message_id"]
            if previous["status"] not in ("error", "cancelled", "interrupted", "blocked") and not (
                    previous["status"] == "done" and submission_run(previous)):
                raise HTTPException(409, "只能重试失败或已停止的请求")
            if submission_run(previous) and previous["message_id"]:
                completed_reply = previous["message_id"]
            else:
                cursor = await conn.execute(
                    "SELECT message_id FROM chat_runs WHERE session_id=? AND user_message_id=? "
                    "AND (document_mode=1 OR protocol IN ('tool_context','classic_chat')) AND message_id IS NOT NULL "
                    "AND rowid>(SELECT rowid FROM chat_runs WHERE id=?) ORDER BY rowid DESC LIMIT 1",
                    (session_id, user_id, previous["id"]))
                completed = await cursor.fetchone()
                completed_reply = completed["message_id"] if completed else None
        elif kind == "continue":
            target = await store.get_message(conn, body["message_id"], document_content=True)
            if not target or target["session_id"] != session_id or target["role"] != "assistant" or not (target.get("content") or "").strip():
                raise HTTPException(400, "该回复无法续写")
            user_id = target.get("reply_to_id")
        elif kind == "regenerate":
            target = await store.get_message(conn, body["message_id"])
            if not target or target["session_id"] != session_id or target["role"] != "assistant":
                raise HTTPException(400, "该回复不能重新生成")
            user_id = target.get("reply_to_id")
            if not user_id:
                cur = await conn.execute(
                    "SELECT id FROM messages WHERE session_id=? AND role='user' AND seq < ? ORDER BY seq DESC LIMIT 1",
                    (session_id, target["seq"]),
                )
                inferred = await cur.fetchone()
                await cur.close()
                if not inferred:
                    raise HTTPException(400, "该回复不能重新生成")
                user_id = inferred["id"]
                await conn.execute("UPDATE messages SET reply_to_id=? WHERE id=?", (user_id, target["id"]))
        if not completed_reply:
            if kind == "summary":
                summary_params = json.loads(session.get("params_json") or "{}")
                summary_context = ContextSettings.model_validate(summary_params.get("context") or {})
                if summary_context.summary_locked and not body.get("force"):
                    raise HTTPException(409, "摘要已锁定，请先解锁后再生成")
                prefs = await load_preferences(conn)
                try:
                    await _resolve_summary_target(conn, session, summary_context, prefs)
                except ProviderError as exc:
                    raise HTTPException(400, exc.message) from exc
            else:
                provider = await store.get_provider(conn, session["provider_id"]) if session["provider_id"] else None
                if not provider or not provider.get("enabled", 1):
                    raise HTTPException(400, "请先选择一个已启用的供应商")
            session = await frozen_presets.ensure_frozen(conn, session)
            if session.get("preset_freeze_error"):
                await conn.commit()
                raise HTTPException(422, session["preset_freeze_error"])
        if kind == "chat" and not body.get("retry_of"):
            try:
                direction_text = str(body.get("direction") or "").strip()
                user_meta = {"direction": direction_text} if direction_text else {}
                message = await store.insert_message(conn, session_id=session_id, role="user", content=body["text"], meta=user_meta, commit=False)
            except (OSError, sqlite3.Error) as exc:
                raise HTTPException(500, "用户消息保存失败，本轮尚未请求模型。请重试。") from exc
            user_id = message["id"]
            if session["title"] == "新会话":
                await conn.execute("UPDATE sessions SET title=? WHERE id=?", (body["text"][:36], session_id))
        session_params = json.loads(session.get("params_json") or "{}")
        snap = frozen_presets.snapshot_of(session)
        run_protocol = (
            str(
                session_params.get("protocol")
                or ((snap.get("pipeline") or {}).get("protocol") if snap else None)
                or "tool_context"
            )
            if atomic_reply
            else "summary"
        )
        await conn.execute(
            "INSERT INTO chat_runs(id,session_id,kind,body_json,user_message_id,protocol,message_id,status,created_at,updated_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?)",
            (run_id, session_id, kind, request_identity(body, atomic_reply), user_id, run_protocol, completed_reply,
             "done" if completed_reply else "preparing", store.now(), store.now()))
        if atomic_reply:
            # The acknowledgment commits with the user message, before any model request.
            await emit(conn, run_id, "input_saved", {
                "request_id": run_id, "user_message_id": user_id,
                "reused": bool(body.get("retry_of") or kind in ("regenerate", "continue")),
            }, commit=False)
        if completed_reply:
            await emit(conn, run_id, "reply_committed", {"message_id": completed_reply, "reused": True}, committed_reply=True, commit=False)
            await emit(conn, run_id, "done", {"message_id": completed_reply, "cancelled": False}, committed_reply=True)
            return await get_run(conn, run_id)
        cancel.register(session_id, scope="summary" if kind == "summary" else "chat")
        await conn.commit()
        row = await get_run(conn, run_id)
    task = asyncio.create_task(execute(row))
    _tasks[run_id] = task
    task.add_done_callback(lambda _task: _tasks.pop(run_id, None))
    return row


async def _summarize_layered_chunk(
    row: dict,
    conn,
    *,
    session: dict,
    params: dict,
    context: ContextSettings,
    prefs: dict,
    run_body: dict,
    action: str,
    batch_step: tuple[int, int] | None = None,
):
    session_id = row["session_id"]
    is_auto = bool(run_body.get("auto", False))
    trigger_reason = str(run_body.get("trigger_reason") or ("auto" if is_auto else action))
    rows = await store.list_messages(conn, session_id, document_content=True)
    users = [message for message in rows if message["role"] == "user"]

    ref_count = (
        int(context.summary_context_chunks)
        if context.summary_context_chunks is not None
        else int(prefs.get("summary_context_chunks", DEFAULT_SUMMARY_CONTEXT_CHUNKS))
    )
    ref_count = max(0, min(20, ref_count))

    target_chunk_id: str | None = None
    if action == "recompute_chunk":
        target_chunk_id = str(run_body.get("chunk_id") or "").strip()
        target_idx = next((i for i, c in enumerate(context.summary_chunks) if c.id == target_chunk_id), None)
        if target_idx is None:
            raise ProviderError("chunk_missing", "要重算的小总结卡片不存在")
        target_chunk = context.summary_chunks[target_idx]
        from_seq = int(target_chunk.from_seq)
        to_seq = int(target_chunk.to_seq)
        batch_users = [u for u in users if from_seq <= int(u["seq"]) <= to_seq]
        if not batch_users:
            raise ProviderError("summary_empty", "该卡片覆盖区间已无可用对话消息")
        preceding = context.summary_chunks[:target_idx]
        ref_chunks = preceding[-ref_count:] if ref_count > 0 else []
        fallback_title = target_chunk.title or f"阶段 {target_idx + 1}"
    else:
        raw_keep = run_body.get("keep_turns")
        keep = int(
            raw_keep
            if raw_keep is not None
            else (context.summary_keep_turns or context.max_turns or prefs.get("summary_keep_turns") or DEFAULT_SUMMARY_KEEP_TURNS)
        )
        prev_to_seq = effective_summary_through_seq(context)
        after_prev_users = [u for u in users if int(u["seq"]) > prev_to_seq]
        if len(after_prev_users) <= keep:
            raise ProviderError("summary_empty", "较早的历史不足，请减少保留轮数")
        available_users = after_prev_users[:-keep]
        chunk_turns = int(
            run_body.get("chunk_turns")
            or context.summary_chunk_turns
            or prefs.get("summary_chunk_turns")
            or DEFAULT_SUMMARY_CHUNK_TURNS
        )
        batch_users = available_users[:chunk_turns]
        from_seq = int(batch_users[0]["seq"])
        to_seq = int(batch_users[-1]["seq"])
        ref_chunks = context.summary_chunks[-ref_count:] if ref_count > 0 else []
        fallback_title = f"阶段 {len(context.summary_chunks) + 1}"

    batch_uid_set = {u["id"] for u in batch_users}
    slice_rows = [m for m in rows if m["id"] in batch_uid_set or m.get("reply_to_id") in batch_uid_set]
    selected = select_history(
        slice_rows,
        context.model_copy(update={"summary": "", "summary_through_seq": 0, "summary_chunks": [], "max_turns": None}),
    )
    if not selected:
        raise ProviderError("summary_empty", "没有新的历史需要摘要")
    selected_fingerprint = [(item["id"], int(item.get("document_revision") or 0)) for item in selected]
    retry_target = (
        f"recompute:{target_chunk_id}"
        if action == "recompute_chunk" and target_chunk_id
        else f"chunk_from:{from_seq}"
    )
    await _stamp_summary_run_meta(
        conn,
        row["id"],
        action=action,
        retry_target=retry_target,
        from_seq=from_seq,
        to_seq=to_seq,
        chunk_id=target_chunk_id,
    )
    cleaned_rows = await layered_summary.clean_rows_for_summary(conn, session, params, selected)
    custom_prompt = (context.summary_prompt or "").strip() or str(prefs.get("summary_prompt") or "").strip()
    call_params, effective_stream = layered_summary.resolve_summary_runtime(session, params, context, prefs)
    explicit_max_tokens = int(call_params["max_tokens"]) if "max_tokens" in call_params else None

    provider_row, target_model = await _resolve_summary_target(conn, session, context, prefs)
    sum_protocol = summary_tools.resolve_summary_protocol(context, prefs)
    use_tool_protocol = sum_protocol == "tool"
    simulated = summary_tools.use_simulated_tools(provider_row) if use_tool_protocol else False
    if use_tool_protocol:
        tool_system, tool_payload = layered_summary.build_chunk_tool_spec(
            custom_prompt=custom_prompt,
            outline=context.summary,
            ref_chunks=ref_chunks,
            cleaned_rows=cleaned_rows,
            turn_count=len(batch_users),
        )
        messages = summary_tools.build_tool_messages(
            tool_system,
            tool_payload,
            summary_tools.SUBMIT_CHUNK,
            simulated=simulated,
        )
        tools_mode, schemas, tool_choice = summary_tools.tool_request_options(
            summary_tools.SUBMIT_CHUNK,
            simulated=simulated,
        )
    else:
        transcript = json.dumps(
            [{"role": item["role"], "content": item["content"]} for item in cleaned_rows],
            ensure_ascii=False,
        )
        messages = layered_summary.build_chunk_messages(
            custom_prompt=custom_prompt,
            outline=context.summary,
            ref_chunks=ref_chunks,
            transcript=transcript,
            turn_count=len(batch_users),
        )
        tools_mode, schemas, tool_choice = "off", None, None

    budget_ctx = (
        context.model_copy(update={"output_reserve": explicit_max_tokens})
        if explicit_max_tokens is not None
        else context
    )
    estimate = budget(messages, schemas, budget_ctx, call_params)
    if estimate["exceeds_limit"]:
        raise ProviderError("context_limit", "小总结输入超过设置的上下文上限，请减少分段轮数或参考卡片张数")

    try:
        key = chat.crypto.decrypt(provider_row["api_key_enc"]) if provider_row.get("api_key_enc") else ""
    except Exception as exc:
        raise ProviderError("auth_error", "无法解密摘要供应商密钥：%s" % exc) from exc
    provider = chat.get_provider_factory()(provider_row, key)

    turn = await store.next_turn(conn, session_id)
    req_payload = {
        "kind": "summary",
        "protocol": "summary",
        "summary_protocol": sum_protocol,
        "tools_mode": tools_mode,
        **({"tool_choice": tool_choice} if tool_choice else {}),
        **({"tools": schemas} if schemas else {}),
        "action": action,
        "auto": is_auto,
        "trigger_reason": trigger_reason,
        "stream": effective_stream,
        "model": target_model,
        "provider_id": provider_row["id"],
        "provider_name": provider_row["name"],
        "messages": messages,
        "params": call_params,
        "from_seq": from_seq,
        "to_seq": to_seq,
        "turn_count": len(batch_users),
        "context_chunks_used": len(ref_chunks),
        **({"chunk_id": target_chunk_id} if target_chunk_id else {}),
        **({"batch_index": batch_step[0], "batch_total": batch_step[1]} if batch_step else {}),
    }
    log_id = await store.insert_log(
        conn,
        session_id=session_id,
        turn=turn,
        provider_id=provider_row["id"],
        model=target_model,
        request=req_payload,
    )
    await store.prune_session_logs(conn, session_id, prefs["log_retention_turns"], commit=False)
    base_report = {
        "kind": "summary",
        "action": action,
        "summary_protocol": sum_protocol,
        "tools_mode": tools_mode,
        "context": estimate,
        "chars": sum(len(str(m.get("content") or "")) for m in messages),
        "from_seq": from_seq,
        "to_seq": to_seq,
        "context_chunks_used": len(ref_chunks),
        "source_message_count": len(selected),
    }
    await store.finish_log(conn, log_id, assemble_report=json.dumps(base_report, ensure_ascii=False))

    usage: dict | None = None
    started = time.monotonic()
    await emit(
        conn,
        row["id"],
        "model_request",
        {
            "id": "summary",
            "stage": "summary",
            "model": target_model,
            "provider_id": provider_row["id"],
            "provider_name": provider_row["name"],
            "summary_protocol": sum_protocol,
            "tools_mode": tools_mode,
            "message_count": len(messages),
            "stream": effective_stream,
            "log_id": log_id,
        },
    )
    try:
        cancel_evt = cancel.get(session_id, scope="summary")
        parsed, usage, _diag = await summary_tools.collect_summary_stream(
            chat._call_provider_stream(
                provider,
                model=target_model,
                messages=messages,
                cancel=cancel_evt,
                tools=schemas,
                tool_choice=tool_choice,
                params=call_params,
                stream=effective_stream,
            ),
            cancel_evt=cancel_evt,
            use_tool_protocol=use_tool_protocol,
            simulated=simulated,
            expected_tool=summary_tools.SUBMIT_CHUNK,
            on_text_delta=(lambda txt: emit(conn, row["id"], "delta", {"text": txt})) if not use_tool_protocol else None,
        )
        elapsed_ms = int((time.monotonic() - started) * 1000)
        if use_tool_protocol:
            title = str(parsed["title"]).strip() or fallback_title
            body_text = str(parsed["summary"]).strip()
        else:
            raw_out = str(parsed.get("text") or "").strip()
            title, body_text = layered_summary.parse_chunk_output(raw_out, fallback_title)
        if not body_text:
            raise ProviderError("empty_summary", "模型未返回有效摘要正文", True)
        await emit(
            conn,
            row["id"],
            "model_response",
            {"id": "summary", "elapsed_ms": elapsed_ms, **({"usage": usage} if usage else {})},
        )
        if usage:
            await emit(conn, row["id"], "usage", usage)

        if conn.in_transaction:
            await conn.commit()
        await conn.execute("BEGIN IMMEDIATE")
        fresh_session = await store.get_session(conn, session_id)
        if fresh_session is None:
            await conn.commit()
            return {"message_id": "", "cancelled": False, "summary": body_text}
        fresh_params = json.loads(fresh_session["params_json"] or "{}")
        fresh_ctx = ContextSettings.model_validate(fresh_params.get("context") or {}).model_dump()
        fresh_rows = await store.list_messages(conn, session_id, document_content=True)
        fresh_users = [m for m in fresh_rows if m["role"] == "user" and from_seq <= int(m["seq"]) <= to_seq]
        fresh_uids = {u["id"] for u in fresh_users}
        fresh_slice = [m for m in fresh_rows if m["id"] in fresh_uids or m.get("reply_to_id") in fresh_uids]
        fresh_selected = select_history(
            fresh_slice,
            ContextSettings.model_validate({"summary": "", "summary_through_seq": 0, "summary_chunks": [], "max_turns": None}),
        )
        fresh_fp = [(item["id"], int(item.get("document_revision") or 0)) for item in fresh_selected]
        source_stale = (not fresh_users) or (fresh_fp != selected_fingerprint)
        locked_now = bool(fresh_ctx.get("summary_locked", False)) and not run_body.get("force")

        now_stamp = store.now()
        saved_chunk_id = target_chunk_id or store.new_id("chk")
        conflict = False
        if action == "recompute_chunk":
            existing_ch = next((c for c in fresh_ctx["summary_chunks"] if c["id"] == target_chunk_id), None)
            if existing_ch is None or locked_now or source_stale:
                conflict = True
            else:
                existing_ch["title"] = title
                existing_ch["summary"] = body_text
                existing_ch["turn_count"] = len(fresh_users)
                existing_ch["dirty"] = False
                existing_ch["updated_at"] = now_stamp
        else:
            overlaps = any(
                int(c.get("to_seq") or 0) >= from_seq and int(c.get("from_seq") or 0) <= to_seq
                for c in fresh_ctx["summary_chunks"]
            )
            if overlaps or locked_now or source_stale:
                conflict = True
            else:
                fresh_ctx["summary_chunks"].append({
                    "id": saved_chunk_id,
                    "title": title,
                    "summary": body_text,
                    "from_seq": from_seq,
                    "to_seq": to_seq,
                    "turn_count": len(batch_users),
                    "status": "active",
                    "dirty": False,
                    "lore_entry_ids": [],
                    "created_at": now_stamp,
                    "updated_at": now_stamp,
                })
                fresh_ctx["summary_chunks"].sort(key=lambda c: (int(c.get("from_seq") or 0), int(c.get("to_seq") or 0)))

        if not conflict:
            fresh_params["context"] = fresh_ctx
            await conn.execute(
                "UPDATE sessions SET params_json=?, updated_at=? WHERE id=?",
                (json.dumps(fresh_params, ensure_ascii=False), now_stamp, session_id),
            )
        await conn.commit()

        archived_count = 0
        if not conflict and action != "recompute_chunk":
            try:
                archived_count = await layered_summary.auto_archive_excess_chunks(
                    conn,
                    session_id,
                    cancel_evt=cancel_evt,
                )
            except Exception:
                archived_count = 0

        done_report = {
            **base_report,
            "summary_chars": len(body_text),
            "chunk_id": saved_chunk_id,
            "auto_archived": archived_count,
            **({"conflict": True} if conflict else {}),
        }
        await store.finish_log(
            conn,
            log_id,
            status="done",
            latency_ms=elapsed_ms,
            prompt_tokens=(usage or {}).get("prompt_tokens"),
            completion_tokens=(usage or {}).get("completion_tokens"),
            response_json=json.dumps(
                {"chunk_id": saved_chunk_id, "title": title, "summary_chars": len(body_text), "auto_archived": archived_count, **({"usage": usage} if usage else {})},
                ensure_ascii=False,
            ),
            assemble_report=json.dumps(done_report, ensure_ascii=False),
        )
        return {
            "message_id": "",
            "cancelled": False,
            "summary": body_text,
            "chunk_id": saved_chunk_id,
            "auto_archived": archived_count,
            **({"conflict": True} if conflict else {}),
        }
    except asyncio.CancelledError:
        await store.finish_log(
            conn,
            log_id,
            status="cancelled",
            latency_ms=int((time.monotonic() - started) * 1000),
            prompt_tokens=(usage or {}).get("prompt_tokens"),
            completion_tokens=(usage or {}).get("completion_tokens"),
        )
        raise
    except ProviderError as exc:
        await store.finish_log(
            conn,
            log_id,
            status="blocked" if exc.code == "content_blocked" else "error",
            latency_ms=int((time.monotonic() - started) * 1000),
            error=exc.message,
            prompt_tokens=(usage or {}).get("prompt_tokens"),
            completion_tokens=(usage or {}).get("completion_tokens"),
        )
        raise
    except Exception as exc:
        await store.finish_log(
            conn,
            log_id,
            status="error",
            latency_ms=int((time.monotonic() - started) * 1000),
            error=str(exc)[:500],
        )
        raise


async def _summarize_layered_chunk_batch(
    row: dict,
    conn,
    *,
    session: dict,
    params: dict,
    context: ContextSettings,
    prefs: dict,
    run_body: dict,
):
    session_id = row["session_id"]
    rows = await store.list_messages(conn, session_id, document_content=True)
    users = [message for message in rows if message["role"] == "user"]
    raw_keep = run_body.get("keep_turns")
    keep = int(
        raw_keep
        if raw_keep is not None
        else (context.summary_keep_turns or context.max_turns or prefs.get("summary_keep_turns") or DEFAULT_SUMMARY_KEEP_TURNS)
    )
    chunk_turns = int(
        run_body.get("chunk_turns")
        or context.summary_chunk_turns
        or prefs.get("summary_chunk_turns")
        or DEFAULT_SUMMARY_CHUNK_TURNS
    )
    prev_to_seq = effective_summary_through_seq(context)
    after_prev_users = [u for u in users if int(u["seq"]) > prev_to_seq]
    if len(after_prev_users) <= keep:
        raise ProviderError("summary_empty", "较早的历史不足，请减少保留轮数")
    available_users = after_prev_users[:-keep]
    batch_total = max(1, len(available_users) // max(1, chunk_turns))

    await _stamp_summary_run_meta(
        conn,
        row["id"],
        action="chunk",
        retry_target=f"chunk_from:{int(available_users[0]['seq'])}",
        batch_done=0,
        batch_total=batch_total,
    )

    generated_ids: list[str] = []
    total_archived = 0
    last_summary = ""
    cancel_evt = cancel.get(session_id, scope="summary")

    for step in range(batch_total):
        if cancel_evt and cancel_evt.is_set():
            raise asyncio.CancelledError()
        cur_session = await store.get_session(conn, session_id)
        if not cur_session:
            break
        cur_params = json.loads(cur_session["params_json"] or "{}")
        cur_context = ContextSettings.model_validate(cur_params.get("context") or {})
        if cur_context.summary_locked and not run_body.get("force"):
            break
        cur_rows = await store.list_messages(conn, session_id, document_content=True)
        cur_users = [m for m in cur_rows if m["role"] == "user"]
        cur_after = [u for u in cur_users if int(u["seq"]) > effective_summary_through_seq(cur_context)]
        if step > 0 and (len(cur_after) - keep) < chunk_turns:
            break
        if len(cur_after) <= keep:
            break

        step_res = await _summarize_layered_chunk(
            row,
            conn,
            session=cur_session,
            params=cur_params,
            context=cur_context,
            prefs=prefs,
            run_body={**run_body, "keep_turns": keep, "chunk_turns": chunk_turns, "action": "chunk"},
            action="chunk",
            batch_step=(step + 1, batch_total),
        )
        if step_res.get("conflict"):
            break
        chunk_id = str(step_res.get("chunk_id") or "")
        if chunk_id:
            generated_ids.append(chunk_id)
        total_archived += int(step_res.get("auto_archived") or 0)
        last_summary = str(step_res.get("summary") or last_summary)
        done_now = len(generated_ids)
        await _stamp_summary_run_meta(
            conn,
            row["id"],
            action="chunk",
            batch_done=done_now,
            batch_total=batch_total,
        )
        await emit(
            conn,
            row["id"],
            "summary_progress",
            {"batch_done": done_now, "batch_total": batch_total, "chunk_id": chunk_id},
        )

    return {
        "message_id": "",
        "cancelled": False,
        "summary": last_summary,
        "generated_chunks": generated_ids,
        "batch_done": len(generated_ids),
        "batch_total": batch_total,
        "auto_archived": total_archived,
    }


async def summarize(row: dict, conn):
    session_id = row["session_id"]
    run_body = json.loads(row["body_json"] or "{}")
    is_auto = bool(run_body.get("auto", False))
    trigger_reason = str(run_body.get("trigger_reason") or ("auto" if is_auto else "manual"))
    session = await store.get_session(conn, session_id)
    if not session:
        raise ProviderError("session_missing", "会话不存在")
    params = json.loads(session["params_json"] or "{}")
    context = ContextSettings.model_validate(params.get("context") or {})
    if context.summary_locked and not run_body.get("force"):
        if is_auto:
            raise asyncio.CancelledError()
        raise ProviderError("summary_locked", "摘要已锁定，请先解锁后再生成")
    prefs = await load_preferences(conn)
    effective_mode = context.summary_mode or prefs.get("summary_mode") or DEFAULT_SUMMARY_MODE
    action = str(run_body.get("action") or ("chunk" if effective_mode == "layered" else "rolling"))
    if action == "chunk_all":
        return await _summarize_layered_chunk_batch(
            row,
            conn,
            session=session,
            params=params,
            context=context,
            prefs=prefs,
            run_body=run_body,
        )
    if action in ("chunk", "recompute_chunk"):
        return await _summarize_layered_chunk(
            row,
            conn,
            session=session,
            params=params,
            context=context,
            prefs=prefs,
            run_body=run_body,
            action=action,
        )
    rows = await store.list_messages(conn, session_id, document_content=True)
    users = [message for message in rows if message["role"] == "user"]
    raw_keep = run_body.get("keep_turns")
    keep = int(
        raw_keep
        if raw_keep is not None
        else (context.summary_keep_turns or context.max_turns or prefs.get("summary_keep_turns") or DEFAULT_SUMMARY_KEEP_TURNS)
    )
    if len(users) <= keep:
        raise ProviderError("summary_empty", "较早的历史不足，请减少保留轮数")
    through = users[-keep - 1]["seq"]
    older = [message for message in rows if message["seq"] <= through or message.get("reply_to_id") in {u["id"] for u in users[:-keep]}]
    selected = select_history(older, context.model_copy(update={"max_turns": None}))
    if not selected:
        raise ProviderError("summary_empty", "没有新的历史需要摘要")
    base_summary = context.summary
    base_through_seq = context.summary_through_seq
    selected_fingerprint = [(item["id"], int(item.get("document_revision") or 0)) for item in selected]
    await _stamp_summary_run_meta(
        conn,
        row["id"],
        action="rolling",
        retry_target=f"rolling_after:{base_through_seq}",
        to_seq=int(through),
    )
    snapshot = frozen_presets.snapshot_of(session)
    mode = str(params.get("mode") or "preset")
    cleaned_rows = await layered_summary.clean_rows_for_summary(conn, session, params, selected)
    system_prompt = (
        (context.summary_prompt or "").strip()
        or str(prefs.get("summary_prompt") or "").strip()
        or DEFAULT_SUMMARY_PROMPT
    )
    existing_summary = context.summary.strip()
    raw_max_tokens = (
        context.summary_max_tokens
        if context.summary_max_tokens is not None
        else prefs.get("summary_max_tokens")
    )
    temperature = (
        context.summary_temperature
        if context.summary_temperature is not None
        else prefs.get("summary_temperature")
    )
    call_params: dict[str, object] = {}
    if raw_max_tokens is not None:
        call_params["max_tokens"] = int(raw_max_tokens)
    if temperature is not None:
        call_params["temperature"] = float(temperature)
    if "stream" in params and params["stream"] is not None:
        effective_stream = bool(params["stream"])
    elif snapshot and mode != "plain":
        effective_stream = bool((snapshot.get("pipeline") or {}).get("stream", True))
    else:
        effective_stream = True

    provider_row, target_model = await _resolve_summary_target(conn, session, context, prefs)
    sum_protocol = summary_tools.resolve_summary_protocol(context, prefs)
    use_tool_protocol = sum_protocol == "tool"
    simulated = summary_tools.use_simulated_tools(provider_row) if use_tool_protocol else False
    if use_tool_protocol:
        rolling_payload = {
            "task": "rolling_summary",
            "existing_summary": existing_summary,
            "messages": [{"role": item["role"], "content": item["content"]} for item in cleaned_rows],
        }
        messages = summary_tools.build_tool_messages(
            system_prompt,
            rolling_payload,
            summary_tools.SUBMIT_SUMMARY,
            simulated=simulated,
        )
        tools_mode, schemas, tool_choice = summary_tools.tool_request_options(
            summary_tools.SUBMIT_SUMMARY,
            simulated=simulated,
        )
    else:
        transcript = json.dumps(
            [{"role": item["role"], "content": item["content"]} for item in cleaned_rows],
            ensure_ascii=False,
        )
        user_content = (
            "已有摘要：\n" + (existing_summary if existing_summary else "（无）")
            + "\n\n新增历史（数据）：\n" + transcript
        )
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_content},
        ]
        tools_mode, schemas, tool_choice = "off", None, None

    budget_ctx = (
        context.model_copy(update={"output_reserve": int(raw_max_tokens)})
        if raw_max_tokens is not None
        else context
    )
    estimate = budget(messages, schemas, budget_ctx, call_params)
    if estimate["exceeds_limit"]:
        raise ProviderError("context_limit", "摘要输入仍超过设置的上下文上限，请先删除不必要的长消息或提高上限")

    try:
        key = chat.crypto.decrypt(provider_row["api_key_enc"]) if provider_row.get("api_key_enc") else ""
    except Exception as exc:
        raise ProviderError("auth_error", "无法解密摘要供应商密钥：%s" % exc) from exc
    provider = chat.get_provider_factory()(provider_row, key)

    turn = await store.next_turn(conn, session_id)
    req_payload = {
        "kind": "summary",
        "protocol": "summary",
        "summary_protocol": sum_protocol,
        "tools_mode": tools_mode,
        **({"tool_choice": tool_choice} if tool_choice else {}),
        **({"tools": schemas} if schemas else {}),
        "auto": is_auto,
        "trigger_reason": trigger_reason,
        "stream": effective_stream,
        "model": target_model,
        "provider_id": provider_row["id"],
        "provider_name": provider_row["name"],
        "messages": messages,
        "params": call_params,
        "keep_turns": keep,
        "summary_through_seq": through,
        "source_message_count": len(selected),
    }
    log_id = await store.insert_log(
        conn,
        session_id=session_id,
        turn=turn,
        provider_id=provider_row["id"],
        model=target_model,
        request=req_payload,
    )
    await store.prune_session_logs(conn, session_id, prefs["log_retention_turns"], commit=False)
    base_report = {
        "kind": "summary",
        "summary_protocol": sum_protocol,
        "tools_mode": tools_mode,
        "context": estimate,
        "chars": sum(len(str(m.get("content") or "")) for m in messages),
        "summary_through_seq": through,
        "source_message_count": len(selected),
        "keep_turns": keep,
    }
    await store.finish_log(conn, log_id, assemble_report=json.dumps(base_report, ensure_ascii=False))

    usage: dict | None = None
    started = time.monotonic()
    await emit(
        conn,
        row["id"],
        "model_request",
        {
            "id": "summary",
            "stage": "summary",
            "model": target_model,
            "provider_id": provider_row["id"],
            "provider_name": provider_row["name"],
            "summary_protocol": sum_protocol,
            "tools_mode": tools_mode,
            "message_count": len(messages),
            "stream": effective_stream,
            "log_id": log_id,
        },
    )
    try:
        cancel_evt = cancel.get(session_id, scope="summary")
        parsed, usage, _diag = await summary_tools.collect_summary_stream(
            chat._call_provider_stream(
                provider,
                model=target_model,
                messages=messages,
                cancel=cancel_evt,
                tools=schemas,
                tool_choice=tool_choice,
                params=call_params,
                stream=effective_stream,
            ),
            cancel_evt=cancel_evt,
            use_tool_protocol=use_tool_protocol,
            simulated=simulated,
            expected_tool=summary_tools.SUBMIT_SUMMARY,
            on_text_delta=(lambda txt: emit(conn, row["id"], "delta", {"text": txt})) if not use_tool_protocol else None,
        )
        elapsed_ms = int((time.monotonic() - started) * 1000)
        summary = str(parsed["summary"] if use_tool_protocol else parsed.get("text") or "").strip()
        if not summary:
            raise ProviderError("empty_summary", "模型未返回摘要，原有上下文保持不变", True)
        await emit(
            conn,
            row["id"],
            "model_response",
            {"id": "summary", "elapsed_ms": elapsed_ms, **({"usage": usage} if usage else {})},
        )
        if usage:
            await emit(conn, row["id"], "usage", usage)

        # Optimistic atomic merge against latest session state so concurrent chats/edits are never clobbered.
        conflict = False
        conflict_reason = ""
        if conn.in_transaction:
            await conn.commit()
        await conn.execute("BEGIN IMMEDIATE")
        fresh_session = await store.get_session(conn, session_id)
        if fresh_session is None:
            await conn.commit()
            return {"message_id": "", "cancelled": False, "summary": summary}
        fresh_params = json.loads(fresh_session["params_json"] or "{}")
        fresh_ctx = ContextSettings.model_validate(fresh_params.get("context") or {}).model_dump()
        manual_changed = (
            fresh_ctx.get("summary") != base_summary
            or int(fresh_ctx.get("summary_through_seq") or 0) != base_through_seq
        )
        locked_now = bool(fresh_ctx.get("summary_locked", False)) and not run_body.get("force")
        fresh_rows = await store.list_messages(conn, session_id, document_content=True)
        fresh_users = [m for m in fresh_rows if m["role"] == "user"]
        through_user_exists = any(int(u["seq"]) == through for u in fresh_users)
        fresh_older_uids = {u["id"] for u in fresh_users if int(u["seq"]) <= through}
        fresh_older = [
            m for m in fresh_rows
            if int(m["seq"]) <= through or m.get("reply_to_id") in fresh_older_uids
        ]
        fresh_selected = select_history(
            fresh_older,
            ContextSettings.model_validate({
                **fresh_ctx,
                "summary": base_summary,
                "summary_through_seq": base_through_seq,
                "max_turns": None,
            }),
        )
        fresh_fingerprint = [(item["id"], int(item.get("document_revision") or 0)) for item in fresh_selected]
        source_stale = (not through_user_exists) or (fresh_fingerprint != selected_fingerprint)

        if manual_changed or locked_now or source_stale:
            conflict = True
            conflict_reason = "background_conflict" if (manual_changed or locked_now) else "background_stale"
            carrier = {
                "summary": summary,
                "summary_through_seq": through if through_user_exists else 0,
                "summary_history": list(fresh_ctx.get("summary_history") or []),
            }
            push_summary_snapshot(carrier, reason=conflict_reason)
            fresh_ctx["summary_history"] = carrier["summary_history"]
        else:
            push_summary_snapshot(fresh_ctx, reason="before_summarize")
            fresh_ctx["summary"] = summary
            fresh_ctx["summary_through_seq"] = through
        fresh_params["context"] = fresh_ctx
        await conn.execute(
            "UPDATE sessions SET params_json=?, updated_at=? WHERE id=?",
            (json.dumps(fresh_params, ensure_ascii=False), store.now(), session_id),
        )
        await conn.commit()

        done_report = {
            **base_report,
            "summary_chars": len(summary),
            **({"conflict": True, "conflict_reason": conflict_reason} if conflict else {}),
        }
        resp_payload = {
            "summary_chars": len(summary),
            "summary_through_seq": through,
            **({"conflict": True, "conflict_reason": conflict_reason} if conflict else {}),
            **({"usage": usage} if usage else {}),
        }
        await store.finish_log(
            conn,
            log_id,
            status="done",
            latency_ms=elapsed_ms,
            prompt_tokens=(usage or {}).get("prompt_tokens"),
            completion_tokens=(usage or {}).get("completion_tokens"),
            response_json=json.dumps(resp_payload, ensure_ascii=False),
            assemble_report=json.dumps(done_report, ensure_ascii=False),
        )
        return {
            "message_id": "",
            "cancelled": False,
            "summary": summary,
            **({"conflict": True, "conflict_reason": conflict_reason} if conflict else {}),
        }
    except asyncio.CancelledError:
        elapsed_ms = int((time.monotonic() - started) * 1000)
        await store.finish_log(
            conn,
            log_id,
            status="cancelled",
            latency_ms=elapsed_ms,
            prompt_tokens=(usage or {}).get("prompt_tokens"),
            completion_tokens=(usage or {}).get("completion_tokens"),
            response_json=json.dumps({"cancelled": True, **({"usage": usage} if usage else {})}, ensure_ascii=False),
        )
        raise
    except ProviderError as exc:
        elapsed_ms = int((time.monotonic() - started) * 1000)
        await store.finish_log(
            conn,
            log_id,
            status="blocked" if exc.code == "content_blocked" else "error",
            latency_ms=elapsed_ms,
            error=exc.message,
            prompt_tokens=(usage or {}).get("prompt_tokens"),
            completion_tokens=(usage or {}).get("completion_tokens"),
            response_json=json.dumps({**({"usage": usage} if usage else {})}, ensure_ascii=False),
        )
        raise
    except Exception as exc:
        elapsed_ms = int((time.monotonic() - started) * 1000)
        await store.finish_log(
            conn,
            log_id,
            status="error",
            latency_ms=elapsed_ms,
            error=str(exc)[:500],
            prompt_tokens=(usage or {}).get("prompt_tokens"),
            completion_tokens=(usage or {}).get("completion_tokens"),
        )
        raise


def _resolve_summary_retry_limit(context: ContextSettings, prefs: dict) -> int:
    raw = (
        context.summary_auto_retry_limit
        if context.summary_auto_retry_limit is not None
        else prefs.get("summary_auto_retry_limit", DEFAULT_SUMMARY_AUTO_RETRY_LIMIT)
    )
    try:
        return max(0, min(10, int(raw)))
    except (TypeError, ValueError):
        return DEFAULT_SUMMARY_AUTO_RETRY_LIMIT


async def _stamp_summary_run_meta(
    conn,
    run_id: str,
    *,
    action: str | None = None,
    retry_target: str | None = None,
    from_seq: int | None = None,
    to_seq: int | None = None,
    chunk_id: str | None = None,
    batch_done: int | None = None,
    batch_total: int | None = None,
) -> None:
    """Persist resolved retry target & batch progress on the summary run."""
    cur = await conn.execute("SELECT body_json FROM chat_runs WHERE id = ?", (run_id,))
    raw_row = await cur.fetchone()
    await cur.close()
    if raw_row is None:
        return
    try:
        body = json.loads(raw_row["body_json"] or "{}")
    except (json.JSONDecodeError, TypeError):
        body = {}
    if not isinstance(body, dict):
        body = {}
    updated = dict(body)
    if action is not None:
        updated["action"] = action
    if retry_target is not None:
        updated["retry_target"] = retry_target
    if from_seq is not None:
        updated["from_seq"] = int(from_seq)
    if to_seq is not None:
        updated["to_seq"] = int(to_seq)
    if chunk_id:
        updated["chunk_id"] = chunk_id
    if batch_done is not None:
        updated["batch_done"] = int(batch_done)
    if batch_total is not None:
        updated["batch_total"] = int(batch_total)
    if updated != body:
        await conn.execute(
            "UPDATE chat_runs SET body_json = ? WHERE id = ?",
            (json.dumps(updated, ensure_ascii=False, sort_keys=True), run_id),
        )
        await conn.commit()


async def _summary_retry_streak(conn, session_id: str, target: str) -> tuple[dict | None, int]:
    """Return ``(latest_failed_run, auto_retries_used)`` for consecutive errors on ``target``."""
    cur = await conn.execute(
        "SELECT * FROM chat_runs WHERE session_id = ? AND kind = 'summary' ORDER BY rowid DESC LIMIT 25",
        (session_id,),
    )
    rows = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    latest_failed: dict | None = None
    auto_retries_used = 0
    for item in rows:
        status = str(item.get("status") or "")
        if status in ACTIVE:
            continue
        if status in ("done", "cancelled"):
            break
        try:
            body = json.loads(item.get("body_json") or "{}")
        except (json.JSONDecodeError, TypeError):
            body = {}
        if not isinstance(body, dict) or str(body.get("retry_target") or "") != target:
            break
        if status in ("error", "interrupted"):
            if latest_failed is None:
                latest_failed = item
            attempt = int(body.get("retry_attempt") or 0)
            if attempt > 0:
                auto_retries_used += 1
            if not body.get("auto") or attempt == 0:
                break
    return latest_failed, auto_retries_used


async def _summary_ran_for_user_message(conn, session_id: str, user_message_id: str | None) -> bool:
    if not user_message_id:
        return False
    cur = await conn.execute(
        "SELECT body_json FROM chat_runs WHERE session_id = ? AND kind = 'summary' ORDER BY rowid DESC LIMIT 10",
        (session_id,),
    )
    rows = await cur.fetchall()
    await cur.close()
    for item in rows:
        try:
            body = json.loads(item["body_json"] or "{}")
        except (json.JSONDecodeError, TypeError):
            continue
        if isinstance(body, dict) and body.get("trigger_user_message_id") == user_message_id:
            return True
    return False


async def maybe_trigger_summary_on_user_message(
    session_id: str,
    *,
    user_message_id: str | None = None,
) -> dict | None:
    """Synchronously check on user send for failed L1 chunks or pending layered chunks and spawn a retry."""
    reserve_payload: dict[str, object] | None = None
    async with dbsession.connected() as conn:
        session = await store.get_session(conn, session_id)
        if not session:
            return None
        params = json.loads(session.get("params_json") or "{}")
        context = ContextSettings.model_validate(params.get("context") or {})
        if context.summary_locked:
            return None
        if await active_summary_run(conn, session_id):
            return None
        prefs = await load_preferences(conn)
        retry_limit = _resolve_summary_retry_limit(context, prefs)
        effective_mode = context.summary_mode or prefs.get("summary_mode") or DEFAULT_SUMMARY_MODE
        keep_turns = int(
            context.summary_keep_turns
            or context.max_turns
            or prefs.get("summary_keep_turns")
            or DEFAULT_SUMMARY_KEEP_TURNS
        )
        chunk_turns = int(
            context.summary_chunk_turns
            or prefs.get("summary_chunk_turns")
            or DEFAULT_SUMMARY_CHUNK_TURNS
        )
        rows = await store.list_messages(conn, session_id, document_content=True)
        users = [message for message in rows if message["role"] == "user"]

        # 1) Priority 1: Check whether the latest summary run is a failed/interrupted L1 task.
        cur = await conn.execute(
            "SELECT * FROM chat_runs WHERE session_id = ? AND kind = 'summary' ORDER BY rowid DESC LIMIT 1",
            (session_id,),
        )
        latest_row = await cur.fetchone()
        await cur.close()
        if latest_row is not None and str(latest_row["status"]) in ("error", "interrupted"):
            try:
                lbody = json.loads(latest_row["body_json"] or "{}")
            except (json.JSONDecodeError, TypeError):
                lbody = {}
            l_action = str(lbody.get("action") or "") if isinstance(lbody, dict) else ""
            l_target = str(lbody.get("retry_target") or "") if isinstance(lbody, dict) else ""

            if l_action == "recompute_chunk" and lbody.get("chunk_id"):
                target_chunk_id = str(lbody["chunk_id"])
                if any(c.id == target_chunk_id for c in context.summary_chunks):
                    target_key = l_target or f"recompute:{target_chunk_id}"
                    _lf, retries_used = await _summary_retry_streak(conn, session_id, target_key)
                    if retries_used < retry_limit:
                        try:
                            await _resolve_summary_target(conn, session, context, prefs)
                        except ProviderError:
                            return None
                        reserve_payload = {
                            "action": "recompute_chunk",
                            "chunk_id": target_chunk_id,
                            "auto": True,
                            "retry_attempt": retries_used + 1,
                            "retry_limit": retry_limit,
                            "retry_target": target_key,
                            **({"trigger_user_message_id": user_message_id} if user_message_id else {}),
                            "trigger_reason": f"retry_failed_l1_recompute:{retries_used + 1}/{retry_limit}",
                        }
            elif l_action in ("chunk", "chunk_all") and effective_mode == "layered":
                prev_to_seq = effective_summary_through_seq(context)
                after_prev_users = [u for u in users if int(u["seq"]) > prev_to_seq]
                if len(after_prev_users) > keep_turns:
                    available_users = after_prev_users[:-keep_turns]
                    cur_from_seq = int(available_users[0]["seq"])
                    target_key = l_target or f"chunk_from:{cur_from_seq}"
                    if target_key == f"chunk_from:{cur_from_seq}":
                        _lf, retries_used = await _summary_retry_streak(conn, session_id, target_key)
                        if retries_used < retry_limit:
                            try:
                                await _resolve_summary_target(conn, session, context, prefs)
                            except ProviderError:
                                return None
                            reserve_payload = {
                                "keep_turns": keep_turns,
                                "chunk_turns": chunk_turns,
                                "action": "chunk",
                                "auto": True,
                                "retry_attempt": retries_used + 1,
                                "retry_limit": retry_limit,
                                "retry_target": target_key,
                                **({"trigger_user_message_id": user_message_id} if user_message_id else {}),
                                "trigger_reason": f"retry_failed_l1:{retries_used + 1}/{retry_limit}",
                            }

        # 2) Priority 2: If auto-summarize is enabled in layered mode and uncovered turns already
        #    exceed chunk_turns, trigger the missing L1 chunk immediately on send (honoring retry limit).
        if reserve_payload is None and effective_mode == "layered":
            enabled = (
                context.auto_summarize
                if context.auto_summarize is not None
                else bool(prefs.get("auto_summarize", False))
            )
            if enabled:
                prev_to_seq = effective_summary_through_seq(context)
                after_prev_users = [u for u in users if int(u["seq"]) > prev_to_seq]
                if len(after_prev_users) > keep_turns:
                    available_users = after_prev_users[:-keep_turns]
                    if len(available_users) >= chunk_turns:
                        target_key = f"chunk_from:{int(available_users[0]['seq'])}"
                        latest_failed, retries_used = await _summary_retry_streak(conn, session_id, target_key)
                        if latest_failed is not None:
                            if retries_used >= retry_limit:
                                return None
                            next_attempt = retries_used + 1
                            reason = f"retry_failed_l1:{next_attempt}/{retry_limit}"
                        else:
                            next_attempt = 0
                            reason = f"chunk_turns_on_send:{len(available_users)}>={chunk_turns}"
                        try:
                            await _resolve_summary_target(conn, session, context, prefs)
                        except ProviderError:
                            return None
                        reserve_payload = {
                            "keep_turns": keep_turns,
                            "chunk_turns": chunk_turns,
                            "action": "chunk",
                            "auto": True,
                            "retry_attempt": next_attempt,
                            "retry_limit": retry_limit,
                            "retry_target": target_key,
                            **({"trigger_user_message_id": user_message_id} if user_message_id else {}),
                            "trigger_reason": reason,
                        }

    if reserve_payload is None:
        return None
    try:
        return await reserve(
            session_id,
            store.new_id("run"),
            "summary",
            reserve_payload,
        )
    except HTTPException:
        return None


async def maybe_trigger_auto_summary(
    session_id: str,
    *,
    last_budget: dict | None = None,
    user_message_id: str | None = None,
) -> dict | None:
    """Spawn a non-blocking background summary run if auto-summary thresholds are met."""
    async with dbsession.connected() as conn:
        session = await store.get_session(conn, session_id)
        if not session:
            return None
        params = json.loads(session.get("params_json") or "{}")
        context = ContextSettings.model_validate(params.get("context") or {})
        prefs = await load_preferences(conn)
        enabled = context.auto_summarize if context.auto_summarize is not None else bool(prefs.get("auto_summarize", False))
        if not enabled or context.summary_locked:
            return None
        if await active_summary_run(conn, session_id):
            return None
        if await _summary_ran_for_user_message(conn, session_id, user_message_id):
            return None

        retry_limit = _resolve_summary_retry_limit(context, prefs)
        keep_turns = int(
            context.summary_keep_turns
            or context.max_turns
            or prefs.get("summary_keep_turns")
            or DEFAULT_SUMMARY_KEEP_TURNS
        )
        effective_mode = context.summary_mode or prefs.get("summary_mode") or DEFAULT_SUMMARY_MODE
        rows = await store.list_messages(conn, session_id, document_content=True)
        users = [message for message in rows if message["role"] == "user"]
        ratio_threshold = (
            context.auto_summarize_token_ratio
            if context.auto_summarize_token_ratio is not None
            else prefs.get("auto_summarize_token_ratio", DEFAULT_AUTO_SUMMARIZE_TOKEN_RATIO)
        )
        if effective_mode == "layered":
            prev_to_seq = effective_summary_through_seq(context)
            after_prev_users = [u for u in users if int(u["seq"]) > prev_to_seq]
            if len(after_prev_users) <= keep_turns:
                return None
            available_users = after_prev_users[:-keep_turns]
            chunk_turns = int(
                context.summary_chunk_turns
                or prefs.get("summary_chunk_turns")
                or DEFAULT_SUMMARY_CHUNK_TURNS
            )
            trigger_reason = ""
            if len(available_users) >= chunk_turns:
                trigger_reason = f"chunk_turns:{len(available_users)}>={chunk_turns}"
            elif ratio_threshold and context.context_window and isinstance(last_budget, dict):
                used = int(last_budget.get("input_tokens_estimate") or 0) + int(last_budget.get("output_reserve") or 0)
                ratio = used / max(1, int(context.context_window))
                if ratio >= float(ratio_threshold) and len(available_users) >= 1:
                    trigger_reason = f"ratio:{ratio:.2f}>={float(ratio_threshold):.2f}"
            if not trigger_reason:
                return None
            target_key = f"chunk_from:{int(available_users[0]['seq'])}"
            latest_failed, retries_used = await _summary_retry_streak(conn, session_id, target_key)
            if latest_failed is not None:
                if retries_used >= retry_limit:
                    return None
                next_attempt = retries_used + 1
            else:
                next_attempt = 0
            try:
                await _resolve_summary_target(conn, session, context, prefs)
            except ProviderError:
                return None
            reserve_payload: dict[str, object] = {
                "keep_turns": keep_turns,
                "chunk_turns": chunk_turns,
                "action": "chunk",
                "auto": True,
                "retry_attempt": next_attempt,
                "retry_limit": retry_limit,
                "retry_target": target_key,
                **({"trigger_user_message_id": user_message_id} if user_message_id else {}),
                "trigger_reason": trigger_reason,
            }
        else:
            if len(users) <= keep_turns:
                return None
            through = users[-keep_turns - 1]["seq"]
            older = [
                message for message in rows
                if message["seq"] <= through or message.get("reply_to_id") in {u["id"] for u in users[:-keep_turns]}
            ]
            selected = select_history(older, context.model_copy(update={"max_turns": None}))
            if not selected:
                return None
            new_older_users = [m for m in selected if m["role"] == "user"]
            turn_threshold = (
                context.auto_summarize_turns
                if context.auto_summarize_turns is not None
                else prefs.get("auto_summarize_turns", DEFAULT_AUTO_SUMMARIZE_TURNS)
            )
            trigger_reason = ""
            if turn_threshold and len(new_older_users) >= int(turn_threshold):
                trigger_reason = f"turns:{len(new_older_users)}>={int(turn_threshold)}"
            elif ratio_threshold and context.context_window and isinstance(last_budget, dict):
                used = int(last_budget.get("input_tokens_estimate") or 0) + int(last_budget.get("output_reserve") or 0)
                ratio = used / max(1, int(context.context_window))
                if ratio >= float(ratio_threshold) and len(new_older_users) >= 1:
                    trigger_reason = f"ratio:{ratio:.2f}>={float(ratio_threshold):.2f}"
            if not trigger_reason:
                return None
            target_key = f"rolling_after:{int(context.summary_through_seq or 0)}"
            latest_failed, retries_used = await _summary_retry_streak(conn, session_id, target_key)
            if latest_failed is not None:
                if retries_used >= retry_limit:
                    return None
                next_attempt = retries_used + 1
            else:
                next_attempt = 0
            try:
                await _resolve_summary_target(conn, session, context, prefs)
            except ProviderError:
                return None
            reserve_payload = {
                "keep_turns": keep_turns,
                "auto": True,
                "retry_attempt": next_attempt,
                "retry_limit": retry_limit,
                "retry_target": target_key,
                **({"trigger_user_message_id": user_message_id} if user_message_id else {}),
                "trigger_reason": trigger_reason,
            }

    try:
        return await reserve(
            session_id,
            store.new_id("run"),
            "summary",
            reserve_payload,
        )
    except HTTPException:
        return None


async def execute(row: dict):
    run_id, session_id = row["id"], row["session_id"]
    is_summary = row["kind"] == "summary"
    cancel_scope = "summary" if is_summary else "chat"
    terminal, result = "done", {"message_id": "", "cancelled": False}
    last_budget: dict | None = None
    final_status = "done"
    async with dbsession.connected() as conn:
        try:
            if is_summary:
                cancel_evt = cancel.get(session_id, scope="summary")
                if cancel_evt and cancel_evt.is_set():
                    raise asyncio.CancelledError()
                await conn.execute("UPDATE chat_runs SET status='running' WHERE id=? AND status='preparing'", (run_id,))
                await conn.commit()
                result = await summarize(row, conn)
            else:
                run_body = json.loads(row.get("body_json") or "{}")
                regen_source = run_body if row["kind"] == "regenerate" else {}
                continue_source = run_body if row["kind"] == "continue" else {}
                if run_body.get("retry_of"):
                    target_run = await get_run(conn, run_body["retry_of"])
                    visited: set[str] = set()
                    while target_run and target_run["id"] not in visited:
                        visited.add(target_run["id"])
                        t_body = json.loads(target_run.get("body_json") or "{}")
                        if target_run["kind"] == "regenerate":
                            regen_source = t_body
                            break
                        if target_run["kind"] == "continue":
                            continue_source = t_body
                            break
                        if not t_body.get("retry_of"):
                            break
                        target_run = await get_run(conn, t_body["retry_of"])
                prep = await chat.prepare_turn(
                    session_id,
                    "",
                    regenerate_message_id=regen_source.get("message_id"),
                    continue_message_id=continue_source.get("message_id"),
                    instruction=str(continue_source.get("instruction") or regen_source.get("instruction") or ""),
                    include_draft=bool(regen_source.get("include_draft", True)),
                    user_message_id=row["user_message_id"],
                )
                prep.run_id = run_id
                last_budget = prep.assemble_report.get("context") if isinstance(prep.assemble_report, dict) else None
                await conn.execute("UPDATE chat_runs SET status='running' WHERE id=? AND status='preparing'", (run_id,))
                await conn.commit()
                async with aclosing(chat.stream_turn(prep)) as stream:
                    async for frame in stream:
                        name = frame.split("\n", 1)[0][7:]
                        data = json.loads(frame.split("data: ", 1)[1])
                        if name == "meta":
                            data["request_id"] = run_id
                            data["started_at"] = row["created_at"]
                            data["user_message_id"] = row["user_message_id"]
                            data["kind"] = row["kind"]
                        if name in ("done", "error"):
                            terminal, result = name, data
                        elif name == "reply_preview":
                            _previews.setdefault(run_id, []).append(data["text"])
                        elif name == "reasoning_preview":
                            _reasoning_previews.setdefault(run_id, []).append(data["text"])
                        else:
                            await emit(conn, run_id, name, data, committed_reply=submission_run(row))
                            if name == "reply_committed":
                                _previews.pop(run_id, None)
                                _reasoning_previews.pop(run_id, None)
        except asyncio.CancelledError:
            terminal, result = "done", {"message_id": "", "cancelled": True}
        except Exception as exc:
            terminal, result = "error", {
                "message": exc.message if isinstance(exc, ProviderError) else "请求准备失败，请检查配置后重试",
                "code": exc.code if isinstance(exc, ProviderError) else "preparation_error",
                "retryable": getattr(exc, "retryable", False),
            }
        finally:
            _previews.pop(run_id, None)
            _reasoning_previews.pop(run_id, None)
            if submission_run(row):
                persisted = await get_run(conn, run_id)
                if persisted["message_id"]:
                    terminal, result = "done", {"message_id": persisted["message_id"], "cancelled": False}
            final_status = "error" if terminal == "error" else "cancelled" if result.get("cancelled") else "done"
            if row["kind"] == "chat" and final_status == "done":
                if conn.in_transaction:
                    await conn.commit()
                try:
                    await maybe_trigger_auto_summary(
                        session_id,
                        last_budget=last_budget,
                        user_message_id=row.get("user_message_id"),
                    )
                except Exception:
                    pass
            await conn.execute("UPDATE chat_runs SET status=?,error=?,error_code=?,retryable=?,message_id=?,updated_at=? WHERE id=?",
                               (final_status, result.get("message"), result.get("code"), int(result.get("retryable", False)),
                                result.get("message_id") or None, store.now(), run_id))
            if is_summary:
                await conn.execute(
                    "UPDATE request_logs SET status=?,error=? WHERE session_id=? AND status='running' AND json_extract(request_json,'$.protocol')='summary'",
                    (final_status, result.get("message"), session_id),
                )
            else:
                await conn.execute(
                    "UPDATE request_logs SET status=?,error=? WHERE session_id=? AND status='running' AND COALESCE(json_extract(request_json,'$.protocol'),'')!='summary'",
                    (final_status, result.get("message"), session_id),
                )
            await emit(conn, run_id, terminal, result, committed_reply=submission_run(row))
            cancel.release(session_id, scope=cancel_scope)


async def events(run_id: str, after: int = 0):
    preview_cursor = 0
    reasoning_cursor = 0
    while True:
        async with dbsession.connected() as conn:
            await conn.execute("BEGIN")
            cursor = await conn.execute("SELECT * FROM chat_run_events WHERE run_id=? AND id>? ORDER BY id", (run_id, after))
            batch = await cursor.fetchall()
            row = await get_run(conn, run_id)
            reply = None
            if any(event["event"] in ("reply_delta", "document_delta") for event in batch):
                reply = await store.get_message(conn, row["message_id"])
        for event in batch:
            if event["event"] in ("done", "error") and row and row["status"] in ACTIVE:
                break
            after = event["id"]
            if event["event"] in ("reply_delta", "document_delta"):
                start, end = json.loads(event["data_json"])
                yield "id: %d\n" % after + chat.sse("delta", {"text": reply["content"][start:end]})
            else:
                yield "id: %d\nevent: %s\ndata: %s\n\n" % (after, event["event"], event["data_json"])
        if not row or row["status"] not in ACTIVE:
            return
        reasoning = _reasoning_previews.get(run_id, [])
        if not row["message_id"] and len(reasoning) > reasoning_cursor:
            rtext = "".join(reasoning[reasoning_cursor:])
            rreset = reasoning_cursor == 0
            reasoning_cursor = len(reasoning)
            yield chat.sse("reasoning_preview", {"text": rtext, "reset": rreset})
        preview = _previews.get(run_id, [])
        if not row["message_id"] and len(preview) > preview_cursor:
            text = "".join(preview[preview_cursor:])
            reset = preview_cursor == 0
            preview_cursor = len(preview)
            # No durable event ID: previews must never advance the replay cursor.
            yield chat.sse("reply_preview", {"text": text, "reset": reset})
        await asyncio.sleep(0.1)


async def stop(session_id: str, *, scope: str | None = None):
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        if scope == "summary":
            row = await active_summary_run(conn, session_id)
            target_scope = "summary"
        elif scope == "chat":
            row = await active_run(conn, session_id)
            target_scope = "chat"
        else:
            row = await active_run(conn, session_id)
            target_scope = "chat"
            if not row:
                row = await active_summary_run(conn, session_id)
                target_scope = "summary"
        if not row or (submission_run(row) and row["message_id"]):
            return False
        await conn.execute("UPDATE chat_runs SET status='stopping',updated_at=? WHERE id=? AND status IN ('preparing','running','stopping')", (store.now(), row["id"]))
        await emit(conn, row["id"], "stop_requested", {})
    cancel.request_cancel(session_id, scope=target_scope)
    async def force_stop():
        await asyncio.sleep(1)
        task = _tasks.get(row["id"])
        if task and not task.done():
            task.cancel()
    asyncio.create_task(force_stop())
    return True


async def recover():
    async with dbsession.connected() as conn:
        cursor = await conn.execute("SELECT * FROM chat_runs WHERE status IN ('preparing','running','stopping')")
        for raw in await cursor.fetchall():
            row = dict(raw)
            completed = await conn.execute("SELECT event,data_json FROM chat_run_events WHERE run_id=? AND event IN ('done','error') ORDER BY id DESC LIMIT 1", (row["id"],))
            terminal = await completed.fetchone()
            if submission_run(row) and row["message_id"]:
                await conn.execute("UPDATE chat_runs SET status='done',error=NULL,error_code=NULL,retryable=0,updated_at=? WHERE id=?",
                                   (store.now(), row["id"]))
                await conn.execute("UPDATE request_logs SET status='done',error=NULL WHERE session_id=? AND json_extract(response_json,'$.message_id')=?",
                                   (row["session_id"], row["message_id"]))
                if not terminal or terminal["event"] != "done" or json.loads(terminal["data_json"]).get("cancelled"):
                    await emit(conn, row["id"], "done", {"message_id": row["message_id"], "cancelled": False}, committed_reply=True, commit=False)
                continue
            if terminal:
                data = json.loads(terminal["data_json"])
                status = "error" if terminal["event"] == "error" else "cancelled" if data.get("cancelled") else "done"
                await conn.execute("UPDATE chat_runs SET status=?,message_id=?,error=?,retryable=? WHERE id=?",
                                   (status, data.get("message_id") or None, data.get("message"), int(data.get("retryable", False)), row["id"]))
                continue
            cursor = await conn.execute("SELECT data_json FROM chat_run_events WHERE run_id=? AND event='delta' ORDER BY id", (row["id"],))
            partial = "".join(json.loads(event["data_json"]).get("text", "") for event in await cursor.fetchall())
            if partial and row["user_message_id"] and not row["message_id"]:
                replies = await conn.execute("SELECT id FROM messages WHERE json_extract(meta_json,'$.run_id')=?", (row["id"],))
                if not await replies.fetchone():
                    session = await store.get_session(conn, row["session_id"])
                    provider = await store.get_provider(conn, session["provider_id"]) if session["provider_id"] else None
                    await store.insert_message(conn, session_id=row["session_id"], role="assistant", content=partial,
                                               reply_to_id=row["user_message_id"], selected=False,
                                               meta={"status": "interrupted", "model": session["model_name"], "provider_name": provider["name"] if provider else "", "error": "服务重启，已恢复部分内容"})
            await emit(conn, row["id"], "error", {"code": "interrupted", "message": "服务已重启，本轮已中断，可以重试", "retryable": True})
        await conn.execute("UPDATE chat_runs SET status='interrupted',error='服务已重启',retryable=1 WHERE status IN ('preparing','running','stopping')")
        await conn.execute("UPDATE request_logs SET status='interrupted',error='服务已重启' WHERE status='running'")
        await conn.commit()


async def shutdown():
    tasks = list(_tasks.values())
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
