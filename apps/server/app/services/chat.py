"""Assemble the frozen preset with a context result; submit one atomic reply."""
from __future__ import annotations

import asyncio
import json
import os
import time
from typing import Any, AsyncIterator, Callable, Optional

from prompt_engine import Pipeline, assemble

from ..db import session as dbsession, store
from ..providers.base import ProviderError
from ..providers.factory import UnsupportedKind, build_provider, capabilities_for
from ..security import crypto
from . import cancel as cancel_registry
from . import character_cards, frozen_presets, preset_fields, session_characters, tool_chat
from .context import ContextSettings, budget, turn_history
from .reply_preview import ReplyPreview
from .reply_normalization import NORMALIZATION_VERSION, normalize_reply_newlines
from .settings import load_preferences
from .tools import AS_REPLY, tool_schemas

DEFAULT_AS_REPLY_CHUNK = 4096


def as_reply_chunk_size() -> int:
    try:
        return max(1, int(os.environ.get("APP_AS_REPLY_CHUNK", DEFAULT_AS_REPLY_CHUNK)))
    except ValueError:
        return DEFAULT_AS_REPLY_CHUNK


def chunk_text(text: str, size: int = DEFAULT_AS_REPLY_CHUNK) -> list[str]:
    if size <= 0:
        return [text]
    pieces, start = [], 0
    while start < len(text):
        end = min(start + size, len(text))
        if end < len(text):
            newline = text.rfind("\n", start, end)
            if newline > start + size // 2:
                end = newline + 1
        pieces.append(text[start:end])
        start = end
    return pieces or [""]


ProviderFactory = Callable[[dict, str], Any]


def _default_factory(row: dict, api_key: str) -> Any:
    try:
        return build_provider(row, api_key)
    except UnsupportedKind as exc:
        raise ProviderError("provider_error", str(exc), False) from exc


_factory: ProviderFactory = _default_factory


def set_provider_factory(factory: ProviderFactory) -> None:
    global _factory
    _factory = factory


def get_provider_factory() -> ProviderFactory:
    return _factory


def reset_provider_factory() -> None:
    global _factory
    _factory = _default_factory


def sse(event: str, data: dict) -> str:
    return "event: %s\ndata: %s\n\n" % (event, json.dumps(data, ensure_ascii=False))


class TurnPreparation:
    def __init__(self, *, session_id: str, turn: int, log_id: str, provider_row: dict,
                 api_key: str, model: str, messages: list, context_rows: list,
                 context_settings: ContextSettings, seed: Optional[int], assemble_report: dict,
                 tools_mode: str, tools_schemas: Optional[list], params: dict,
                 warnings: list, user_message_id: Optional[str], preset_info: Optional[dict],
                 guidance_meta: Optional[dict] = None, postprocess: Optional[dict] = None):
        self.session_id, self.turn, self.log_id = session_id, turn, log_id
        self.provider_row, self.api_key, self.model = provider_row, api_key, model
        self.messages, self.context_rows = messages, context_rows
        self.context_settings, self.seed, self.assemble_report = context_settings, seed, assemble_report
        self.tools_mode, self.tools_schemas, self.params = tools_mode, tools_schemas, params
        self.warnings, self.user_message_id, self.preset_info = warnings, user_message_id, preset_info
        self.guidance_meta = guidance_meta
        self.postprocess = postprocess
        self.used_assembly = bool(preset_info)
        self.tool_choice = {"type": "function", "function": {"name": tool_chat.SUBMIT}} if tools_schemas else None
        self.started = time.monotonic()
        self.chunks: list[str] = []
        self.usage: Optional[dict] = None
        self.response_diagnostics: Optional[dict] = None
        self.run_id: Optional[str] = None
        self.persisted_message_id: Optional[str] = None
        self.submit_call_id: Optional[str] = None
        self.newline_normalization: Optional[dict] = None

    def request_payload(self) -> dict:
        return {"messages": self.messages, "protocol": "tool_context", "user_message_id": self.user_message_id,
                "seed": self.seed, "model": self.model, "assembled": self.used_assembly,
                "preset_snapshot": self.preset_info, "tools": [tool_chat.SUBMIT],
                "tools_mode": self.tools_mode, "tool_choice": self.tool_choice,
                "params": self.params, "warnings": self.warnings,
                **({"guidance": self.guidance_meta} if self.guidance_meta else {})}


async def prepare_turn(session_id: str, text: str, *, direction: str = "",
                       regenerate_message_id: Optional[str] = None, instruction: str = "",
                       include_draft: bool = True, user_message_id: Optional[str] = None,
                       preview: bool = False) -> TurnPreparation:
    clean_direction = (direction or "").strip()
    clean_instruction = (instruction or "").strip()
    target = None
    based_on_version: Optional[int] = None
    runtime_guidance: Optional[dict] = None
    guidance_meta: Optional[dict] = None
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        session_row = await store.get_session(conn, session_id)
        if session_row is None:
            raise LookupError("session not found: %s" % session_id)
        if not preview:
            session_row = await frozen_presets.ensure_frozen(conn, session_row)
        await conn.commit()
        if session_row.get("preset_freeze_error"):
            raise ProviderError("preset_not_frozen", session_row["preset_freeze_error"])
        if session_row.get("preset_snapshot_json") and not session_row.get("preset_frozen_json"):
            raise ProviderError("preset_not_frozen", "旧对话的预设尚未冻结，请先重试冻结")
        provider_row = await store.get_provider(conn, session_row["provider_id"]) if session_row["provider_id"] else None
        if not provider_row:
            raise ProviderError("provider_missing", "请先为会话选择一个供应商")
        if not provider_row.get("enabled", 1):
            raise ProviderError("provider_disabled", "当前供应商已停用，请切换供应商")
        if regenerate_message_id:
            target = await store.get_message(conn, regenerate_message_id, document_content=True)
            if not target or target["session_id"] != session_id or target["role"] != "assistant":
                if not user_message_id or clean_instruction:
                    raise LookupError("message not found in session")
                target = None
            else:
                user_message_id = target.get("reply_to_id")
                if clean_instruction and include_draft and user_message_id:
                    cursor = await conn.execute(
                        "SELECT id FROM messages WHERE session_id=? AND role='assistant' AND reply_to_id=? ORDER BY seq",
                        (session_id, user_message_id),
                    )
                    sibling_ids = [r["id"] for r in await cursor.fetchall()]
                    if target["id"] in sibling_ids:
                        based_on_version = sibling_ids.index(target["id"]) + 1
        elif not user_message_id and not preview:
            created = await store.insert_message(
                conn,
                session_id=session_id,
                role="user",
                content=text,
                meta={"direction": clean_direction} if clean_direction else {},
            )
            user_message_id = created["id"]

        session_params = json.loads(session_row.get("params_json") or "{}")
        snapshot = frozen_presets.snapshot_of(session_row)
        mode = str(session_params.get("mode") or "preset")
        postprocess = (
            (snapshot.get("pipeline") or {}).get("postprocess")
            if (snapshot and mode != "plain")
            else None
        )

        if preview:
            if clean_direction:
                runtime_guidance = {"field": "turn_direction", "guidance": clean_direction}
        elif clean_instruction:
            stripped_draft = (
                tool_chat.strip_assistant_ui_tags(target.get("content") or "", postprocess=postprocess)
                if (include_draft and target)
                else ""
            )
            if include_draft and target and stripped_draft.strip():
                runtime_guidance = {"field": "reply_revision", "guidance": clean_instruction, "draft": stripped_draft}
                guidance_meta = {
                    "kind": "revision",
                    "text": clean_instruction,
                    "include_draft": True,
                    "based_on_message_id": target["id"],
                    **({"based_on_version": based_on_version} if based_on_version else {}),
                }
            else:
                runtime_guidance = {"field": "turn_direction", "guidance": clean_instruction}
                guidance_meta = {
                    "kind": "rewrite",
                    "text": clean_instruction,
                    "include_draft": False,
                    **({"based_on_message_id": target["id"]} if target else {}),
                }
        else:
            saved_direction = ""
            if user_message_id:
                user_row = await store.get_message(conn, user_message_id)
                if user_row:
                    saved_direction = str(json.loads(user_row.get("meta_json") or "{}").get("direction") or "").strip()
            effective_direction = clean_direction or saved_direction
            if effective_direction:
                runtime_guidance = {"field": "turn_direction", "guidance": effective_direction}
                guidance_meta = {"kind": "user_direction", "text": effective_direction}

        context = ContextSettings.model_validate(session_params.get("context") or {})
        # Existing context revisions remain effective, while chat bodies stay immutable.
        rows, context = await turn_history(conn, session_id, user_message_id, context,
                                           text if preview else "", document_content=True)
        turn = await store.next_turn(conn, session_id)

    try:
        api_key = crypto.decrypt(provider_row["api_key_enc"]) if provider_row.get("api_key_enc") and not preview else ""
    except Exception as exc:
        raise ProviderError("auth_error", "无法解密 provider key（APP_SECRET 与写入时不一致）：%s" % exc) from exc

    warnings = []
    pipeline = None
    seed = None
    params = {}
    report = {"counts": {}, "unknown": {}, "stats": {}, "chars": 0, "seed": None}
    if snapshot and mode != "plain":
        pipeline = preset_fields.ensure_chat_layers(Pipeline.from_dict(snapshot["pipeline"]), frozen=True)
        session_characters.apply_active_characters_to_pipeline(pipeline, snapshot, session_params)
        pipeline.prefill = {}
        params = dict(pipeline.params or {})
        seed = snapshot["info"]["seed"]
    sampling = session_params.get("sampling")
    if isinstance(sampling, dict):
        for key in ("temperature", "top_p", "max_tokens"):
            if sampling.get(key) is not None:
                params[key] = sampling[key]
    caps = capabilities_for(str(provider_row.get("kind") or ""))
    simulated = not caps.tools or bool(pipeline and pipeline.tools.get("mode") == "simulated")
    if not caps.tools:
        warnings.append("当前供应商不支持原生工具，使用文本工具协议提交回复")
    if not caps.system_multiple:
        warnings.append("当前供应商会将 system 提示合并到请求顶层；需严格保留 system 与上下文的位置时，请使用 OpenAI 兼容接口")
    content = tool_chat.context_content(rows, context.summary, postprocess=postprocess)
    if pipeline:
        result = assemble(pipeline, [], seed, literal=True, runtime_guidance=runtime_guidance)
        messages = tool_chat.expand_messages(result.messages, content, simulated)
        report = {"counts": result.counts(), "unknown": result.unknown, "stats": result.stats, "seed": seed}
    else:
        plain_char_block = ""
        if not snapshot:
            user_card, active_participants, _managed = session_characters.active_selection_for_turn(
                snapshot, session_params
            )
            if active_participants:
                plain_char_block = character_cards.render_field(
                    "character_profiles",
                    {"user": user_card, "participants": active_participants},
                )
        messages = (
            [{"role": "system", "content": store.SYSTEM_PROMPT}]
            + ([{"role": "system", "content": plain_char_block}] if plain_char_block else [])
            + tool_chat.context_messages(content, simulated)
            + tool_chat.plain_guidance(runtime_guidance)
        )
        messages.append(tool_chat.guide())
    if not simulated:
        messages = tool_chat.ensure_tool_turns(messages)
    schemas = None if simulated else tool_schemas(tool_chat.BINDINGS)
    if context.output_reserve:
        params["max_tokens"] = context.output_reserve
    estimate = budget(messages, schemas, context, params)
    if context.context_window and not context.output_reserve and not (isinstance(sampling, dict) and sampling.get("max_tokens") is not None):
        params["max_tokens"] = estimate["output_reserve"]
    report.update(context=estimate, chars=sum(len(message.get("content") or "") for message in messages))
    if estimate["exceeds_limit"] and not preview:
        raise ProviderError("context_limit", "预计输入加预留输出超过上下文上限，请缩短历史、删除不需要的消息或调整上限")
    prep = TurnPreparation(session_id=session_id, turn=turn, log_id="", provider_row=provider_row,
                           api_key=api_key, model=session_row["model_name"] or "", messages=messages,
                           context_rows=rows, context_settings=context, seed=seed, assemble_report=report,
                           tools_mode="simulated" if simulated else "native", tools_schemas=schemas,
                           params=params, warnings=warnings, user_message_id=user_message_id,
                           preset_info=snapshot["info"] if snapshot and mode != "plain" else None,
                           guidance_meta=guidance_meta, postprocess=postprocess)
    if not preview:
        async with dbsession.connected() as conn:
            prep.log_id = await store.insert_log(conn, session_id=session_id, turn=turn,
                provider_id=provider_row["id"], model=prep.model, request=prep.request_payload())
            await store.touch_session(conn, session_id)
            prefs = await load_preferences(conn)
            await store.prune_session_logs(conn, session_id, prefs["log_retention_turns"], commit=False)
            await store.finish_log(conn, prep.log_id, assemble_report=json.dumps(report, ensure_ascii=False))
    return prep


async def _persist(prep: TurnPreparation, status: str, error: Optional[str] = None) -> str:
    if prep.persisted_message_id:
        return prep.persisted_message_id
    usage = prep.usage or {}
    fields = {"status": status, "latency_ms": int((time.monotonic() - prep.started) * 1000), "error": error,
              "prompt_tokens": usage.get("prompt_tokens"), "completion_tokens": usage.get("completion_tokens")}
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        if prep.run_id:
            cursor = await conn.execute("SELECT status,message_id FROM chat_runs WHERE id=?", (prep.run_id,))
            run = await cursor.fetchone()
            if run["message_id"]:
                prep.persisted_message_id = run["message_id"]
                return run["message_id"]
            if status == "done" and run["status"] == "stopping":
                raise asyncio.CancelledError()
        if status != "done":
            resp_payload = {
                "message_id": None,
                **({"usage": usage} if usage else {}),
                **({"diagnostics": prep.response_diagnostics} if prep.response_diagnostics else {}),
            }
            await store.finish_log(conn, prep.log_id, **fields, response_json=json.dumps(resp_payload, ensure_ascii=False))
            return ""
        await conn.execute("UPDATE messages SET selected=0 WHERE reply_to_id=?", (prep.user_message_id,))
        session_row = await store.get_session(conn, prep.session_id)
        params = json.loads(session_row["params_json"] or "{}")
        user_row = await store.get_message(conn, prep.user_message_id)
        if user_row and user_row["seq"] <= (params.get("context") or {}).get("summary_through_seq", 0):
            params["context"].update(summary="", summary_through_seq=0)
            await conn.execute("UPDATE sessions SET params_json=? WHERE id=?", (json.dumps(params, ensure_ascii=False), prep.session_id))
        message = await store.insert_message(conn, session_id=prep.session_id, role="assistant", content="".join(prep.chunks),
            meta={"model": prep.model, "provider_id": prep.provider_row["id"], "provider_name": prep.provider_row["name"],
                  "status": "done", "latency_ms": fields["latency_ms"], "run_id": prep.run_id, "submit_call_id": prep.submit_call_id,
                  **({"newline_normalization": prep.newline_normalization} if prep.newline_normalization else {}),
                  **({"guidance": prep.guidance_meta} if prep.guidance_meta else {})},
            reply_to_id=prep.user_message_id, selected=True, commit=False)
        if prep.run_id:
            await conn.execute("UPDATE chat_runs SET message_id=? WHERE id=?", (message["id"], prep.run_id))
        await store.touch_session(conn, prep.session_id)
        # finish_log commits the reply, version selection and run pointer together.
        resp_payload = {
            "message_id": message["id"],
            **({"usage": usage} if usage else {}),
            **({"diagnostics": prep.response_diagnostics} if prep.response_diagnostics else {}),
        }
        await store.finish_log(conn, prep.log_id, **fields, response_json=json.dumps(resp_payload, ensure_ascii=False))
        prep.persisted_message_id = message["id"]
    return message["id"]


async def _reply_turn(prep: TurnPreparation, provider, cancel) -> AsyncIterator[str]:
    simulated = prep.tools_mode == "simulated"
    rows = prep.context_rows
    yield sse("context_prepared", {"message_ids": [row["id"] for row in rows],
        "message_revisions": {row["id"]: row.get("document_revision", 0) for row in rows},
        "newline_normalization_version": NORMALIZATION_VERSION,
        "stripped_assistant_ui_tags": True,
        **({"postprocess": prep.postprocess} if prep.postprocess else {}),
        "summary": prep.context_settings.summary, "message_count": len(rows),
        "chars": len(tool_chat.context_content(rows, prep.context_settings.summary, postprocess=prep.postprocess)),
        "position": next(index for index, message in enumerate(prep.messages)
                         if message.get("tool_call_id") == tool_chat.CONTEXT_CALL_ID
                         or (simulated and message["role"] == "user" and message["content"].startswith("conversation_context 工具结果\n")))})
    calls, text = [], []
    preview = ReplyPreview(simulated)
    preview_index = None
    text_chars = 0
    tool_delta_count = 0
    tool_args_chars = 0
    provider_diag: dict = {}

    def _merge_diagnostics() -> dict:
        merged = dict(provider_diag)
        merged["text_chars"] = max(int(merged.get("text_chars") or 0), text_chars)
        merged["tool_delta_count"] = max(int(merged.get("tool_delta_count") or 0), tool_delta_count)
        merged["tool_args_chars"] = tool_args_chars
        merged["has_usage"] = bool(prep.usage) or bool(merged.get("has_usage"))
        return merged

    started = time.monotonic()
    yield sse("model_request", {"id": tool_chat.SUBMIT, "stage": "answer", "model": prep.model,
        "provider_id": prep.provider_row["id"], "provider_name": prep.provider_row["name"],
        "tools_mode": prep.tools_mode, "tool_choice": prep.tool_choice, "message_count": len(prep.messages)})
    async for event in provider.stream(model=prep.model, messages=prep.messages, cancel=cancel,
                                       tools=prep.tools_schemas, tool_choice=prep.tool_choice, params=prep.params):
        if cancel.is_set():
            break
        chunk = ""
        if event.type == "text":
            text_chars += len(event.text)
            if simulated:
                text.append(event.text)
                chunk = preview.feed(event.text)
        elif event.type == "tool_delta" and not simulated:
            tool_delta_count += len(event.tool_deltas)
            for delta in event.tool_deltas:
                tool_args_chars += len(delta.arguments)
                if preview_index is None and delta.name == tool_chat.SUBMIT:
                    preview_index = delta.index
                if preview_index == delta.index and delta.name in ("", tool_chat.SUBMIT):
                    chunk += preview.feed(delta.arguments)
        elif event.type == "tool_call":
            calls.extend(event.tool_calls)
        elif event.type == "diagnostics" and event.diagnostics:
            provider_diag = dict(event.diagnostics)
            prep.response_diagnostics = _merge_diagnostics()
        elif event.type == "error":
            raise ProviderError(event.code, event.message, event.retryable)
        elif event.type == "usage" and event.usage:
            prep.usage = event.usage
        if chunk:
            yield sse("reply_preview", {"text": chunk})
    if cancel.is_set():
        await _persist(prep, "cancelled")
        yield sse("done", {"message_id": "", "cancelled": True})
        return
    stream_diag = _merge_diagnostics()
    prep.response_diagnostics = stream_diag
    yield sse("model_response", {"id": tool_chat.SUBMIT, "elapsed_ms": int((time.monotonic() - started) * 1000),
                                 "tool_names": [call.name for call in calls], "usage": prep.usage or {},
                                 "diagnostics": stream_diag})
    call, args = tool_chat.validated_reply(calls, "".join(text), simulated, diagnostics=stream_diag)
    normalized = normalize_reply_newlines(args["content"])
    args["content"] = normalized.content
    if not args["content"].strip():
        raise ProviderError("reply_protocol", "submit_reply 需要完整的非空正文 content", True)
    prep.newline_normalization = normalized.metadata()
    started = time.monotonic()
    yield sse("tool_call", {"id": call.id, "name": tool_chat.SUBMIT, "args": None,
                           "content_chars": len(args["content"]), "args_source": "message",
                           **({"newline_normalization": prep.newline_normalization} if prep.newline_normalization else {})})
    if cancel.is_set():
        await _persist(prep, "cancelled")
        yield sse("done", {"message_id": "", "cancelled": True})
        return
    prep.chunks, prep.submit_call_id = [args["content"]], call.id
    try:
        reply_id = await _persist(prep, "done")
    except Exception:
        yield sse("tool_result", {"id": call.id, "ok": False, "mode": AS_REPLY,
                                  "error": "回复保存失败", "chars": 0})
        raise
    yield sse("tool_result", {"id": call.id, "ok": True, "mode": AS_REPLY, "chars": len(args["content"]),
        "message_id": reply_id, "output": json.dumps({"ok": True, "message_id": reply_id}),
        "elapsed_ms": int((time.monotonic() - started) * 1000)})
    yield sse("reply_committed", {"message_id": reply_id, "reused": False})
    if not prep.run_id:
        for piece in chunk_text(args["content"], as_reply_chunk_size()):
            yield sse("delta", {"text": piece})
    if prep.usage:
        yield sse("usage", prep.usage)
    yield sse("done", {"message_id": reply_id, "cancelled": False})


async def stream_turn(prep: TurnPreparation) -> AsyncIterator[str]:
    cancel = cancel_registry.get(prep.session_id) or cancel_registry.register(prep.session_id)
    yield sse("meta", {"turn": prep.turn, "provider": prep.provider_row.get("kind"), "model": prep.model,
                       "warnings": prep.warnings, "protocol": "tool_context", "log_id": prep.log_id})
    try:
        if cancel.is_set():
            await _persist(prep, "cancelled")
            yield sse("done", {"message_id": "", "cancelled": True})
            return
        async for frame in _reply_turn(prep, _factory(prep.provider_row, prep.api_key), cancel):
            yield frame
    except ProviderError as exc:
        await _persist(prep, "blocked" if exc.code == "content_blocked" else "error", exc.message)
        yield sse("error", {
            "code": exc.code,
            "message": exc.message,
            "retryable": exc.retryable,
            **({"diagnostics": prep.response_diagnostics} if prep.response_diagnostics else {}),
        })
    except (asyncio.CancelledError, GeneratorExit):
        await asyncio.shield(_persist(prep, "cancelled"))
        raise
    except Exception as exc:
        await _persist(prep, "error", str(exc)[:500])
        yield sse("error", {"code": "internal", "message": "服务端内部错误", "retryable": False})
    finally:
        cancel_registry.release(prep.session_id)


async def stream_chat(session_id: str, text: str, *, direction: str = "") -> AsyncIterator[str]:
    async for frame in stream_turn(await prepare_turn(session_id, text, direction=direction)):
        yield frame


async def stream_regenerate(session_id: str, message_id: str, *, instruction: str = "", include_draft: bool = True) -> AsyncIterator[str]:
    async for frame in stream_turn(await prepare_turn(session_id, "", regenerate_message_id=message_id,
                                                      instruction=instruction, include_draft=include_draft)):
        yield frame
