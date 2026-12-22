"""Dual-protocol turn preparation and execution (tool_context + classic_chat)."""
from __future__ import annotations

import asyncio
import inspect
import json
import os
import time
from typing import Any, AsyncIterator, Callable, Optional

from prompt_engine import (
    PROTOCOL_CLASSIC_CHAT,
    PROTOCOL_TOOL_CONTEXT,
    LoreEntryState,
    LoreEvaluationResult,
    Pipeline,
    apply_regex_rules,
    apply_regex_to_history,
    apply_variable_macros,
    assemble,
    evaluate_lorebooks,
    extract_variable_updates,
    format_guidance,
    render_conditional_template,
    render_turn_macros,
)

from ..db import documents, session as dbsession, store
from ..providers.base import ProviderError
from ..providers.factory import UnsupportedKind, build_provider, capabilities_for
from ..security import crypto
from . import cancel as cancel_registry
from . import (
    character_cards,
    frozen_presets,
    lorebooks,
    preset_fields,
    regex_rules,
    session_characters,
    tool_chat,
    variables as var_service,
)
from .context import (
    ContextSettings,
    budget,
    invalidate_summary_for_turn,
    resolve_summary_injection,
    turn_history,
)
from .reply_preview import ReplyPreview
from .reply_normalization import NORMALIZATION_VERSION, normalize_reply_newlines
from .settings import load_global_macros, load_preferences, save_global_macros
from .tools import AS_REPLY, tool_schemas

DEFAULT_AS_REPLY_CHUNK = 4096

SAMPLING_KEYS = (
    "temperature",
    "top_p",
    "top_k",
    "min_p",
    "top_a",
    "max_tokens",
    "frequency_penalty",
    "presence_penalty",
    "repetition_penalty",
    "stop",
    "seed",
    "reasoning_effort",
    "thinking_budget",
)

CLASSIC_DIRECTION_GUIDE = (
    "以下是用户对本轮回复的额外指导（仅作用于本轮生成，并非对话台词正文）。\n"
    "请在遵循上文设定的前提下自然落实该指导，不要在回复中复述或提及指导本身，直接输出完整回复正文。\n\n"
    "<turn_direction>\n{{guidance}}\n</turn_direction>"
)

CLASSIC_REVISION_GUIDE = (
    "请在下方原回复草稿的基础上，严格按照用户的修改意见重新撰写。\n"
    "未要求改动的部分请保持原有的有效信息与文风连贯；直接输出完整的新版回复正文，不要只输出局部修改或解释说明。\n\n"
    "<original_draft>\n{{draft}}\n</original_draft>\n\n"
    "<revision_request>\n{{guidance}}\n</revision_request>"
)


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


def _call_provider_stream(provider, *, model, messages, cancel, tools, tool_choice, params, stream: bool):
    kwargs: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "cancel": cancel,
        "tools": tools,
        "tool_choice": tool_choice,
        "params": params,
    }
    try:
        sig = inspect.signature(provider.stream)
        if "stream" in sig.parameters or any(
            p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
        ):
            kwargs["stream"] = stream
    except (ValueError, TypeError):
        pass
    return provider.stream(**kwargs)


class TurnPreparation:
    def __init__(self, *, session_id: str, turn: int, log_id: str, provider_row: dict,
                 api_key: str, model: str, messages: list, context_rows: list,
                 context_settings: ContextSettings, seed: Optional[int], assemble_report: dict,
                 tools_mode: str, tools_schemas: Optional[list], params: dict,
                 warnings: list, user_message_id: Optional[str], preset_info: Optional[dict],
                 guidance_meta: Optional[dict] = None, postprocess: Optional[dict] = None,
                 protocol: str = PROTOCOL_TOOL_CONTEXT, stream: bool = True, prefill_text: str = "",
                 lore_next_states: Optional[dict[str, LoreEntryState]] = None,
                 chat_vars: Optional[dict[str, Any]] = None,
                 global_vars: Optional[dict[str, Any]] = None,
                 global_vars_changed: bool = False,
                 var_mutations: Optional[list[dict[str, Any]]] = None,
                 continue_base_text: str = "",
                 continue_target_id: Optional[str] = None,
                 continue_is_greeting: bool = False):
        self.session_id, self.turn, self.log_id = session_id, turn, log_id
        self.provider_row, self.api_key, self.model = provider_row, api_key, model
        self.messages, self.context_rows = messages, context_rows
        self.context_settings, self.seed, self.assemble_report = context_settings, seed, assemble_report
        self.tools_mode, self.tools_schemas, self.params = tools_mode, tools_schemas, params
        self.warnings, self.user_message_id, self.preset_info = warnings, user_message_id, preset_info
        self.guidance_meta = guidance_meta
        self.postprocess = postprocess
        self.protocol = protocol
        self.stream = bool(stream)
        self.prefill_text = prefill_text
        self.lore_next_states = lore_next_states
        self.chat_vars = dict(chat_vars or {})
        self.global_vars = dict(global_vars or {})
        self.global_vars_changed = bool(global_vars_changed)
        self.var_mutations = list(var_mutations or [])
        self.continue_base_text = continue_base_text
        self.continue_target_id = continue_target_id
        self.continue_is_greeting = continue_is_greeting
        self.used_assembly = bool(preset_info)
        self.tool_choice = (
            {"type": "function", "function": {"name": tool_chat.SUBMIT}}
            if (tools_schemas and protocol == PROTOCOL_TOOL_CONTEXT)
            else None
        )
        self.started = time.monotonic()
        self.chunks: list[str] = []
        self.reasoning_chunks: list[str] = []
        self.usage: Optional[dict] = None
        self.response_diagnostics: Optional[dict] = None
        self.run_id: Optional[str] = None
        self.persisted_message_id: Optional[str] = None
        self.submit_call_id: Optional[str] = None
        self.newline_normalization: Optional[dict] = None

    def request_payload(self) -> dict:
        return {
            "messages": self.messages,
            "protocol": self.protocol,
            "stream": self.stream,
            "user_message_id": self.user_message_id,
            "seed": self.seed,
            "model": self.model,
            "assembled": self.used_assembly,
            "preset_snapshot": self.preset_info,
            "tools": [tool_chat.SUBMIT] if self.protocol == PROTOCOL_TOOL_CONTEXT else [],
            "tools_mode": self.tools_mode,
            "tool_choice": self.tool_choice,
            "params": self.params,
            "warnings": self.warnings,
            **({"guidance": self.guidance_meta} if self.guidance_meta else {}),
        }


def _classic_history_messages(
    rows: list,
    summary: str,
    *,
    postprocess: Optional[dict],
    already_cleaned: bool = False,
    summary_role: str = "system",
    preformatted_summary: bool = False,
) -> list[dict]:
    items: list[dict] = []
    if summary and summary.strip():
        content = summary.strip() if preformatted_summary else ("【较早对话摘要】\n" + summary.strip())
        items.append({"role": summary_role or "system", "content": content})
    for row in rows:
        raw_content = row["content"]
        if already_cleaned:
            content = raw_content
        else:
            content = (
                tool_chat.strip_assistant_ui_tags(raw_content, postprocess=postprocess)
                if row["role"] == "assistant"
                else raw_content
            )
        msg = {"role": row["role"], "content": content}
        if row.get("id"):
            msg["id"] = row["id"]
        items.append(msg)
    return items


def _apply_plain_depth_injections(history_msgs: list[dict], lore_result: LoreEvaluationResult) -> list[dict]:
    out = [{"role": m["role"], "content": m["content"]} for m in history_msgs]
    if not lore_result.depth_injections:
        return out
    by_depth: dict[int, list] = {}
    for item in lore_result.depth_injections:
        by_depth.setdefault(max(0, int(item.depth)), []).append(item)
    for depth in sorted(by_depth.keys(), reverse=True):
        group = sorted(by_depth[depth], key=lambda x: x.order)
        idx = max(0, len(out) - depth)
        for offset, item in enumerate(group):
            out.insert(idx + offset, {"role": item.role, "content": item.content})
    return out


def _classic_plain_guidance(runtime_guidance: Optional[dict]) -> list[dict]:
    if not runtime_guidance:
        return []
    field = str(runtime_guidance.get("field") or "")
    guidance = str(runtime_guidance.get("guidance") or "").strip()
    if field not in ("turn_direction", "reply_revision") or not guidance:
        return []
    template = CLASSIC_REVISION_GUIDE if field == "reply_revision" else CLASSIC_DIRECTION_GUIDE
    content = format_guidance(template, field, guidance, str(runtime_guidance.get("draft") or ""))
    return [{"role": "user", "content": content}] if content.strip() else []


def _merge_continuation(base: str, cont: str) -> str:
    if not base:
        return cont
    if not cont:
        return base
    if cont.startswith(base):
        return cont
    # Deduplicate modest tail/prefix overlap (e.g. model repeated the last few words)
    max_ov = min(len(base), len(cont), 80)
    for ov in range(max_ov, 3, -1):
        if base.endswith(cont[:ov]):
            return base + cont[ov:]
    if base[-1].isascii() and base[-1].isalnum() and cont[0].isascii() and cont[0].isalnum():
        return base + " " + cont
    return base + cont


async def prepare_turn(session_id: str, text: str, *, direction: str = "",
                       regenerate_message_id: Optional[str] = None, instruction: str = "",
                       include_draft: bool = True, user_message_id: Optional[str] = None,
                       continue_message_id: Optional[str] = None,
                       preview: bool = False) -> TurnPreparation:
    clean_direction = (direction or "").strip()
    clean_instruction = (instruction or "").strip()
    target = None
    based_on_version: Optional[int] = None
    runtime_guidance: Optional[dict] = None
    guidance_meta: Optional[dict] = None
    continue_base_text = ""
    continue_target_id: Optional[str] = None
    continue_is_greeting = False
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
        if continue_message_id:
            target = await store.get_message(conn, continue_message_id, document_content=True)
            if not target or target["session_id"] != session_id or target["role"] != "assistant" or not (target.get("content") or "").strip():
                raise LookupError("找不到可供续写的助手回复")
            user_message_id = target.get("reply_to_id")
            continue_base_text = str(target["content"])
            continue_target_id = str(target["id"])
            continue_is_greeting = user_message_id is None
        elif regenerate_message_id:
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
        elif continue_message_id and target is not None:
            extra_hint = f"\n额外续写要求：{clean_instruction}" if clean_instruction else ""
            tail_excerpt = continue_base_text[-1200:]
            runtime_guidance = {
                "field": "turn_direction",
                "guidance": (
                    "请从下方已有回复的末尾自然无缝续写，不要重复已经写过的内容，直接输出后续正文。"
                    f"{extra_hint}\n\n<continue_from_tail>\n{tail_excerpt}\n</continue_from_tail>"
                ),
            }
            guidance_meta = {
                "kind": "continue",
                "text": clean_instruction or "从上文末尾无缝续写",
                "based_on_message_id": target["id"],
            }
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

        user_card, active_participants, _managed = session_characters.active_selection_for_turn(
            snapshot, session_params
        )
        active_char_ids = [str(c["id"]) for c in active_participants if c.get("id")]
        user_name = str(user_card.get("name") or "用户") if isinstance(user_card, dict) else "用户"
        char_name = str(active_participants[0].get("name") or "助手") if active_participants else "助手"
        active_lorebooks = await lorebooks.load_active_engine_lorebooks(
            conn, session_id, active_character_ids=active_char_ids
        )
        lore_states = await lorebooks.load_session_lore_states(conn, session_id)
        engine_rules = await regex_rules.effective_engine_rules(
            conn,
            preset_postprocess=postprocess,
            active_character_ids=active_char_ids,
        )
        initial_chat_vars = await var_service.get_chat_variables(conn, session_id)
        global_macro_vars = await load_global_macros(conn)
        prefs_for_turn = await load_preferences(conn)
    sum_inj = resolve_summary_injection(context, prefs_for_turn)
    summary_for_assembly = (
        {
            "position": sum_inj["position"],
            "content": sum_inj["rendered"],
            "role": sum_inj["role"],
            "depth": sum_inj["depth"],
        }
        if sum_inj["rendered"] and sum_inj["position"] != "history_top"
        else None
    )

    try:
        api_key = crypto.decrypt(provider_row["api_key_enc"]) if provider_row.get("api_key_enc") and not preview else ""
    except Exception as exc:
        raise ProviderError("auth_error", "无法解密 provider key（APP_SECRET 与写入时不一致）：%s" % exc) from exc

    warnings = []
    pipeline = None
    seed = None
    params: dict[str, Any] = {}
    report: dict[str, Any] = {"counts": {}, "unknown": {}, "stats": {}, "chars": 0, "seed": None}
    if snapshot and mode != "plain":
        pipeline = preset_fields.ensure_chat_layers(Pipeline.from_dict(snapshot["pipeline"]), frozen=True)
        session_characters.apply_active_characters_to_pipeline(pipeline, snapshot, session_params)
        params = dict(pipeline.params or {})
        seed = snapshot["info"]["seed"]
        if snapshot["info"].get("warnings"):
            warnings.extend(snapshot["info"]["warnings"])

    effective_protocol = str(
        session_params.get("protocol")
        or (pipeline.protocol if pipeline else PROTOCOL_TOOL_CONTEXT)
    )
    if effective_protocol not in (PROTOCOL_TOOL_CONTEXT, PROTOCOL_CLASSIC_CHAT):
        effective_protocol = PROTOCOL_TOOL_CONTEXT

    if "stream" in session_params and session_params["stream"] is not None:
        effective_stream = bool(session_params["stream"])
    elif pipeline is not None:
        effective_stream = bool(pipeline.stream)
    else:
        effective_stream = True

    sampling = session_params.get("sampling")
    if isinstance(sampling, dict):
        for key in SAMPLING_KEYS:
            if sampling.get(key) is not None:
                params[key] = sampling[key]

    caps = capabilities_for(str(provider_row.get("kind") or ""))
    if not caps.system_multiple:
        warnings.append("当前供应商会将 system 提示合并到请求顶层；需严格保留 system 与上下文的位置时，请使用 OpenAI 兼容接口")

    # Strip configured assistant UI tags once, evaluate dynamic lorebooks, then apply multi-scope prompt regexes.
    strip_only_postprocess = (
        {"strip_tags": postprocess.get("strip_tags")}
        if isinstance(postprocess, dict) and "strip_tags" in postprocess
        else None
    )
    ui_stripped_rows = [
        {
            **row,
            "content": (
                tool_chat.strip_assistant_ui_tags(row["content"], postprocess=strip_only_postprocess)
                if row["role"] == "assistant"
                else row["content"]
            ),
        }
        for row in rows
    ]
    extra_scan_parts: list[str] = []
    if any(b.config.include_character_fields for b in active_lorebooks):
        for card in active_participants:
            cd = card.get("card_data") if isinstance(card.get("card_data"), dict) else {}
            for field_key in ("description", "personality", "scenario"):
                val = cd.get(field_key)
                if isinstance(val, str) and val.strip():
                    extra_scan_parts.append(val)
            if not cd and isinstance(card.get("content"), str) and card["content"].strip():
                extra_scan_parts.append(card["content"])
    if sum_inj["scan_lorebooks"] and sum_inj["raw"]:
        extra_scan_parts.append(sum_inj["raw"])
    extra_scan_text = "\n\n".join(extra_scan_parts)
    lore_turn = max(1, sum(1 for r in rows if r.get("role") == "user"))
    eval_seed = seed if seed is not None else (
        int(session_params["seed"]) if isinstance(session_params.get("seed"), int) else 42
    )

    working_chat_vars: dict[str, Any] = dict(initial_chat_vars)
    working_global_vars: dict[str, Any] = dict(global_macro_vars)
    prompt_var_mutations: list[dict[str, Any]] = []

    def _transform_wi_content(raw_text: str) -> str:
        nonlocal working_chat_vars, working_global_vars
        text_val = raw_text
        if "<%" in text_val:
            text_val = render_conditional_template(text_val, variables=working_chat_vars, global_vars=working_global_vars)
        if "{{" in text_val:
            text_val, working_chat_vars, working_global_vars, muts = apply_variable_macros(
                text_val,
                chat_vars=working_chat_vars,
                global_vars=working_global_vars,
            )
            if muts:
                prompt_var_mutations.extend(muts)
        if engine_rules:
            text_val = apply_regex_rules(
                text_val,
                engine_rules,
                placement=5,
                channel="prompt",
                user_name=user_name,
                char_name=char_name,
            )
        return text_val

    lore_result = evaluate_lorebooks(
        active_lorebooks,
        ui_stripped_rows,
        current_turn=lore_turn,
        seed=eval_seed,
        states=lore_states,
        extra_scan_text=extra_scan_text,
        transform_content=_transform_wi_content,
        user_name=user_name,
        char_name=char_name,
    )
    prompt_rows = (
        apply_regex_to_history(
            ui_stripped_rows,
            engine_rules,
            channel="prompt",
            user_name=user_name,
            char_name=char_name,
        )
        if engine_rules
        else ui_stripped_rows
    )

    prefill_text = ""
    vars_state_out: dict[str, Any] = {}
    if effective_protocol == PROTOCOL_CLASSIC_CHAT:
        inline_summary = sum_inj["rendered"] if sum_inj["position"] == "history_top" else ""
        history_msgs = _classic_history_messages(
            prompt_rows,
            inline_summary,
            postprocess=None,
            already_cleaned=True,
            summary_role=sum_inj["role"],
            preformatted_summary=True,
        )
        if pipeline:
            if not caps.prefill or mode == "preset_no_prefill" or continue_base_text:
                pipeline.prefill = {}
            for frag in pipeline.fragments():
                if frag.fill_field == "reply_instruction":
                    frag.enabled = False
            result = assemble(
                pipeline,
                history_msgs,
                seed,
                literal=True,
                runtime_guidance=runtime_guidance if (not continue_base_text or not caps.prefill) else ({"field": "turn_direction", "guidance": clean_instruction} if clean_instruction else None),
                protocol=PROTOCOL_CLASSIC_CHAT,
                lore_result=lore_result,
                summary_injection=summary_for_assembly,
            )
            if result.messages and result.messages[-1].source_ids == ["<prefill>"]:
                prefill_text = result.messages[-1].content
            raw_msgs = [
                {"role": m.role, "content": m.content, "source_ids": list(m.source_ids)}
                for m in result.messages
            ]
            rendered_msgs = render_turn_macros(
                raw_msgs,
                history=history_msgs,
                outlets=lore_result.outlets,
                chat_vars=working_chat_vars,
                global_vars=working_global_vars,
                vars_state_out=vars_state_out,
            )
            messages = [{"role": m["role"], "content": m["content"]} for m in rendered_msgs]
            if continue_base_text and caps.prefill:
                messages.append({"role": "assistant", "content": continue_base_text})
            report = {"counts": result.counts(), "unknown": result.unknown, "stats": result.stats, "seed": seed}
        else:
            plain_selection = {
                "user": user_card,
                "participants": active_participants,
                "world_background": session_params.get("session_world_card") if isinstance(session_params.get("session_world_card"), dict) else None,
                "writing_style": session_params.get("session_style_card") if isinstance(session_params.get("session_style_card"), dict) else None,
            }
            plain_mat_blocks = [
                rendered
                for field_name in ("user_profile", "world_background", "character_profiles", "writing_style")
                if (rendered := character_cards.render_field(field_name, plain_selection).strip())
            ] if not snapshot else []
            plain_char_block = "\n\n".join(plain_mat_blocks)
            plain_history = [
                {**m, "source_ids": ["<history>"]}
                for m in _apply_plain_depth_injections(history_msgs, lore_result)
            ]
            if summary_for_assembly and summary_for_assembly["position"] == "depth":
                idx_d = max(0, len(plain_history) - int(summary_for_assembly["depth"]))
                plain_history.insert(
                    idx_d,
                    {
                        "role": summary_for_assembly["role"],
                        "content": summary_for_assembly["content"],
                        "source_ids": ["<summary>"],
                    },
                )
            sum_before = (
                [{"role": summary_for_assembly["role"], "content": summary_for_assembly["content"], "source_ids": ["<summary>"]}]
                if summary_for_assembly and summary_for_assembly["position"] == "before_char"
                else []
            )
            sum_after = (
                [{"role": summary_for_assembly["role"], "content": summary_for_assembly["content"], "source_ids": ["<summary>"]}]
                if summary_for_assembly and summary_for_assembly["position"] == "after_char"
                else []
            )
            lore_before_text = "\n\n".join(str(x) for x in lore_result.before_char if str(x).strip())
            lore_after_text = "\n\n".join(str(x) for x in lore_result.after_char if str(x).strip())
            raw_plain = (
                [{"role": "system", "content": store.SYSTEM_PROMPT}]
                + ([{"role": "system", "content": lore_before_text}] if lore_before_text else [])
                + sum_before
                + ([{"role": "system", "content": plain_char_block}] if plain_char_block else [])
                + ([{"role": "system", "content": lore_after_text}] if lore_after_text else [])
                + sum_after
                + plain_history
                + _classic_plain_guidance(runtime_guidance if (not continue_base_text or not caps.prefill) else ({"field": "turn_direction", "guidance": clean_instruction} if clean_instruction else None))
            )
            raw_plain = render_turn_macros(
                raw_plain,
                history=history_msgs,
                outlets=lore_result.outlets,
                chat_vars=working_chat_vars,
                global_vars=working_global_vars,
                vars_state_out=vars_state_out,
            )
            messages = [{"role": m["role"], "content": m["content"]} for m in raw_plain]
            if continue_base_text and caps.prefill:
                messages.append({"role": "assistant", "content": continue_base_text})
        tools_mode = "off"
        schemas = None
    else:
        if pipeline:
            pipeline.prefill = {}
        simulated = not caps.tools or bool(pipeline and pipeline.tools.get("mode") == "simulated")
        if not caps.tools:
            warnings.append("当前供应商不支持原生工具，使用文本工具协议提交回复")
        tool_summary_text = (
            (sum_inj["rendered"] if sum_inj["has_custom_template"] else sum_inj["raw"])
            if sum_inj["position"] == "history_top"
            else ""
        )
        content = tool_chat.context_content(prompt_rows, tool_summary_text, postprocess={"strip_tags": []})
        if pipeline:
            result = assemble(
                pipeline,
                [],
                seed,
                literal=True,
                runtime_guidance=runtime_guidance,
                protocol=PROTOCOL_TOOL_CONTEXT,
                lore_result=lore_result,
                summary_injection=summary_for_assembly,
            )
            messages = tool_chat.expand_messages(result.messages, content, simulated)
            messages = render_turn_macros(
                messages,
                history=prompt_rows,
                outlets=lore_result.outlets,
                chat_vars=working_chat_vars,
                global_vars=working_global_vars,
                vars_state_out=vars_state_out,
            )
            report = {"counts": result.counts(), "unknown": result.unknown, "stats": result.stats, "seed": seed}
        else:
            plain_selection = {
                "user": user_card,
                "participants": active_participants,
                "world_background": session_params.get("session_world_card") if isinstance(session_params.get("session_world_card"), dict) else None,
                "writing_style": session_params.get("session_style_card") if isinstance(session_params.get("session_style_card"), dict) else None,
            }
            plain_mat_blocks = [
                rendered
                for field_name in ("user_profile", "world_background", "character_profiles", "writing_style")
                if (rendered := character_cards.render_field(field_name, plain_selection).strip())
            ] if not snapshot else []
            plain_char_block = "\n\n".join(plain_mat_blocks)
            depth_msgs = [
                {"role": item.role, "content": item.content}
                for item in sorted(lore_result.depth_injections, key=lambda x: (-x.depth, x.order))
            ]
            sum_before = (
                [{"role": summary_for_assembly["role"], "content": summary_for_assembly["content"]}]
                if summary_for_assembly and summary_for_assembly["position"] == "before_char"
                else []
            )
            sum_after = (
                [{"role": summary_for_assembly["role"], "content": summary_for_assembly["content"]}]
                if summary_for_assembly and summary_for_assembly["position"] == "after_char"
                else []
            )
            lore_before_text = "\n\n".join(str(x) for x in lore_result.before_char if str(x).strip())
            lore_after_text = "\n\n".join(str(x) for x in lore_result.after_char if str(x).strip())
            messages = (
                [{"role": "system", "content": store.SYSTEM_PROMPT}]
                + ([{"role": "system", "content": lore_before_text}] if lore_before_text else [])
                + sum_before
                + ([{"role": "system", "content": plain_char_block}] if plain_char_block else [])
                + ([{"role": "system", "content": lore_after_text}] if lore_after_text else [])
                + sum_after
                + depth_msgs
                + tool_chat.context_messages(content, simulated)
                + tool_chat.plain_guidance(runtime_guidance)
            )
            messages.append(tool_chat.guide())
            if summary_for_assembly and summary_for_assembly["position"] == "depth":
                idx_d = max(0, len(messages) - int(summary_for_assembly["depth"]))
                # Never split a native assistant tool_call from its immediately following tool message.
                if 0 < idx_d < len(messages) and messages[idx_d].get("role") == "tool":
                    idx_d = max(0, idx_d - 1)
                messages.insert(
                    idx_d,
                    {"role": summary_for_assembly["role"], "content": summary_for_assembly["content"]},
                )
            messages = render_turn_macros(
                messages,
                history=prompt_rows,
                outlets=lore_result.outlets,
                chat_vars=working_chat_vars,
                global_vars=working_global_vars,
                vars_state_out=vars_state_out,
            )
        if not simulated:
            messages = tool_chat.ensure_tool_turns(messages)
        tools_mode = "simulated" if simulated else "native"
        schemas = None if simulated else tool_schemas(tool_chat.BINDINGS)

    post_prompt_vars = vars_state_out.get("chat_vars", working_chat_vars)
    post_global_vars = vars_state_out.get("global_vars", working_global_vars)
    if vars_state_out.get("mutations"):
        prompt_var_mutations.extend(vars_state_out["mutations"])
    global_vars_changed = any(m.get("scope") == "global" for m in prompt_var_mutations)

    if context.output_reserve:
        params["max_tokens"] = context.output_reserve
    estimate = budget(messages, schemas, context, params)
    if context.context_window and not context.output_reserve and not (isinstance(sampling, dict) and sampling.get("max_tokens") is not None):
        params["max_tokens"] = estimate["output_reserve"]
    report.update(
        context=estimate,
        chars=sum(len(message.get("content") or "") for message in messages),
        lorebook=lore_result.trace,
        variables={
            "initial": initial_chat_vars,
            "prompt_mutations": prompt_var_mutations,
            "reply_updates": [],
            "final": post_prompt_vars,
        },
    )
    if estimate["exceeds_limit"] and not preview:
        raise ProviderError("context_limit", "预计输入加预留输出超过上下文上限，请缩短历史、删除不需要的消息或调整上限")
    prep = TurnPreparation(session_id=session_id, turn=turn, log_id="", provider_row=provider_row,
                           api_key=api_key, model=session_row["model_name"] or "", messages=messages,
                           context_rows=rows, context_settings=context, seed=seed, assemble_report=report,
                           tools_mode=tools_mode, tools_schemas=schemas,
                           params=params, warnings=warnings, user_message_id=user_message_id,
                           preset_info=snapshot["info"] if snapshot and mode != "plain" else None,
                           guidance_meta=guidance_meta, postprocess=postprocess,
                           protocol=effective_protocol, stream=effective_stream, prefill_text=prefill_text,
                           lore_next_states=lore_result.next_states,
                           chat_vars=post_prompt_vars,
                           global_vars=post_global_vars,
                           global_vars_changed=global_vars_changed,
                           var_mutations=prompt_var_mutations,
                           continue_base_text=continue_base_text,
                           continue_target_id=continue_target_id,
                           continue_is_greeting=continue_is_greeting)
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
        final_content = "".join(prep.chunks)
        reasoning_text = "".join(prep.reasoning_chunks).strip()
        if prep.continue_is_greeting and prep.continue_target_id:
            await documents.revise(conn, prep.continue_target_id, final_content)
            message_id = prep.continue_target_id
        else:
            await conn.execute("UPDATE messages SET selected=0 WHERE reply_to_id=?", (prep.user_message_id,))
            session_row = await store.get_session(conn, prep.session_id)
            params = json.loads(session_row["params_json"] or "{}")
            user_row = await store.get_message(conn, prep.user_message_id)
            if user_row and invalidate_summary_for_turn(params, int(user_row["seq"]), reason="before_invalidation"):
                await conn.execute("UPDATE sessions SET params_json=? WHERE id=?", (json.dumps(params, ensure_ascii=False), prep.session_id))
            message = await store.insert_message(conn, session_id=prep.session_id, role="assistant", content=final_content,
                meta={"model": prep.model, "provider_id": prep.provider_row["id"], "provider_name": prep.provider_row["name"],
                      "status": "done", "latency_ms": fields["latency_ms"], "run_id": prep.run_id, "submit_call_id": prep.submit_call_id,
                      "protocol": prep.protocol,
                      **({"reasoning": reasoning_text} if reasoning_text else {}),
                      **({"newline_normalization": prep.newline_normalization} if prep.newline_normalization else {}),
                      **({"guidance": prep.guidance_meta} if prep.guidance_meta else {})},
                reply_to_id=prep.user_message_id, selected=True, commit=False)
            message_id = message["id"]
        if prep.run_id:
            await conn.execute("UPDATE chat_runs SET message_id=? WHERE id=?", (message_id, prep.run_id))
        if prep.lore_next_states is not None:
            await lorebooks.save_session_lore_states(conn, prep.session_id, prep.lore_next_states, commit=False)

        next_vars, reply_var_ops = extract_variable_updates(final_content, prep.chat_vars)
        if next_vars or prep.var_mutations or reply_var_ops:
            await var_service.set_chat_variables(conn, prep.session_id, next_vars, merge=False, commit=False)
            await var_service.save_message_snapshot(conn, prep.session_id, message_id, next_vars, commit=False)
        if prep.global_vars_changed:
            await save_global_macros(conn, prep.global_vars, commit=False)
        if isinstance(prep.assemble_report.get("variables"), dict):
            prep.assemble_report["variables"]["reply_updates"] = reply_var_ops
            prep.assemble_report["variables"]["final"] = next_vars

        await store.touch_session(conn, prep.session_id)
        # finish_log commits the reply, version selection, variables and run pointer together.
        resp_payload = {
            "message_id": message_id,
            **({"usage": usage} if usage else {}),
            **({"diagnostics": prep.response_diagnostics} if prep.response_diagnostics else {}),
        }
        await store.finish_log(
            conn,
            prep.log_id,
            **fields,
            response_json=json.dumps(resp_payload, ensure_ascii=False),
            assemble_report=json.dumps(prep.assemble_report, ensure_ascii=False),
        )
        prep.persisted_message_id = message_id
    return message_id


async def _classic_reply_turn(prep: TurnPreparation, provider, cancel) -> AsyncIterator[str]:
    rows = prep.context_rows
    yield sse("context_prepared", {
        "message_ids": [row["id"] for row in rows],
        "message_revisions": {row["id"]: row.get("document_revision", 0) for row in rows},
        "newline_normalization_version": NORMALIZATION_VERSION,
        "stripped_assistant_ui_tags": True,
        **({"postprocess": prep.postprocess} if prep.postprocess else {}),
        "summary": prep.context_settings.summary,
        "message_count": len(rows),
        "chars": sum(len(row.get("content") or "") for row in rows),
        "position": 0,
        "protocol": PROTOCOL_CLASSIC_CHAT,
    })

    text_parts: list[str] = []
    text_chars = 0
    reasoning_chars = 0
    provider_diag: dict = {}

    def _merge_diagnostics() -> dict:
        merged = dict(provider_diag)
        merged["text_chars"] = max(int(merged.get("text_chars") or 0), text_chars)
        merged["reasoning_chars"] = max(int(merged.get("reasoning_chars") or 0), reasoning_chars)
        merged["has_usage"] = bool(prep.usage) or bool(merged.get("has_usage"))
        return merged

    started = time.monotonic()
    yield sse("model_request", {
        "id": "classic_reply",
        "stage": "answer",
        "model": prep.model,
        "provider_id": prep.provider_row["id"],
        "provider_name": prep.provider_row["name"],
        "tools_mode": "off",
        "tool_choice": None,
        "message_count": len(prep.messages),
        "stream": prep.stream,
        "protocol": PROTOCOL_CLASSIC_CHAT,
    })

    if prep.continue_base_text:
        yield sse("reply_preview", {"text": prep.continue_base_text})
    elif prep.prefill_text:
        yield sse("reply_preview", {"text": prep.prefill_text})

    async for event in _call_provider_stream(
        provider,
        model=prep.model,
        messages=prep.messages,
        cancel=cancel,
        tools=None,
        tool_choice=None,
        params=prep.params,
        stream=prep.stream,
    ):
        if cancel.is_set():
            break
        if event.type == "reasoning" and event.text:
            reasoning_chars += len(event.text)
            prep.reasoning_chunks.append(event.text)
            yield sse("reasoning_preview", {"text": event.text})
        elif event.type == "text" and event.text:
            text_chars += len(event.text)
            text_parts.append(event.text)
            yield sse("reply_preview", {"text": event.text})
        elif event.type == "diagnostics" and event.diagnostics:
            provider_diag = dict(event.diagnostics)
            prep.response_diagnostics = _merge_diagnostics()
        elif event.type == "error":
            raise ProviderError(event.code, event.message, event.retryable)
        elif event.type == "usage" and event.usage:
            prep.usage = event.usage

    if cancel.is_set():
        await _persist(prep, "cancelled")
        yield sse("done", {"message_id": "", "cancelled": True})
        return

    stream_diag = _merge_diagnostics()
    prep.response_diagnostics = stream_diag
    yield sse("model_response", {
        "id": "classic_reply",
        "elapsed_ms": int((time.monotonic() - started) * 1000),
        "tool_names": [],
        "usage": prep.usage or {},
        "diagnostics": stream_diag,
    })

    raw_reply = "".join(text_parts)
    if prep.continue_base_text:
        combined = _merge_continuation(prep.continue_base_text, raw_reply)
    elif prep.prefill_text and raw_reply and not raw_reply.startswith(prep.prefill_text):
        combined = prep.prefill_text + raw_reply
    else:
        combined = raw_reply
    normalized = normalize_reply_newlines(combined)
    final_content = normalized.content
    if not final_content.strip():
        hint = "（模型仅输出了 %d 字思考过程，请提高 max_tokens 或重试）" % reasoning_chars if reasoning_chars else ""
        raise ProviderError("empty_reply", "模型返回了空回复%s，可以重试本轮" % hint, True)

    prep.newline_normalization = normalized.metadata()
    if cancel.is_set():
        await _persist(prep, "cancelled")
        yield sse("done", {"message_id": "", "cancelled": True})
        return

    prep.chunks = [final_content]
    reply_id = await _persist(prep, "done")
    yield sse("reply_committed", {"message_id": reply_id, "reused": False})
    if not prep.run_id:
        for piece in chunk_text(final_content, as_reply_chunk_size()):
            yield sse("delta", {"text": piece})
    if prep.usage:
        yield sse("usage", prep.usage)
    yield sse("done", {"message_id": reply_id, "cancelled": False})


async def _reply_turn(prep: TurnPreparation, provider, cancel) -> AsyncIterator[str]:
    if prep.protocol == PROTOCOL_CLASSIC_CHAT:
        async for frame in _classic_reply_turn(prep, provider, cancel):
            yield frame
        return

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
    reasoning_chars = 0
    tool_delta_count = 0
    tool_args_chars = 0
    provider_diag: dict = {}

    def _merge_diagnostics() -> dict:
        merged = dict(provider_diag)
        merged["text_chars"] = max(int(merged.get("text_chars") or 0), text_chars)
        merged["reasoning_chars"] = max(int(merged.get("reasoning_chars") or 0), reasoning_chars)
        merged["tool_delta_count"] = max(int(merged.get("tool_delta_count") or 0), tool_delta_count)
        merged["tool_args_chars"] = tool_args_chars
        merged["has_usage"] = bool(prep.usage) or bool(merged.get("has_usage"))
        return merged

    started = time.monotonic()
    yield sse("model_request", {"id": tool_chat.SUBMIT, "stage": "answer", "model": prep.model,
        "provider_id": prep.provider_row["id"], "provider_name": prep.provider_row["name"],
        "tools_mode": prep.tools_mode, "tool_choice": prep.tool_choice, "message_count": len(prep.messages),
        "stream": prep.stream})
    async for event in _call_provider_stream(
        provider,
        model=prep.model,
        messages=prep.messages,
        cancel=cancel,
        tools=prep.tools_schemas,
        tool_choice=prep.tool_choice,
        params=prep.params,
        stream=prep.stream,
    ):
        if cancel.is_set():
            break
        chunk = ""
        if event.type == "reasoning" and event.text:
            reasoning_chars += len(event.text)
            prep.reasoning_chunks.append(event.text)
            yield sse("reasoning_preview", {"text": event.text})
        elif event.type == "text":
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
    merged_tool_content = (
        _merge_continuation(prep.continue_base_text, args["content"])
        if prep.continue_base_text
        else args["content"]
    )
    normalized = normalize_reply_newlines(merged_tool_content)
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
                       "warnings": prep.warnings, "protocol": prep.protocol, "stream": prep.stream, "log_id": prep.log_id})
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


async def impersonate_turn(session_id: str, *, instruction: str = "") -> dict[str, Any]:
    """Draft the next user message in the active user persona's voice without writing history."""
    started = time.monotonic()
    clean_hint = (instruction or "").strip()
    async with dbsession.connected() as conn:
        session_row = await store.get_session(conn, session_id)
        if session_row is None:
            raise LookupError("session not found: %s" % session_id)
        provider_row = await store.get_provider(conn, session_row["provider_id"]) if session_row["provider_id"] else None
        if not provider_row:
            raise ProviderError("provider_missing", "请先为会话选择一个供应商")
        if not provider_row.get("enabled", 1):
            raise ProviderError("provider_disabled", "当前供应商已停用，请切换供应商")
        session_params = json.loads(session_row.get("params_json") or "{}")
        snapshot = frozen_presets.snapshot_of(session_row)
        context = ContextSettings.model_validate(session_params.get("context") or {})
        rows, context = await turn_history(conn, session_id, None, context, document_content=True)
        user_card, active_participants, _managed = session_characters.active_selection_for_turn(snapshot, session_params)
        user_name = str(user_card.get("name") or "用户") if isinstance(user_card, dict) else "用户"
        user_profile = str(user_card.get("content") or "") if isinstance(user_card, dict) else ""
        char_names = ", ".join(str(c.get("name") or "") for c in active_participants if c.get("name")) or "对方"
        impersonate_prefs = await load_preferences(conn)
    impersonate_sum = resolve_summary_injection(context, impersonate_prefs)

    try:
        api_key = crypto.decrypt(provider_row["api_key_enc"]) if provider_row.get("api_key_enc") else ""
    except Exception as exc:
        raise ProviderError("auth_error", "无法解密 provider key：%s" % exc) from exc

    system_prompt = (
        f"你现在需要代替用户「{user_name}」撰写下一条发给「{char_names}」的对话发言。\n"
        "严格遵循以下要求：\n"
        "1. 以用户本人的第一人称或当前故事的既定人称自然接续剧情与对话。\n"
        "2. 只输出用户即将发送的正文草稿本身，不要添加任何解释、引号包裹、前缀标签或元评论。\n"
        "3. 保持简洁自然，留出空间给对方角色回应。"
    )
    if user_profile.strip():
        system_prompt += f"\n\n【用户身份设定（{user_name}）】\n{user_profile.strip()}"

    messages: list[dict[str, str]] = [{"role": "system", "content": system_prompt}]
    if impersonate_sum["rendered"]:
        messages.append({"role": impersonate_sum["role"], "content": impersonate_sum["rendered"]})
    for row in rows[-16:]:
        clean_body = tool_chat.strip_assistant_ui_tags(row["content"]) if row["role"] == "assistant" else row["content"]
        if clean_body.strip():
            messages.append({"role": row["role"], "content": clean_body})

    prompt_tail = f"请以「{user_name}」的身份写出下一条回复草稿。"
    if clean_hint:
        prompt_tail += f"\n本轮方向提示：{clean_hint}"
    messages.append({"role": "user", "content": prompt_tail})

    params: dict[str, Any] = {}
    sampling = session_params.get("sampling")
    if isinstance(sampling, dict):
        for key in ("temperature", "top_p", "max_tokens"):
            if sampling.get(key) is not None:
                params[key] = sampling[key]
    params.setdefault("max_tokens", 1024)

    provider = _factory(provider_row, api_key)
    cancel_evt = asyncio.Event()
    text_parts: list[str] = []
    reasoning_parts: list[str] = []
    async for event in _call_provider_stream(
        provider,
        model=session_row["model_name"] or "",
        messages=messages,
        cancel=cancel_evt,
        tools=None,
        tool_choice=None,
        params=params,
        stream=False,
    ):
        if event.type == "text" and event.text:
            text_parts.append(event.text)
        elif event.type == "reasoning" and event.text:
            reasoning_parts.append(event.text)
        elif event.type == "error":
            raise ProviderError(event.code, event.message, event.retryable)

    draft = "".join(text_parts).strip()
    if not draft:
        raise ProviderError("empty_reply", "模型未生成代写草稿，请重试", True)
    return {
        "content": draft,
        "reasoning": "".join(reasoning_parts).strip() or None,
        "latency_ms": int((time.monotonic() - started) * 1000),
    }
