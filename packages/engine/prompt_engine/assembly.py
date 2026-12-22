"""Deterministic assembly.

``assemble_from_st`` is the M-1 entry point: SillyTavern preset JSON in,
assembly result out, byte-identical to ``reference/preset_render.py`` for a
fixed seed. The reference implementation is the behavioural baseline -- where the
spec and the reference disagree, the reference wins for now and the difference is
recorded in docs/CALIBRATION-M-1.md.

Invariants (PRESET-SPEC §2.1) enforced here:

* pure: same ``(preset, history, seed, vars)`` -> same bytes; one ``ctx.rng``
* no silent loss: every non-emitted block leaves a report row
* unknown macros survive verbatim and are counted

The 8-phase Pipeline algorithm (start / pre_history / history / post_history /
end / depth / merge / prefill) lives in M2. The ST path below is exactly phases
P3 (history) and P7 (merge), which is all a flat ``prompt_order`` can express.
"""

from __future__ import annotations

import random
import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Dict, Iterable, List, Optional, Sequence

from .constants import (
    ANCHOR_END,
    ANCHOR_POST_HISTORY,
    ANCHOR_PRE_HISTORY,
    ANCHOR_START,
    COLLAPSE_AUTO,
    COLLAPSE_NEVER,
    DEFAULT_CHAR_NAME,
    DEFAULT_NOW,
    DEFAULT_SEED_VARS,
    DEFAULT_USER_NAME,
    GUIDANCE_FIELDS,
    GUIDANCE_PLACEHOLDERS,
    HISTORY_BLOCK_ID,
    MODE_ANCHOR,
    MODE_DEPTH,
    PROTOCOL_CLASSIC_CHAT,
    PROTOCOL_TOOL_CONTEXT,
    ROLE_ASSISTANT,
    ROLE_SYSTEM,
    ROLE_USER,
    STATE_EMPTY,
    STATE_EMITTED,
    STATE_HISTORY,
    STATE_SKIPPED,
    TURN_DYNAMIC_MACROS,
)
from .lorebook import LoreEvaluationResult
from .macros import MacroEngine, MacroTrace, MacroResolutionError
from .shape import to_gemini, to_openai
from .spec import Layer, Pipeline
from .st_import import build_sequence
from .variables import apply_variable_macros, render_conditional_template


@dataclass
class Message:
    role: str
    content: str
    sources: List[str] = field(default_factory=list)
    layer_id: str = ""
    collapse: str = "system"
    source_ids: List[str] = field(default_factory=list)
    runtime_field: str = ""

    def as_dict(self) -> Dict[str, Any]:
        return {"role": self.role, "content": self.content, "sources": list(self.sources)}


@dataclass(frozen=True)
class BlockReport:
    """One row per block in ``prompt_order`` -- the anti-black-box ledger."""

    index: int
    identifier: str
    name: str
    role: str
    raw: int
    out: int
    state: str

    def as_dict(self) -> Dict[str, Any]:
        return {
            "index": self.index,
            "identifier": self.identifier,
            "name": self.name,
            "role": self.role,
            "raw": self.raw,
            "out": self.out,
            "state": self.state,
        }


@dataclass
class AssemblyResult:
    messages: List[Message]
    blocks: List[Message]
    report: List[BlockReport]
    stats: Dict[str, int]
    unknown: Dict[str, int]
    traces: List[MacroTrace]
    seed: Optional[int]
    rendered_fragments: Dict[str, str] = field(default_factory=dict)
    rendered_prefill: Optional[str] = None
    rendered_settings: Dict[str, Any] = field(default_factory=dict)

    # -- derived ------------------------------------------------------------ #
    def counts(self) -> Dict[str, int]:
        by_state: Dict[str, int] = {STATE_EMITTED: 0, STATE_SKIPPED: 0, STATE_EMPTY: 0, STATE_HISTORY: 0}
        for row in self.report:
            by_state[row.state] = by_state.get(row.state, 0) + 1
        return by_state

    def flat_text(self) -> str:
        """One paste-able system string; also how "system chars" is measured."""
        return "\n\n".join(
            "<!-- [%s | %s] -->\n%s"
            % (m.sources[0] if m.sources else "", m.role.upper(), m.content)
            for m in self.blocks
        )

    def payload(self, preset_name: str = "preset.json") -> Dict[str, Any]:
        """Exact JSON body the seed=42 baselines were hashed from."""
        return {
            "preset": preset_name,
            "seed": self.seed,
            "messages": [m.as_dict() for m in self.messages],
            "openai": to_openai(self.messages),
            "gemini": to_gemini(self.messages),
        }


def merge_system_blocks(messages: Sequence[Message]) -> List[Message]:
    """Fold every system message into one, at the position of the first one.

    Some OpenAI-compatible servers only read ``messages[0]`` as the system prompt;
    everything after it silently degrades to plain text. Merging trades positional
    weighting for compatibility, so it is opt-in (and on by default in the app).
    """
    # Runtime slots are ordering boundaries, expanded into atomic message groups later.
    if any(message.runtime_field for message in messages):
        result, segment = [], []
        for message in messages:
            if message.runtime_field:
                result.extend(merge_system_blocks(segment))
                result.append(message)
                segment = []
            else:
                segment.append(message)
        return result + merge_system_blocks(segment)
    indexes = [i for i, message in enumerate(messages) if message.role == ROLE_SYSTEM]
    if len(indexes) <= 1:
        return list(messages)

    texts = [messages[i].content for i in indexes if messages[i].content]
    sources = [src for i in indexes for src in messages[i].sources]
    merged = Message(
        ROLE_SYSTEM,
        "\n\n".join(texts),
        sources,
        messages[indexes[0]].layer_id,
        COLLAPSE_NEVER,
        [ident for i in indexes for ident in messages[i].source_ids],
    )
    out = [message for message in messages if message.role != ROLE_SYSTEM]
    out.insert(indexes[0], merged)
    return out


def merge_by_role(blocks: Sequence[Message], mergeable: Sequence[bool]) -> List[Message]:
    """Collapse adjacent same-role messages with ``\\n\\n``.

    ``mergeable`` is per-block: real conversation history never merges, or two
    genuine consecutive user turns would be fused into one.
    """
    merged: List[Message] = []
    flags: List[bool] = []
    for block, ok in zip(blocks, mergeable):
        if ok and merged and flags[-1] and merged[-1].role == block.role:
            merged[-1].content += "\n\n" + block.content
            merged[-1].sources.extend(block.sources)
        else:
            merged.append(Message(block.role, block.content, list(block.sources)))
            flags.append(ok)
    return merged


def assemble_from_st(
    preset_json: Dict[str, Any],
    history: Optional[Iterable[Dict[str, Any]]] = None,
    seed: Optional[int] = None,
    *,
    character_id: int = 100000,
    user_name: str = DEFAULT_USER_NAME,
    char_name: str = DEFAULT_CHAR_NAME,
    model: str = "",
    extra_vars: Optional[Dict[str, str]] = None,
    macros: Optional[Dict[str, str]] = None,
    trace: bool = True,
    now: Optional[datetime] = None,
) -> AssemblyResult:
    """Assemble a SillyTavern preset into a message array.

    ``history`` is inserted where the ``chatHistory`` block sits in
    ``prompt_order``; with an empty history the output is the pure preset render,
    which is what the golden baselines capture.

    ``extra_vars`` / ``macros`` start empty: an ST preset JSON has no vars field, so
    anything injected here is caller state, not preset state (D-7 裁定).
    """
    history = list(history or [])
    rng = random.Random(seed)
    engine = MacroEngine(
        rng,
        user=user_name,
        char=char_name,
        model=model,
        extra=dict(DEFAULT_SEED_VARS if extra_vars is None else extra_vars),
        macros=macros,
        trace=trace,
        now=now or DEFAULT_NOW,
    )

    blocks: List[Message] = []
    mergeable: List[bool] = []
    report: List[BlockReport] = []

    for index, (block, enabled) in enumerate(build_sequence(preset_json, character_id)):
        ident = block.get("identifier") or ""
        name = block.get("name") or ident
        role = block.get("role") or ROLE_SYSTEM
        raw = block.get("content") or ""

        if not enabled:
            report.append(BlockReport(index, ident, name, role, len(raw), 0, STATE_SKIPPED))
            continue

        if ident == HISTORY_BLOCK_ID:
            history_chars = sum(len(h.get("content") or "") for h in history)
            report.append(BlockReport(index, ident, name, role, len(raw), history_chars, STATE_HISTORY))
            for item in history:
                blocks.append(
                    Message(item.get("role") or ROLE_USER, item.get("content") or "", ["<history>"])
                )
                mergeable.append(False)
            continue

        out = engine.render(raw, frag=ident)
        if not out.strip():
            report.append(BlockReport(index, ident, name, role, len(raw), len(out), STATE_EMPTY))
            continue

        blocks.append(Message(role, out, [name]))
        mergeable.append(True)
        report.append(BlockReport(index, ident, name, role, len(raw), len(out), STATE_EMITTED))

    return AssemblyResult(
        messages=merge_by_role(blocks, mergeable),
        blocks=blocks,
        report=report,
        stats=dict(engine.stats),
        unknown=dict(engine.unknown),
        traces=list(engine.traces or []),
        seed=seed,
    )


# --------------------------------------------------------------------------- #
# Pipeline assembly -- the 8 phases (PRESET-SPEC §2, CALIBRATION §2)
# --------------------------------------------------------------------------- #
#: emission phases in order; `ordered` sits before history (see CALIBRATION §2)
PHASES = (ANCHOR_START, ANCHOR_PRE_HISTORY, "ordered", ANCHOR_POST_HISTORY, ANCHOR_END)


def _phase_of(layer: Layer, frag: Any = None) -> str:
    injection = (frag.injection if frag else None) or layer.injection
    if injection.mode == MODE_ANCHOR:
        return injection.anchor
    if injection.mode == MODE_DEPTH:
        return "depth"
    return "ordered"


def _merge_by_collapse(blocks: List[Message]) -> List[Message]:
    merged: List[Message] = []
    for block in blocks:
        previous = merged[-1] if merged else None
        can_merge = (
            previous is not None
            and previous.role == block.role
            and previous.collapse != COLLAPSE_NEVER
            and block.collapse != COLLAPSE_NEVER
            and (block.collapse != COLLAPSE_AUTO or previous.layer_id == block.layer_id)
        )
        if can_merge:
            previous.content += "\n\n" + block.content
            previous.sources.extend(block.sources)
            previous.source_ids.extend(block.source_ids)
        else:
            merged.append(
                Message(
                    role=block.role,
                    content=block.content,
                    sources=list(block.sources),
                    layer_id=block.layer_id,
                    collapse=block.collapse,
                    source_ids=list(block.source_ids),
                    runtime_field=block.runtime_field,
                )
            )
    return merged


_PLACEHOLDER_RE = re.compile(r"\{\{(draft|guidance)\}\}")


def format_guidance(template: str, field: str, guidance: str, draft: str = "") -> str:
    """Fill runtime placeholders in a guidance/revision layer, or append structured blocks."""
    if not template.strip():
        return ""
    values: Dict[str, str] = {"guidance": guidance}
    if field == "reply_revision":
        values["draft"] = draft
    seen: set[str] = set()

    def _replace(match: re.Match[str]) -> str:
        key = match.group(1)
        if key in values:
            seen.add(key)
            return values[key]
        return match.group(0)

    out = _PLACEHOLDER_RE.sub(_replace, template)
    if field == "reply_revision" and "draft" not in seen:
        out = "%s\n\n<original_draft>\n%s\n</original_draft>" % (out.rstrip(), draft)
    if "guidance" not in seen:
        tag = "revision_request" if field == "reply_revision" else "turn_direction"
        out = "%s\n\n<%s>\n%s\n</%s>" % (out.rstrip(), tag, guidance, tag)
    return out


def build_turn_context(history: Sequence[Dict[str, Any]]) -> Dict[str, str]:
    """Compute per-turn dynamic macro values from active conversation history."""
    last_user = ""
    last_char = ""
    last_msg = ""
    last_id = ""
    for idx, item in enumerate(history):
        role = str(item.get("role") or "")
        text = str(item.get("content") or "")
        if role == ROLE_USER:
            last_user = text
        elif role == ROLE_ASSISTANT:
            last_char = text
        if role in (ROLE_USER, ROLE_ASSISTANT):
            last_msg = text
            last_id = str(item.get("id") or idx)
    return {
        "lastUserMessage": last_user,
        "lastCharMessage": last_char,
        "lastMessage": last_msg,
        "lastMessageId": last_id,
        "idle_duration": "",
    }


_OUTLET_RE = re.compile(r"\{\{\s*outlet::([^}]+?)\s*\}\}")


def render_turn_macros(
    messages: Sequence[Dict[str, Any]],
    *,
    history: Sequence[Dict[str, Any]],
    now: Optional[datetime] = None,
    global_vars: Optional[Dict[str, Any]] = None,
    outlets: Optional[Dict[str, Sequence[str]]] = None,
    chat_vars: Optional[Dict[str, Any]] = None,
    vars_state_out: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Evaluate turn-time dynamic macros, safe conditional templates, and session variables."""
    turn_ctx = build_turn_context(history)
    token_re = re.compile(
        r"\{\{\s*(" + "|".join(re.escape(name) for name in sorted(TURN_DYNAMIC_MACROS)) + r")\s*\}\}"
    )
    outlet_map = {str(k).strip(): "\n\n".join(str(v) for v in vals if str(v).strip()) for k, vals in (outlets or {}).items()}
    cur_chat: Dict[str, Any] = dict(chat_vars or {})
    cur_global: Dict[str, Any] = dict(global_vars or {})
    mutations: List[Dict[str, Any]] = []

    def _sub(text: str) -> str:
        nonlocal cur_chat, cur_global
        if not text:
            return text
        out = text
        if "<%" in out:
            out = render_conditional_template(out, variables=cur_chat, global_vars=cur_global)
        if "{{" in out:
            out = token_re.sub(lambda m: turn_ctx.get(m.group(1), ""), out)
            if "outlet::" in out:
                out = _OUTLET_RE.sub(lambda m: outlet_map.get(m.group(1).strip(), ""), out)
            out, cur_chat, cur_global, step_muts = apply_variable_macros(
                out,
                chat_vars=cur_chat,
                global_vars=cur_global,
            )
            if step_muts:
                mutations.extend(step_muts)
        return out

    rendered: List[Dict[str, Any]] = []
    for msg in messages:
        if msg.get("role") == "tool" or "<history>" in (msg.get("source_ids") or ()):
            rendered.append(dict(msg))
            continue
        content = msg.get("content")
        if isinstance(content, str) and ("{{" in content or "<%" in content):
            rendered.append({**msg, "content": _sub(content)})
        else:
            rendered.append(dict(msg))
    if vars_state_out is not None:
        vars_state_out["chat_vars"] = cur_chat
        vars_state_out["global_vars"] = cur_global
        vars_state_out["mutations"] = mutations
    return rendered


def assemble(
    pipeline: Pipeline,
    history: Optional[Iterable[Dict[str, Any]]] = None,
    seed: Optional[int] = None,
    *,
    user_name: str = DEFAULT_USER_NAME,
    char_name: str = DEFAULT_CHAR_NAME,
    char_names: Optional[List[str]] = None,
    char_profiles: Optional[List[str]] = None,
    model: str = "",
    trace: bool = True,
    now: Optional[datetime] = None,
    literal: bool = False,
    strict: bool = False,
    render_prefill: bool = False,
    runtime_guidance: Optional[Dict[str, Any]] = None,
    protocol: Optional[str] = None,
    preserve_turn_macros: bool = False,
    card_fields: Optional[Dict[str, str]] = None,
    global_vars: Optional[Dict[str, str]] = None,
    lore_result: Optional[LoreEvaluationResult] = None,
    summary_injection: Optional[Dict[str, Any]] = None,
) -> AssemblyResult:
    """Assemble a Pipeline: start -> pre_history -> ordered -> history ->
    post_history -> end -> depth -> merge -> prefill.

    ``Layer`` supplies injection + collapse; ``Fragment.order`` supplies the
    emission order inside a phase (CALIBRATION D-10), so a semantic bucket can
    group interleaved blocks without reordering them.
    """
    history = list(history or [])
    effective_protocol = protocol or pipeline.protocol or PROTOCOL_TOOL_CONTEXT
    turn_ctx = build_turn_context(history) if not preserve_turn_macros else {}
    engine = None if literal else MacroEngine(
        random.Random(seed),
        user=user_name,
        char=char_name,
        chars=char_names or [char_name],
        char_profiles=char_profiles or [],
        model=model,
        extra=dict(pipeline.vars),
        macros=dict(pipeline.macros),
        trace=trace,
        now=now or DEFAULT_NOW,
        strict=strict,
        preserve_turn_macros=preserve_turn_macros,
        card_fields=card_fields,
        turn_context=turn_ctx,
        global_vars=global_vars,
    )

    buckets: Dict[str, List[Any]] = {phase: [] for phase in PHASES}
    buckets["depth"] = []
    has_active_context_slot = False
    char_frag_ids: set[str] = set()
    for layer in pipeline.layers:
        for frag in layer.fragments:
            field_name = frag.fill_field or layer.fill_field
            if field_name == "character_profiles":
                char_frag_ids.add(frag.id)
            if (
                field_name == "conversation_context"
                and frag.enabled
                and (layer.enabled or frag.locked)
            ):
                has_active_context_slot = True
            buckets.setdefault(_phase_of(layer, frag), []).append((frag.order, frag.id, layer, frag))

    blocks: List[Message] = []
    report: List[BlockReport] = []
    rendered: Dict[str, str] = {}

    def render_text(raw: str, identifier: str, name: str, passthrough: Sequence[str] = ()) -> str:
        try:
            if engine:
                engine.passthrough = set(passthrough)
                try:
                    out = engine.render(raw, frag=identifier)
                finally:
                    engine.passthrough = set()
            else:
                out = raw
            if strict:
                check = out
                allowed = set(passthrough) | (set(TURN_DYNAMIC_MACROS) if preserve_turn_macros else set())
                for token in allowed:
                    check = check.replace("{{%s}}" % token, "")
                if "{{" in check:
                    raise MacroResolutionError("仍有未展开或格式不完整的宏：%s" % check[check.index("{{"):][:100])
            return out
        except MacroResolutionError as exc:
            raise MacroResolutionError("%s [%s]：%s" % (name, identifier, exc)) from exc

    lore_before_text = "\n\n".join(lore_result.before_char) if (lore_result and lore_result.before_char) else ""
    lore_after_text = "\n\n".join(lore_result.after_char) if (lore_result and lore_result.after_char) else ""
    consumed_lore_before = False
    consumed_lore_after = False

    def render_fragment(layer: Layer, frag: Any) -> Optional[str]:
        nonlocal consumed_lore_before, consumed_lore_after
        field = frag.fill_field or layer.fill_field
        raw = frag.content or ""
        if not frag.enabled:
            report.append(BlockReport(frag.order, frag.id, frag.name, frag.role, len(raw), 0, STATE_SKIPPED))
            return None
        if not layer.enabled and not frag.locked:
            report.append(BlockReport(frag.order, frag.id, frag.name, frag.role, len(raw), 0, STATE_SKIPPED))
            return None
        if field == "world_info_before" and lore_before_text:
            consumed_lore_before = True
            combined_raw = (raw.rstrip() + "\n\n" + lore_before_text) if raw.strip() else lore_before_text
            rendered[frag.id] = combined_raw
            report.append(BlockReport(frag.order, frag.id, frag.name, frag.role, len(combined_raw), len(combined_raw), STATE_EMITTED))
            return combined_raw
        if field == "world_info_after" and lore_after_text:
            consumed_lore_after = True
            combined_raw = (raw.rstrip() + "\n\n" + lore_after_text) if raw.strip() else lore_after_text
            rendered[frag.id] = combined_raw
            report.append(BlockReport(frag.order, frag.id, frag.name, frag.role, len(combined_raw), len(combined_raw), STATE_EMITTED))
            return combined_raw
        out = render_text(raw, frag.id, frag.name, GUIDANCE_PLACEHOLDERS.get(field, ()))
        rendered[frag.id] = out
        if not out.strip():
            report.append(BlockReport(frag.order, frag.id, frag.name, frag.role, len(raw), len(out), STATE_EMPTY))
            return None
        if field in GUIDANCE_FIELDS:
            if runtime_guidance and runtime_guidance.get("preview"):
                sample_guidance = (
                    "（示例修改建议：保留首段描写，放慢结尾节奏）"
                    if field == "reply_revision"
                    else "（示例本轮指导：侧重环境描写，暂不揭露身份）"
                )
                sample_draft = "（示例待修改的原助手回复正文）" if field == "reply_revision" else ""
                formatted = format_guidance(out, field, sample_guidance, sample_draft)
                rendered[frag.id] = formatted
                report.append(BlockReport(frag.order, frag.id, frag.name, frag.role, len(raw), len(formatted), STATE_EMITTED))
                return formatted
            if not runtime_guidance or runtime_guidance.get("field") != field or not str(runtime_guidance.get("guidance") or "").strip():
                report.append(BlockReport(frag.order, frag.id, frag.name, frag.role, len(raw), 0, STATE_SKIPPED))
                return None
            formatted = format_guidance(
                out,
                field,
                str(runtime_guidance.get("guidance") or ""),
                str(runtime_guidance.get("draft") or ""),
            )
            rendered[frag.id] = formatted
            report.append(BlockReport(frag.order, frag.id, frag.name, frag.role, len(raw), len(formatted), STATE_EMITTED))
            return formatted
        report.append(BlockReport(frag.order, frag.id, frag.name, frag.role, len(raw), len(out), STATE_EMITTED))
        return out

    def _history_messages() -> List[Message]:
        return [
            Message(
                role=item.get("role") or ROLE_USER,
                content=item.get("content") or "",
                sources=["<history>"],
                layer_id="",
                collapse=COLLAPSE_NEVER,
                source_ids=["<history>"],
            )
            for item in history
        ]

    def emit_phase(phase: str) -> None:
        for _order, _fid, layer, frag in sorted(buckets.get(phase, []), key=lambda item: (item[0], item[1])):
            if emit_runtime(layer, frag, blocks):
                continue
            out = render_fragment(layer, frag)
            if out is not None:
                blocks.append(Message(frag.role, out, [frag.name], layer.id, frag.collapse or layer.collapse, [frag.id]))

    def emit_runtime(layer: Layer, frag: Any, destination: list, at: Optional[int] = None) -> bool:
        if (frag.fill_field or layer.fill_field) != "conversation_context":
            return False
        if not frag.enabled or (not layer.enabled and not frag.locked):
            report.append(BlockReport(frag.order, frag.id, frag.name, "tool", 0, 0, STATE_SKIPPED))
            return True
        rendered[frag.id] = ""
        report.append(BlockReport(frag.order, frag.id, frag.name, "tool", 0, 0, STATE_HISTORY))
        if effective_protocol == PROTOCOL_CLASSIC_CHAT:
            items = _history_messages()
            pos = len(destination) if at is None else at
            destination[pos:pos] = items
            return True
        message = Message("tool", "", [frag.name], layer.id, COLLAPSE_NEVER, [frag.id], "conversation_context")
        destination.insert(len(destination) if at is None else at, message)
        return True

    for phase in (ANCHOR_START, ANCHOR_PRE_HISTORY, "ordered"):
        emit_phase(phase)

    # Fallback injection when a preset has no explicit world_info_before/world_info_after slots.
    if lore_before_text and not consumed_lore_before:
        insert_at = next(
            (i for i, m in enumerate(blocks) if m.runtime_field == "conversation_context" or "<history>" in m.source_ids),
            len(blocks),
        )
        blocks.insert(insert_at, Message(ROLE_SYSTEM, lore_before_text, ["世界书（角色前）"], "", COLLAPSE_NEVER, ["<lore_before>"]))
    if lore_after_text and not consumed_lore_after:
        insert_at = next(
            (i for i, m in enumerate(blocks) if m.runtime_field == "conversation_context" or "<history>" in m.source_ids),
            len(blocks),
        )
        blocks.insert(insert_at, Message(ROLE_SYSTEM, lore_after_text, ["世界书（角色后）"], "", COLLAPSE_NEVER, ["<lore_after>"]))

    if isinstance(summary_injection, dict) and str(summary_injection.get("content") or "").strip():
        sum_pos = str(summary_injection.get("position") or "")
        sum_role = str(summary_injection.get("role") or ROLE_SYSTEM)
        sum_content = str(summary_injection.get("content") or "")
        if sum_pos == "before_char":
            first_char_idx = next(
                (i for i, m in enumerate(blocks) if any(sid in char_frag_ids for sid in m.source_ids)),
                None,
            )
            fallback_idx = next(
                (i for i, m in enumerate(blocks) if m.runtime_field == "conversation_context" or "<history>" in m.source_ids),
                len(blocks),
            )
            blocks.insert(
                first_char_idx if first_char_idx is not None else fallback_idx,
                Message(sum_role, sum_content, ["较早对话摘要"], "", COLLAPSE_NEVER, ["<summary>"]),
            )
        elif sum_pos == "after_char":
            last_char_idx = next(
                (i for i in range(len(blocks) - 1, -1, -1) if any(sid in char_frag_ids for sid in blocks[i].source_ids)),
                None,
            )
            fallback_idx = next(
                (i for i, m in enumerate(blocks) if m.runtime_field == "conversation_context" or "<history>" in m.source_ids),
                len(blocks),
            )
            blocks.insert(
                (last_char_idx + 1) if last_char_idx is not None else fallback_idx,
                Message(sum_role, sum_content, ["较早对话摘要"], "", COLLAPSE_NEVER, ["<summary>"]),
            )

    if not (effective_protocol == PROTOCOL_CLASSIC_CHAT and has_active_context_slot):
        blocks.extend(_history_messages())

    for phase in (ANCHOR_POST_HISTORY, ANCHOR_END):
        emit_phase(phase)

    messages = _merge_by_collapse(blocks)

    combined_depth_items: List[Any] = []
    for order_val, fid, layer, frag in buckets.get("depth", []):
        inj = frag.injection or layer.injection
        combined_depth_items.append((inj.order, order_val, fid, "fragment", (layer, frag)))
    if lore_result and lore_result.depth_injections:
        for idx, d_inj in enumerate(lore_result.depth_injections):
            combined_depth_items.append((d_inj.order, idx, f"lore:{d_inj.entry_id}", "lore", d_inj))
    if (
        isinstance(summary_injection, dict)
        and summary_injection.get("position") == "depth"
        and str(summary_injection.get("content") or "").strip()
    ):
        combined_depth_items.append((0, -1, "summary", "summary", summary_injection))

    combined_depth_items.sort(key=lambda item: (item[0], item[1], item[2]))
    for _inj_order, _order, _fid, item_kind, payload in combined_depth_items:
        if item_kind == "summary":
            sum_depth = max(0, int(payload.get("depth") or 0))
            sum_role = str(payload.get("role") or ROLE_SYSTEM)
            sum_content = str(payload.get("content") or "")
            at = max(0, len(messages) - sum_depth)
            messages.insert(
                at,
                Message(sum_role, sum_content, ["较早对话摘要"], "", COLLAPSE_NEVER, ["<summary>"]),
            )
            continue
        if item_kind == "lore":
            at = max(0, len(messages) - payload.depth)
            messages.insert(
                at,
                Message(
                    payload.role,
                    payload.content,
                    [f"世界书：{payload.title or payload.lorebook_name}"],
                    "",
                    COLLAPSE_NEVER,
                    [f"<lore:{payload.entry_id}>"],
                ),
            )
            continue
        layer, frag = payload
        injection = frag.injection or layer.injection
        if emit_runtime(layer, frag, messages, max(0, len(messages) - injection.depth)):
            continue
        out = render_fragment(layer, frag)
        if out is None:
            continue
        at = max(0, len(messages) - injection.depth)
        messages.insert(at, Message(frag.role, out, [frag.name], layer.id, frag.collapse or layer.collapse, [frag.id]))

    prefill = pipeline.prefill or {}
    rendered_prefill = None
    if prefill.get("enabled") and prefill.get("text"):
        rendered_prefill = render_text(str(prefill["text"]), "<prefill>", "助手预填充") if render_prefill else str(prefill["text"])
        messages.append(
            Message(ROLE_ASSISTANT, rendered_prefill, ["<prefill>"], "", COLLAPSE_NEVER, ["<prefill>"])
        )

    if (pipeline.system_mode or "keep") == "merge":
        messages = merge_system_blocks(messages)

    def render_value(value: Any, path: str) -> Any:
        if isinstance(value, str):
            return render_text(value, path, "预设配置")
        if isinstance(value, list):
            return [render_value(item, "%s[%d]" % (path, index)) for index, item in enumerate(value)]
        if isinstance(value, dict):
            return {key: render_value(item, "%s.%s" % (path, key)) for key, item in value.items()}
        return value

    settings = (
        {key: render_value(getattr(pipeline, key), key) for key in ("params", "tools", "postprocess", "requires", "export")}
        if (strict or (engine is not None and render_prefill))
        else {}
    )

    return AssemblyResult(
        messages=messages,
        blocks=blocks,
        report=report,
        stats=dict(engine.stats) if engine else {},
        unknown=dict(engine.unknown) if engine else {},
        traces=list(engine.traces or []) if engine else [],
        seed=seed,
        rendered_fragments=rendered,
        rendered_prefill=rendered_prefill,
        rendered_settings=settings,
    )
