"""A prepared context result and a single, terminal reply submission."""
from __future__ import annotations

import json
import re
from typing import Optional

from prompt_engine import format_guidance

from ..providers.base import ProviderError, ToolCall
from .tools import AS_REPLY, ToolBinding

CONTEXT = "conversation_context"
SUBMIT = "submit_reply"
CONTEXT_CALL_ID = "context_for_current_turn"
CONTEXT_REQUEST = "请使用已准备好的 conversation_context 工具结果处理本轮对话。"
REPLY_REQUEST = "请根据 conversation_context 中的本轮用户消息，调用 submit_reply 提交完整回复。"
BINDINGS = [ToolBinding(
    SUBMIT, "提交面向用户的完整回复，提交成功即完成本轮。",
    {"type": "object", "properties": {"content": {"type": "string", "minLength": 1}},
     "required": ["content"], "additionalProperties": False}, result_mode=AS_REPLY,
)]
GUIDE = (
    "conversation_context 工具结果包含本轮对话上下文，消息按对话顺序排列，role 表示发言者，content 是正文。\n"
    "结合其中的前文，按预设角色和语气回答末尾的用户消息。上下文已提供，无需调用读取工具。\n"
    "只调用一次 submit_reply(content)，将面向用户的完整答复（包括需要提出的追问）一次提交。"
    "提交成功即结束本轮，无需另外输出正文或完成语。\n"
    '如果本轮没有提供原生工具接口，使用文本工具协议：只输出一个 ```tool 代码块，'
    '块内 JSON 格式为 {"name":"submit_reply","args":{"content":"完整回复"}}。'
)
DIRECTION_GUIDE = (
    "以下是用户对本轮回复的额外指导（仅作用于本轮生成，并非对话台词正文）。\n"
    "请结合 conversation_context 中的上下文，在遵循预设设定的前提下自然落实该指导，不要在回复中复述或提及指导本身，并通过 submit_reply 提交完整回复正文。\n\n"
    "<turn_direction>\n{{guidance}}\n</turn_direction>"
)
REVISION_GUIDE = (
    "请结合 conversation_context 中的对话上下文，在下方原回复草稿的基础上，严格按照用户的修改意见重新撰写。\n"
    "未要求改动的部分请尽量保持原有的有效信息与文风连贯；输出将直接替换原回复，请通过 submit_reply 一次性提交完整的新版回复正文，"
    "不要只输出局部修改片段，也不要输出“好的，已修改”等解释说明。\n\n"
    "<original_draft>\n{{draft}}\n</original_draft>\n\n"
    "<revision_request>\n{{guidance}}\n</revision_request>"
)


DEFAULT_STRIP_TAGS = ("pose", "choices", "updatevariable", "update_variable")
_VALID_TAG_NAME = re.compile(r"^[a-zA-Z][a-zA-Z0-9_-]{0,49}$")
_INLINE_TICKS = re.compile(r"`+")
_LEADING_BLANK_LINES = re.compile(r"^(?:[ \t]*\r?\n)+")
_ST_REGEX_WRAPPER = re.compile(r"^/([\s\S]*)/([gimsuy]*)$")
_JS_REPL_TOKEN = re.compile(r"\$(\$|&|\d{1,2})")
_TAG_TOKEN_CACHE: dict[tuple[str, ...], re.Pattern[str]] = {}


def _tag_token_regex(tags: tuple[str, ...]) -> re.Pattern[str]:
    cached = _TAG_TOKEN_CACHE.get(tags)
    if cached is not None:
        return cached
    joined = "|".join(re.escape(tag) for tag in tags)
    compiled = re.compile(
        rf"(^ {{0,3}}(`{{3,}}|~{{3,}})[^\r\n]*(?:\r?\n|$))|(`+)|(<(/?)({joined})\s*>)",
        re.IGNORECASE | re.MULTILINE,
    )
    _TAG_TOKEN_CACHE[tags] = compiled
    return compiled


def normalize_strip_tags(postprocess: Optional[dict]) -> tuple[str, ...]:
    if not isinstance(postprocess, dict) or "strip_tags" not in postprocess:
        return DEFAULT_STRIP_TAGS
    raw_tags = postprocess.get("strip_tags")
    if not isinstance(raw_tags, list):
        return DEFAULT_STRIP_TAGS
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in raw_tags:
        tag = str(item or "").strip().strip("<>").strip()
        lower = tag.lower()
        if lower and lower not in seen and _VALID_TAG_NAME.match(lower):
            seen.add(lower)
            cleaned.append(lower)
    return tuple(cleaned)


def _js_replace_callback(replace_str: str):
    def _sub(match: re.Match[str]) -> str:
        if "$" not in replace_str:
            return replace_str

        def _expand(tok_match: re.Match[str]) -> str:
            tok = tok_match.group(1)
            if tok == "$":
                return "$"
            if tok == "&":
                return match.group(0)
            idx = int(tok)
            if 1 <= idx <= (match.re.groups or 0):
                val = match.group(idx)
                return "" if val is None else val
            return tok_match.group(0)

        return _JS_REPL_TOKEN.sub(_expand, replace_str)

    return _sub


def apply_postprocess_rules(
    text: str, postprocess: Optional[dict], *, target_scope: str = "prompt"
) -> str:
    if not text or not isinstance(postprocess, dict):
        return text
    rules = postprocess.get("rules")
    if not isinstance(rules, list) or not rules:
        return text

    allowed_scopes = ("prompt", "both") if target_scope == "prompt" else ("display", "both")
    current = text
    for rule in rules:
        if not isinstance(rule, dict) or not rule.get("enabled"):
            continue
        scope = str(rule.get("scope") or "both").lower()
        if scope not in allowed_scopes:
            continue
        raw_find = str(rule.get("find") or rule.get("pattern") or "")
        if not raw_find:
            continue
        replace_val = rule.get("replace") if "replace" in rule else rule.get("replacement")
        replace_str = str(replace_val or "")
        wrapped = _ST_REGEX_WRAPPER.match(raw_find)
        if wrapped:
            body, flag_str = wrapped.group(1), wrapped.group(2)
            flags = 0
            if "i" in flag_str:
                flags |= re.IGNORECASE
            if "m" in flag_str:
                flags |= re.MULTILINE
            if "s" in flag_str:
                flags |= re.DOTALL
            max_count = 0 if "g" in flag_str else 1
        else:
            body = raw_find
            flags = re.MULTILINE
            max_count = 0
        if not body:
            continue
        try:
            compiled = re.compile(body, flags)
            current = compiled.sub(_js_replace_callback(replace_str), current, count=max_count)
        except re.error:
            continue
    return current


def _escaped_at(text: str, index: int) -> bool:
    slashes = 0
    cursor = index
    while cursor > 0 and text[cursor - 1] == "\\":
        slashes += 1
        cursor -= 1
    return slashes % 2 == 1


def _strip_tags_outside_code(text: str, tags: tuple[str, ...]) -> str:
    if not text or not tags:
        return text
    lower_text = text.lower()
    if not any(tag in lower_text for tag in tags):
        return text

    token_re = _tag_token_regex(tags)
    intervals: list[tuple[int, int]] = []
    plain_start = 0
    opened: Optional[str] = None
    stripped_any = False
    pos = 0

    while True:
        match = token_re.search(text, pos)
        if not match:
            break
        if _escaped_at(text, match.start()):
            pos = match.end()
            continue
        fence = match.group(2)
        if fence:
            closing_re = re.compile(
                rf"^ {{0,3}}{re.escape(fence[0])}{{{len(fence)},}}[ \t]*(?:\r?\n|$)",
                re.MULTILINE,
            )
            closing = closing_re.search(text, match.end())
            pos = closing.end() if closing else len(text)
            continue
        ticks = match.group(3)
        if ticks:
            tick_pos = match.end()
            matched_end = None
            while True:
                closing_tick = _INLINE_TICKS.search(text, tick_pos)
                if not closing_tick:
                    break
                if len(closing_tick.group(0)) == len(ticks):
                    matched_end = closing_tick.end()
                    break
                tick_pos = closing_tick.end()
            pos = matched_end if matched_end is not None else match.end()
            continue

        closing_slash = bool(match.group(5))
        kind = match.group(6).lower()
        if not closing_slash and opened is None:
            intervals.append((plain_start, match.start()))
            opened = kind
            stripped_any = True
        elif closing_slash and opened == kind:
            opened = None
            plain_start = match.end()
        pos = match.end()

    if opened is None:
        intervals.append((plain_start, len(text)))
    else:
        stripped_any = True

    if not stripped_any:
        return text

    non_empty = [(start, end) for start, end in intervals if text[start:end].strip()]
    if not non_empty:
        return ""

    parts: list[str] = []
    for idx, (start, end) in enumerate(non_empty):
        piece = text[start:end]
        if idx == 0:
            if start > 0:
                piece = _LEADING_BLANK_LINES.sub("", piece)
        else:
            prev_piece = parts[-1]
            prev_core = prev_piece.rstrip(" \t\r\n")
            prev_ws = prev_piece[len(prev_core):]
            curr_lstrip = piece.lstrip(" \t\r\n")
            curr_ws = piece[: len(piece) - len(curr_lstrip)]
            between_ws = "".join(
                text[s:e]
                for s, e in intervals
                if s >= non_empty[idx - 1][1] and e <= start
            )
            combined_ws = prev_ws + between_ws + curr_ws
            line_breaks = combined_ws.count("\n")
            if line_breaks >= 2:
                parts[-1] = prev_core + "\n\n"
                piece = curr_lstrip
            elif line_breaks == 1:
                parts[-1] = prev_core + "\n"
                piece = curr_lstrip
        if idx == len(non_empty) - 1 and end < len(text):
            piece = piece.rstrip(" \t\r\n")
        parts.append(piece)

    return "".join(parts)


def strip_assistant_ui_tags(text: str, *, postprocess: Optional[dict] = None) -> str:
    """Strip configured UI tags outside Markdown code, then apply prompt-scope regex rules."""
    if not text:
        return text
    tags = normalize_strip_tags(postprocess)
    cleaned = _strip_tags_outside_code(text, tags)
    cleaned = apply_postprocess_rules(cleaned, postprocess, target_scope="prompt")
    if cleaned != text and not cleaned.strip():
        return ""
    return cleaned


def context_content(rows: list, summary: str = "", *, postprocess: Optional[dict] = None) -> str:
    messages = []
    for row in rows:
        raw_content = row["content"]
        content = strip_assistant_ui_tags(raw_content, postprocess=postprocess) if row["role"] == "assistant" else raw_content
        message = {"role": row["role"], "content": content}
        if row.get("id"):
            message = {"id": row["id"], **message}
        if row.get("reply_to_id"):
            message["reply_to"] = row["reply_to_id"]
        messages.append(message)
    return json.dumps({**({"summary": summary} if summary else {}), "messages": messages},
                      ensure_ascii=False, separators=(",", ":"))


def context_messages(content: str, simulated: bool) -> list[dict]:
    if simulated:
        return [{"role": "assistant", "content": '```tool\n{"name":"conversation_context","args":{}}\n```'},
                {"role": "user", "content": "conversation_context 工具结果\n" + content}]
    return [{"role": "assistant", "content": "", "tool_calls": [
                {"id": CONTEXT_CALL_ID, "type": "function",
                 "function": {"name": CONTEXT, "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": CONTEXT_CALL_ID, "content": content}]


def ensure_tool_turns(messages: list[dict]) -> list[dict]:
    """Keep native function turns valid for strict OpenAI-compatible gateways.

    Some gateways (including Gemini) require calls to follow user/tool turns.
    These protocol messages carry no conversation data and never enter history.
    """
    with_sources = any("source_ids" in message for message in messages)

    def anchor(content: str) -> dict:
        return {"role": "user", "content": content,
                **({"sources": ["工具协议衔接"], "source_ids": ["<tool_protocol>"]} if with_sources else {})}

    result = []
    for message in messages:
        if message.get("role") == "assistant" and message.get("tool_calls"):
            if not result or result[-1].get("role") not in ("user", "tool"):
                result.append(anchor(CONTEXT_REQUEST))
        result.append(message)

    # System prompts become a top-level field on Gemini. A trailing assistant
    # example would otherwise make the model's submit_reply another model turn.
    last_turn = next((index for index in range(len(result) - 1, -1, -1)
                      if result[index].get("role") not in ("system", "developer")), None)
    if last_turn is not None and result[last_turn].get("role") == "assistant":
        result.insert(last_turn + 1, anchor(REPLY_REQUEST))
    return result


def expand_messages(messages: list, content: str, simulated: bool = False, *, sources: bool = False) -> list[dict]:
    output = []
    slots = 0
    for message in messages:
        if message.runtime_field == CONTEXT:
            slots += 1
            items = context_messages(content, simulated)
        else:
            items = [{"role": message.role, "content": message.content}]
        if sources:
            items = [{**item, "sources": message.sources, "source_ids": message.source_ids} for item in items]
        output.extend(items)
    if slots != 1:
        raise ProviderError("context_slot", "预设必须包含一个启用的对话上下文层")
    return output


def guide() -> dict:
    """Default only for conversations without a preset."""
    return {"role": "system", "content": GUIDE}


def plain_guidance(runtime_guidance: Optional[dict]) -> list[dict]:
    """Transient guidance message for conversations without an active preset."""
    if not runtime_guidance:
        return []
    field = str(runtime_guidance.get("field") or "")
    guidance = str(runtime_guidance.get("guidance") or "").strip()
    if field not in ("turn_direction", "reply_revision") or not guidance:
        return []
    template = REVISION_GUIDE if field == "reply_revision" else DIRECTION_GUIDE
    content = format_guidance(template, field, guidance, str(runtime_guidance.get("draft") or ""))
    return [{"role": "user", "content": content}] if content.strip() else []


def _diag_summary(diagnostics: Optional[dict]) -> str:
    if not isinstance(diagnostics, dict) or not diagnostics:
        return ""
    parts: list[str] = []
    reasons = [str(item) for item in (diagnostics.get("finish_reasons") or []) if item]
    if "finish_reasons" in diagnostics:
        parts.append("finish_reason=%s" % (",".join(reasons) if reasons else "无"))
    if "chunk_count" in diagnostics:
        parts.append("chunks=%d" % int(diagnostics.get("chunk_count") or 0))
    reasoning_chars = int(diagnostics.get("reasoning_chars") or 0)
    if reasoning_chars:
        parts.append("reasoning=%d字" % reasoning_chars)
    text_chars = int(diagnostics.get("text_chars") or 0)
    if text_chars:
        parts.append("text=%d字" % text_chars)
    tool_deltas = int(diagnostics.get("tool_delta_count") or 0)
    if tool_deltas:
        parts.append("tool_deltas=%d" % tool_deltas)
    if "saw_done" in diagnostics and not diagnostics.get("saw_done"):
        parts.append("saw_done=否")
    if "has_usage" in diagnostics:
        parts.append("usage=%s" % ("有" if diagnostics.get("has_usage") else "无"))
    return "，".join(parts)


def validated_reply(
    calls: list[ToolCall],
    text: str,
    simulated: bool,
    *,
    diagnostics: Optional[dict] = None,
) -> tuple[ToolCall, dict]:
    if simulated:
        block = text.strip()
        calls = []
        if block.startswith("```tool") and block.endswith("```"):
            try:
                obj = json.loads(block[len("```tool"):-3])
            except ValueError:
                obj = None
            if isinstance(obj, dict) and obj.keys() == {"name", "args"}:
                calls = [ToolCall("", obj["name"], json.dumps(obj["args"], ensure_ascii=False))]
    summary = _diag_summary(diagnostics)
    if len(calls) != 1 or calls[0].name != SUBMIT:
        if calls:
            actual = ", ".join(call.name or "<empty>" for call in calls)
            extra = "，%s" % summary if summary else ""
            raise ProviderError(
                "reply_protocol",
                "模型需要单独调用 submit_reply 提交完整回复（实际调用：%s%s），可以重试本轮" % (actual, extra),
                True,
            )
        if isinstance(diagnostics, dict) and diagnostics:
            text_chars = int(diagnostics.get("text_chars") or 0)
            reasoning_chars = int(diagnostics.get("reasoning_chars") or 0)
            tool_deltas = int(diagnostics.get("tool_delta_count") or 0)
            reasons = [str(item).lower() for item in (diagnostics.get("finish_reasons") or []) if item]
            malformed = any("malformed" in item or "function_call" in item for item in reasons)
            suffix = "（%s）" % summary if summary else ""
            if malformed or tool_deltas > 0:
                msg = "模型工具调用不完整或格式异常，未成功提交 submit_reply%s，可以重试本轮" % suffix
            elif text_chars > 0:
                msg = "模型直接输出了 %d 字文本而未调用 submit_reply%s，可以重试本轮" % (text_chars, suffix)
            elif reasoning_chars > 0:
                msg = "模型仅返回了 %d 字思考内容但未调用 submit_reply%s，可以重试本轮" % (reasoning_chars, suffix)
            else:
                msg = "上游返回空响应，未调用 submit_reply%s，可以重试本轮" % suffix
            raise ProviderError("reply_protocol", msg, True)
        raise ProviderError("reply_protocol", "模型需要单独调用 submit_reply 提交完整回复，可以重试本轮", True)
    call = calls[0]
    try:
        args = json.loads(call.arguments)
        if not isinstance(args, dict) or args.keys() != {"content"} or not isinstance(args["content"], str) or not args["content"].strip():
            raise ValueError()
        args["content"].encode("utf-8")
    except (ValueError, TypeError, UnicodeError) as exc:
        suffix = "（%s）" % summary if summary else ""
        raise ProviderError("reply_protocol", "submit_reply 需要完整的非空正文 content%s" % suffix, True) from exc
    return ToolCall(call.id or "call_submit_reply", SUBMIT, call.arguments), args
