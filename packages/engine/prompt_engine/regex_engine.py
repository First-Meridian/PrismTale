"""Pure-Python multi-scope SillyTavern-compatible Regex execution engine.

Zero external dependencies (stdlib only). Supports Global -> Preset -> Active
Character execution order, placement channels (1=user, 2=ai, 3=slash, 5=world_info,
6=reasoning), message depth bounds (``min_depth`` / ``max_depth``), macro
substitution in patterns (``substitute_regex`` 0/1/2), ``trim_strings``, and
JS-compatible replacement syntax (``$1``, ``$&``, ``$$``, ``{{match}}``).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Literal, Optional, Sequence

from .constants import (
    PLACEMENT_AI_OUTPUT,
    PLACEMENT_REASONING,
    PLACEMENT_USER_INPUT,
    PLACEMENT_WORLD_INFO,
    PLACEMENTS,
)

RegexChannel = Literal["prompt", "display", "persist"]

_WRAPPED_REGEX_RE = re.compile(r"^/([\s\S]*)/([gimsuy]*)$")
_JS_REPL_TOKEN_RE = re.compile(r"\$(\$|\&|`|'|\d{1,2}|<([^>]+)>)|\{\{match\}\}")
_MACRO_SUB_RE = re.compile(r"\{\{\s*(user|char)\s*\}\}", re.IGNORECASE)


def _safe_int_opt(val: Any) -> Optional[int]:
    if val is None or val == "" or isinstance(val, bool):
        return None
    try:
        return int(val)
    except (TypeError, ValueError):
        return None


def _clean_placements(raw: Any) -> List[int]:
    if not isinstance(raw, list):
        return [PLACEMENT_AI_OUTPUT]
    out: List[int] = []
    for item in raw:
        try:
            num = int(item)
        except (TypeError, ValueError):
            continue
        if num in PLACEMENTS and num not in out:
            out.append(num)
    return out or [PLACEMENT_AI_OUTPUT]


@dataclass
class RegexRule:
    id: str
    name: str
    find_regex: str
    replace_string: str = ""
    trim_strings: List[str] = field(default_factory=list)
    placement: List[int] = field(default_factory=lambda: [PLACEMENT_AI_OUTPUT])
    disabled: bool = False
    markdown_only: bool = False
    prompt_only: bool = False
    run_on_edit: bool = False
    substitute_regex: int = 0  # 0=none, 1=raw, 2=escaped
    min_depth: Optional[int] = None
    max_depth: Optional[int] = None
    sort_order: int = 0
    folder: str = ""
    owner_kind: str = "global"  # global | preset | character
    owner_id: Optional[str] = None

    def matches_channel(self, channel: RegexChannel) -> bool:
        if self.disabled or not self.find_regex:
            return False
        if channel == "prompt":
            if self.prompt_only:
                return True
            if self.markdown_only:
                return False
            return True
        if channel == "display":
            if self.markdown_only:
                return True
            if self.prompt_only:
                return False
            return True
        if channel == "persist":
            return not self.markdown_only and not self.prompt_only
        return False

    def matches_depth(self, depth: Optional[int]) -> bool:
        if depth is None:
            return True
        if self.min_depth is not None and depth < self.min_depth:
            return False
        if self.max_depth is not None and depth > self.max_depth:
            return False
        return True

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "find_regex": self.find_regex,
            "replace_string": self.replace_string,
            "trim_strings": list(self.trim_strings),
            "placement": list(self.placement),
            "disabled": bool(self.disabled),
            "markdown_only": bool(self.markdown_only),
            "prompt_only": bool(self.prompt_only),
            "run_on_edit": bool(self.run_on_edit),
            "substitute_regex": int(self.substitute_regex),
            "min_depth": self.min_depth,
            "max_depth": self.max_depth,
            "sort_order": int(self.sort_order),
            "folder": self.folder,
            "owner_kind": self.owner_kind,
            "owner_id": self.owner_id,
        }

    @classmethod
    def from_dict(cls, raw: Dict[str, Any]) -> "RegexRule":
        find = str(raw.get("find_regex") if "find_regex" in raw else (raw.get("find") or raw.get("findRegex") or raw.get("pattern") or ""))
        repl = str(
            raw.get("replace_string")
            if "replace_string" in raw
            else (
                raw.get("replace")
                if "replace" in raw
                else (raw.get("replaceString") if "replaceString" in raw else raw.get("replacement", ""))
            )
        )
        # Support legacy postprocess rule {scope: "prompt"|"display"|"both", enabled: bool}
        if "disabled" in raw:
            disabled = bool(raw["disabled"])
        elif "enabled" in raw:
            disabled = not bool(raw["enabled"])
        else:
            disabled = False

        if "markdown_only" in raw or "markdownOnly" in raw or "prompt_only" in raw or "promptOnly" in raw:
            md_only = bool(raw.get("markdown_only", raw.get("markdownOnly", False)))
            pr_only = bool(raw.get("prompt_only", raw.get("promptOnly", False)))
        else:
            scope = str(raw.get("scope") or "both").lower()
            md_only = scope == "display"
            pr_only = scope == "prompt"

        trims_raw = raw.get("trim_strings") if "trim_strings" in raw else raw.get("trimStrings", [])
        trims = [str(item) for item in trims_raw if isinstance(item, str) and item] if isinstance(trims_raw, list) else []

        sub_val = raw.get("substitute_regex", raw.get("substituteRegex", 0))
        try:
            sub_int = int(sub_val)
        except (TypeError, ValueError):
            sub_int = 0
        if sub_int not in (0, 1, 2):
            sub_int = 0

        return cls(
            id=str(raw.get("id") or ""),
            name=str(raw.get("name") or raw.get("scriptName") or "未命名正则").strip() or "未命名正则",
            find_regex=find,
            replace_string=repl,
            trim_strings=trims,
            placement=_clean_placements(raw.get("placement")),
            disabled=disabled,
            markdown_only=md_only,
            prompt_only=pr_only,
            run_on_edit=bool(raw.get("run_on_edit", raw.get("runOnEdit", False))),
            substitute_regex=sub_int,
            min_depth=_safe_int_opt(raw.get("min_depth", raw.get("minDepth"))),
            max_depth=_safe_int_opt(raw.get("max_depth", raw.get("maxDepth"))),
            sort_order=_safe_int_opt(raw.get("sort_order", raw.get("order"))) or 0,
            folder=str(raw.get("folder") or ""),
            owner_kind=str(raw.get("owner_kind") or "global"),
            owner_id=str(raw["owner_id"]) if raw.get("owner_id") else None,
        )


def from_st_regex_scripts(raw: Any, *, owner_kind: str = "global", owner_id: Optional[str] = None, folder: str = "") -> List[RegexRule]:
    """Import one ST regex script object or a list of ST regex scripts."""
    items: List[Dict[str, Any]]
    if isinstance(raw, list):
        items = [x for x in raw if isinstance(x, dict)]
    elif isinstance(raw, dict):
        if isinstance(raw.get("regex_scripts"), list):
            items = [x for x in raw["regex_scripts"] if isinstance(x, dict)]
        elif isinstance(raw.get("scripts"), list):
            items = [x for x in raw["scripts"] if isinstance(x, dict)]
        elif "findRegex" in raw or "find_regex" in raw or "find" in raw:
            items = [raw]
        else:
            raise ValueError("未找到有效的 SillyTavern 正则脚本字段（findRegex / regex_scripts）")
    else:
        raise ValueError("正则脚本必须是 JSON 对象或数组")

    rules: List[RegexRule] = []
    for idx, item in enumerate(items):
        rule = RegexRule.from_dict(item)
        rule.owner_kind = owner_kind
        rule.owner_id = owner_id
        if folder and not rule.folder:
            rule.folder = folder
        if not rule.sort_order:
            rule.sort_order = idx + 1
        if rule.find_regex:
            rules.append(rule)
    return rules


def to_st_regex_script(rule: RegexRule) -> Dict[str, Any]:
    """Export one RegexRule into standard SillyTavern Regex script JSON."""
    return {
        "id": rule.id,
        "scriptName": rule.name,
        "findRegex": rule.find_regex,
        "replaceString": rule.replace_string,
        "trimStrings": list(rule.trim_strings),
        "placement": list(rule.placement),
        "disabled": bool(rule.disabled),
        "markdownOnly": bool(rule.markdown_only),
        "promptOnly": bool(rule.prompt_only),
        "runOnEdit": bool(rule.run_on_edit),
        "substituteRegex": int(rule.substitute_regex),
        "minDepth": rule.min_depth,
        "maxDepth": rule.max_depth,
    }


def _substitute_pattern_macros(
    pattern: str,
    mode: int,
    *,
    user_name: str,
    char_name: str,
    extra_macros: Optional[Dict[str, str]] = None,
) -> str:
    if mode not in (1, 2) or "{{" not in pattern:
        return pattern

    def _lookup(name: str) -> str:
        low = name.lower()
        if low == "user":
            val = user_name
        elif low == "char":
            val = char_name
        elif extra_macros and name in extra_macros:
            val = str(extra_macros[name])
        else:
            return "{{" + name + "}}"
        return re.escape(val) if mode == 2 else val

    return _MACRO_SUB_RE.sub(lambda m: _lookup(m.group(1)), pattern)


def _compile_rule_regex(
    rule: RegexRule,
    *,
    user_name: str = "User",
    char_name: str = "Assistant",
    extra_macros: Optional[Dict[str, str]] = None,
) -> Optional[tuple[re.Pattern[str], bool]]:
    raw = rule.find_regex
    if not raw:
        return None
    m = _WRAPPED_REGEX_RE.match(raw)
    if m:
        pattern_body = m.group(1)
        raw_flags = m.group(2)
        is_global = "g" in raw_flags
    else:
        pattern_body = raw
        raw_flags = "gm"
        is_global = True

    pattern_body = _substitute_pattern_macros(
        pattern_body,
        rule.substitute_regex,
        user_name=user_name,
        char_name=char_name,
        extra_macros=extra_macros,
    )
    flags = 0
    if "i" in raw_flags:
        flags |= re.IGNORECASE
    if "m" in raw_flags:
        flags |= re.MULTILINE
    if "s" in raw_flags:
        flags |= re.DOTALL
    try:
        return re.compile(pattern_body, flags), is_global
    except re.error:
        return None


def _apply_js_replacement(match: re.Match[str], replace_str: str, trim_strings: Sequence[str], full_text: str) -> str:
    matched_text = match.group(0)
    trimmed_match = matched_text
    for needle in trim_strings:
        if needle:
            trimmed_match = trimmed_match.replace(needle, "")

    def _sub_token(tok: re.Match[str]) -> str:
        raw = tok.group(0)
        if raw == "{{match}}":
            return trimmed_match
        sym = tok.group(1)
        if sym == "$":
            return "$"
        if sym == "&":
            return matched_text
        if sym == "`":
            return full_text[:match.start()]
        if sym == "'":
            return full_text[match.end():]
        if tok.group(2):
            try:
                val = match.group(tok.group(2))
                return "" if val is None else val
            except IndexError:
                return raw
        if sym and sym.isdigit():
            idx = int(sym)
            if 1 <= idx <= len(match.groups()):
                val = match.group(idx)
                return "" if val is None else val
            return ""
        return raw

    return _JS_REPL_TOKEN_RE.sub(_sub_token, replace_str)


def apply_regex_rule(
    text: str,
    rule: RegexRule,
    *,
    user_name: str = "User",
    char_name: str = "Assistant",
    extra_macros: Optional[Dict[str, str]] = None,
) -> str:
    if not text or not rule.find_regex or rule.disabled:
        return text
    compiled = _compile_rule_regex(
        rule,
        user_name=user_name,
        char_name=char_name,
        extra_macros=extra_macros,
    )
    if compiled is None:
        return text
    pattern, is_global = compiled
    count = 0 if is_global else 1
    try:
        return pattern.sub(
            lambda m: _apply_js_replacement(m, rule.replace_string, rule.trim_strings, text),
            text,
            count=count,
        )
    except re.error:
        return text


def apply_regex_rules(
    text: str,
    rules: Sequence[RegexRule],
    *,
    placement: int = PLACEMENT_AI_OUTPUT,
    channel: RegexChannel = "prompt",
    depth: Optional[int] = None,
    user_name: str = "User",
    char_name: str = "Assistant",
    extra_macros: Optional[Dict[str, str]] = None,
) -> str:
    """Apply ordered regex rules matching placement, channel, and message depth."""
    if not text or not rules:
        return text
    current = text
    for rule in rules:
        if placement not in rule.placement:
            continue
        if not rule.matches_channel(channel):
            continue
        if not rule.matches_depth(depth):
            continue
        current = apply_regex_rule(
            current,
            rule,
            user_name=user_name,
            char_name=char_name,
            extra_macros=extra_macros,
        )
    return current


def apply_regex_to_history(
    rows: Sequence[Dict[str, Any]],
    rules: Sequence[RegexRule],
    *,
    channel: RegexChannel = "prompt",
    user_name: str = "User",
    char_name: str = "Assistant",
) -> List[Dict[str, Any]]:
    """Apply user/AI placement rules across history rows with accurate tail-relative depth."""
    if not rows or not rules:
        return [dict(r) for r in rows]
    total = len(rows)
    out: List[Dict[str, Any]] = []
    for idx, row in enumerate(rows):
        depth = total - 1 - idx
        role = str(row.get("role") or "")
        content = str(row.get("content") or "")
        if role == "user":
            placement = PLACEMENT_USER_INPUT
        elif role == "assistant":
            placement = PLACEMENT_AI_OUTPUT
        else:
            out.append(dict(row))
            continue
        updated = apply_regex_rules(
            content,
            rules,
            placement=placement,
            channel=channel,
            depth=depth,
            user_name=user_name,
            char_name=char_name,
        )
        out.append({**row, "content": updated})
    return out


__all__ = [
    "RegexRule",
    "RegexChannel",
    "PLACEMENT_USER_INPUT",
    "PLACEMENT_AI_OUTPUT",
    "PLACEMENT_WORLD_INFO",
    "PLACEMENT_REASONING",
    "from_st_regex_scripts",
    "to_st_regex_script",
    "apply_regex_rule",
    "apply_regex_rules",
    "apply_regex_to_history",
]
