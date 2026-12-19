"""Pure-Python deterministic SillyTavern World Info / Lorebook evaluation engine.

Zero external dependencies (stdlib only). Supports ST World Info v2 and CCv2/CCv3
embedded ``character_book`` formats, recursive scanning, selective logic,
sticky/cooldown/delay state, inclusion group weighting, token budgeting, and
structured audit trails for the Inspector.
"""

from __future__ import annotations

import hashlib
import math
import random
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple

from .constants import ROLE_ASSISTANT, ROLE_SYSTEM, ROLE_USER

# -- SillyTavern position constants ----------------------------------------- #
POS_BEFORE_CHAR = 0
POS_AFTER_CHAR = 1
POS_AN_TOP = 2
POS_AN_BOTTOM = 3
POS_AT_DEPTH = 4
POS_EM_TOP = 5
POS_EM_BOTTOM = 6
POS_OUTLET = 7

_POSITION_STR_MAP = {
    "before_char": POS_BEFORE_CHAR,
    "after_char": POS_AFTER_CHAR,
    "an_top": POS_AN_TOP,
    "an_bottom": POS_AN_BOTTOM,
    "at_depth": POS_AT_DEPTH,
    "em_top": POS_EM_TOP,
    "em_bottom": POS_EM_BOTTOM,
    "outlet": POS_OUTLET,
}

# -- Selective logic constants ---------------------------------------------- #
LOGIC_AND_ANY = 0
LOGIC_NOT_ALL = 1
LOGIC_NOT_ANY = 2
LOGIC_AND_ALL = 3

_ROLE_INT_MAP = {
    0: ROLE_SYSTEM,
    1: ROLE_USER,
    2: ROLE_ASSISTANT,
}
_ROLE_STR_TO_INT = {
    ROLE_SYSTEM: 0,
    ROLE_USER: 1,
    ROLE_ASSISTANT: 2,
}

_REGEX_KEY_RE = re.compile(r"^/([\s\S]+)/([gimsuy]*)$")
_ASCII_WORD_RE = re.compile(r"[A-Za-z0-9_]")


def estimate_lore_tokens(text: str) -> int:
    """Conservative CJK/ASCII token estimate matching the app's budget heuristic."""
    if not text:
        return 0
    ascii_chars = sum(ord(ch) < 128 for ch in text)
    return math.ceil(ascii_chars / 3 + (len(text) - ascii_chars) * 1.5)


def _as_str_list(raw: Any) -> List[str]:
    if isinstance(raw, list):
        return [str(item).strip() for item in raw if isinstance(item, (str, int, float)) and str(item).strip()]
    if isinstance(raw, str) and raw.strip():
        return [part.strip() for part in raw.split(",") if part.strip()]
    return []


def _parse_position(entry: Dict[str, Any], ext: Dict[str, Any]) -> int:
    raw = entry.get("position")
    if raw is None:
        raw = ext.get("position")
    if isinstance(raw, int) and 0 <= raw <= 7:
        return raw
    if isinstance(raw, str):
        key = raw.strip().lower()
        if key in _POSITION_STR_MAP:
            return _POSITION_STR_MAP[key]
        if key.isdigit() and 0 <= int(key) <= 7:
            return int(key)
    return POS_BEFORE_CHAR


def _parse_role(entry: Dict[str, Any], ext: Dict[str, Any]) -> int:
    raw = entry.get("role")
    if raw is None:
        raw = ext.get("role")
    if isinstance(raw, int) and raw in _ROLE_INT_MAP:
        return raw
    if isinstance(raw, str):
        cleaned = raw.strip().lower()
        if cleaned in _ROLE_STR_TO_INT:
            return _ROLE_STR_TO_INT[cleaned]
        if cleaned.isdigit() and int(cleaned) in _ROLE_INT_MAP:
            return int(cleaned)
    return 0


def _opt_bool(val: Any) -> Optional[bool]:
    if val is None:
        return None
    return bool(val)


def _safe_int(val: Any, default: int) -> int:
    if val is None or isinstance(val, bool):
        return default
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


@dataclass
class LorebookConfig:
    scan_depth: int = 4
    token_budget: int = 2048
    recursive_scanning: bool = True
    max_recursion_steps: int = 3
    case_sensitive: bool = False
    match_whole_words: bool = False
    include_character_fields: bool = False

    def to_dict(self) -> Dict[str, Any]:
        return {
            "scan_depth": max(0, int(self.scan_depth)),
            "token_budget": max(0, int(self.token_budget)),
            "recursive_scanning": bool(self.recursive_scanning),
            "max_recursion_steps": max(0, min(int(self.max_recursion_steps), 10)),
            "case_sensitive": bool(self.case_sensitive),
            "match_whole_words": bool(self.match_whole_words),
            "include_character_fields": bool(self.include_character_fields),
        }

    @classmethod
    def from_dict(cls, raw: Optional[Dict[str, Any]]) -> "LorebookConfig":
        if not isinstance(raw, dict):
            return cls()
        return cls(
            scan_depth=max(0, _safe_int(raw.get("scan_depth"), 4)),
            token_budget=max(0, _safe_int(raw.get("token_budget"), 2048)),
            recursive_scanning=bool(raw.get("recursive_scanning", True)),
            max_recursion_steps=max(0, min(_safe_int(raw.get("max_recursion_steps"), 3), 10)),
            case_sensitive=bool(raw.get("case_sensitive", False)),
            match_whole_words=bool(raw.get("match_whole_words", False)),
            include_character_fields=bool(raw.get("include_character_fields", False)),
        )


@dataclass
class LoreEntry:
    id: str
    uid: int
    comment: str = ""
    content: str = ""
    keys: List[str] = field(default_factory=list)
    secondary_keys: List[str] = field(default_factory=list)
    enabled: bool = True
    constant: bool = False
    selective: bool = True
    selective_logic: int = LOGIC_AND_ANY
    case_sensitive: Optional[bool] = None
    match_whole_words: Optional[bool] = None
    use_regex: bool = False
    position: int = POS_BEFORE_CHAR
    depth: int = 4
    role: int = 0
    order: int = 100
    probability: int = 100
    use_probability: bool = True
    sticky: int = 0
    cooldown: int = 0
    delay: int = 0
    exclude_recursion: bool = False
    prevent_recursion: bool = False
    delay_until_recursion: int = 0
    group: str = ""
    group_weight: int = 100
    outlet_name: str = ""
    sort_order: int = 0

    def options_dict(self) -> Dict[str, Any]:
        return {
            "constant": bool(self.constant),
            "selective": bool(self.selective),
            "selective_logic": int(self.selective_logic),
            "case_sensitive": self.case_sensitive,
            "match_whole_words": self.match_whole_words,
            "use_regex": bool(self.use_regex),
            "position": int(self.position),
            "depth": max(0, int(self.depth)),
            "role": int(self.role),
            "order": int(self.order),
            "probability": max(0, min(100, int(self.probability))),
            "use_probability": bool(self.use_probability),
            "sticky": max(0, int(self.sticky)),
            "cooldown": max(0, int(self.cooldown)),
            "delay": max(0, int(self.delay)),
            "exclude_recursion": bool(self.exclude_recursion),
            "prevent_recursion": bool(self.prevent_recursion),
            "delay_until_recursion": max(0, int(self.delay_until_recursion)),
            "group": str(self.group or ""),
            "group_weight": max(1, int(self.group_weight or 100)),
            "outlet_name": str(self.outlet_name or ""),
        }

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "uid": self.uid,
            "comment": self.comment,
            "content": self.content,
            "keys": list(self.keys),
            "secondary_keys": list(self.secondary_keys),
            "enabled": bool(self.enabled),
            "sort_order": int(self.sort_order),
            **self.options_dict(),
        }

    @classmethod
    def from_dict(cls, raw: Dict[str, Any]) -> "LoreEntry":
        opts = raw.get("options") if isinstance(raw.get("options"), dict) else raw
        return cls(
            id=str(raw.get("id") or f"entry_{raw.get('uid', 0)}"),
            uid=_safe_int(raw.get("uid"), 0),
            comment=str(raw.get("comment") or ""),
            content=str(raw.get("content") or ""),
            keys=_as_str_list(raw.get("keys")),
            secondary_keys=_as_str_list(raw.get("secondary_keys")),
            enabled=bool(raw.get("enabled", True)),
            constant=bool(opts.get("constant", False)),
            selective=bool(opts.get("selective", True)),
            selective_logic=_safe_int(opts.get("selective_logic"), LOGIC_AND_ANY),
            case_sensitive=_opt_bool(opts.get("case_sensitive")),
            match_whole_words=_opt_bool(opts.get("match_whole_words")),
            use_regex=bool(opts.get("use_regex", False)),
            position=_safe_int(opts.get("position"), POS_BEFORE_CHAR),
            depth=max(0, _safe_int(opts.get("depth"), 4)),
            role=_safe_int(opts.get("role"), 0),
            order=_safe_int(opts.get("order"), 100),
            probability=max(0, min(100, _safe_int(opts.get("probability"), 100))),
            use_probability=bool(opts.get("use_probability", True)),
            sticky=max(0, _safe_int(opts.get("sticky"), 0)),
            cooldown=max(0, _safe_int(opts.get("cooldown"), 0)),
            delay=max(0, _safe_int(opts.get("delay"), 0)),
            exclude_recursion=bool(opts.get("exclude_recursion", False)),
            prevent_recursion=bool(opts.get("prevent_recursion", False)),
            delay_until_recursion=max(0, _safe_int(opts.get("delay_until_recursion"), 0)),
            group=str(opts.get("group") or ""),
            group_weight=max(1, _safe_int(opts.get("group_weight"), 100)),
            outlet_name=str(opts.get("outlet_name") or ""),
            sort_order=_safe_int(raw.get("sort_order"), 0),
        )


@dataclass
class Lorebook:
    id: str
    name: str
    description: str = ""
    config: LorebookConfig = field(default_factory=LorebookConfig)
    entries: List[LoreEntry] = field(default_factory=list)


@dataclass
class LoreEntryState:
    sticky_until_turn: int = 0
    cooldown_until_turn: int = 0


@dataclass(frozen=True)
class LoreDepthInjection:
    entry_id: str
    lorebook_name: str
    title: str
    role: str
    depth: int
    order: int
    content: str


@dataclass
class LoreEvaluationResult:
    before_char: List[str] = field(default_factory=list)
    after_char: List[str] = field(default_factory=list)
    depth_injections: List[LoreDepthInjection] = field(default_factory=list)
    outlets: Dict[str, List[str]] = field(default_factory=dict)
    next_states: Dict[str, LoreEntryState] = field(default_factory=dict)
    trace: Dict[str, Any] = field(default_factory=dict)

    @property
    def has_content(self) -> bool:
        return bool(self.before_char or self.after_char or self.depth_injections or self.outlets)


# --------------------------------------------------------------------------- #
# Import / Export: ST World Info v2 + CCv2/CCv3 embedded character_book
# --------------------------------------------------------------------------- #
def from_st_world_info(raw: Dict[str, Any], *, default_name: str = "导入世界书") -> Lorebook:
    """Parse either standalone SillyTavern World Info JSON or CCv2/CCv3 ``character_book``."""
    if not isinstance(raw, dict):
        raise ValueError("世界书必须是一个 JSON 对象")
    raw_entries = raw.get("entries")
    if isinstance(raw_entries, dict):
        iterable = list(raw_entries.values())
    elif isinstance(raw_entries, list):
        iterable = list(raw_entries)
    else:
        raise ValueError("世界书缺少 entries 字段")

    name = str(raw.get("name") or default_name).strip() or default_name
    description = str(raw.get("description") or "")
    config = LorebookConfig(
        scan_depth=max(0, _safe_int(raw.get("scan_depth"), 4)),
        token_budget=max(0, _safe_int(raw.get("token_budget"), 2048)),
        recursive_scanning=bool(raw.get("recursive_scanning", True)),
        max_recursion_steps=max(0, min(_safe_int(raw.get("max_recursion_steps"), 3), 10)),
        case_sensitive=bool(raw.get("case_sensitive", False)),
        match_whole_words=bool(raw.get("match_whole_words", False)),
    )

    entries: List[LoreEntry] = []
    for idx, item in enumerate(iterable):
        if not isinstance(item, dict):
            continue
        ext = item.get("extensions") if isinstance(item.get("extensions"), dict) else {}
        uid = _safe_int(item.get("uid", item.get("id")), idx)
        keys = _as_str_list(item.get("keys") if "keys" in item else item.get("key"))
        secondary = _as_str_list(
            item.get("secondary_keys") if "secondary_keys" in item else item.get("keysecondary")
        )
        if "disable" in item:
            enabled = not bool(item.get("disable"))
        elif "enabled" in item:
            enabled = bool(item.get("enabled"))
        else:
            enabled = True
        order_val = item.get("order")
        if order_val is None:
            order_val = item.get("insertion_order")
        if order_val is None:
            order_val = item.get("priority")
        if order_val is None:
            order_val = ext.get("order", 100)

        depth_val = item.get("depth") if item.get("depth") is not None else ext.get("depth", 4)
        prob_val = item.get("probability") if item.get("probability") is not None else ext.get("probability", 100)
        use_prob = item.get("useProbability") if "useProbability" in item else ext.get("useProbability", True)
        selective_logic = (
            item.get("selectiveLogic")
            if "selectiveLogic" in item
            else ext.get("selectiveLogic", LOGIC_AND_ANY)
        )
        delay_rec = (
            item.get("delayUntilRecursion")
            if "delayUntilRecursion" in item
            else ext.get("delay_until_recursion", 0)
        )
        if isinstance(delay_rec, bool):
            delay_rec = 1 if delay_rec else 0

        entries.append(
            LoreEntry(
                id=f"entry_{uid}_{idx}",
                uid=uid,
                comment=str(item.get("comment") or item.get("name") or f"条目 #{uid}").strip(),
                content=str(item.get("content") or ""),
                keys=keys,
                secondary_keys=secondary,
                enabled=enabled,
                constant=bool(item.get("constant", ext.get("constant", False))),
                selective=bool(item.get("selective", True)),
                selective_logic=_safe_int(selective_logic, LOGIC_AND_ANY),
                case_sensitive=_opt_bool(
                    item.get("caseSensitive") if "caseSensitive" in item else item.get("case_sensitive", ext.get("case_sensitive"))
                ),
                match_whole_words=_opt_bool(
                    item.get("matchWholeWords") if "matchWholeWords" in item else item.get("match_whole_words", ext.get("match_whole_words"))
                ),
                use_regex=bool(item.get("use_regex", ext.get("use_regex", False))),
                position=_parse_position(item, ext),
                depth=max(0, _safe_int(depth_val, 4)),
                role=_parse_role(item, ext),
                order=_safe_int(order_val, 100),
                probability=max(0, min(100, _safe_int(prob_val, 100))),
                use_probability=bool(use_prob),
                sticky=max(0, _safe_int(item.get("sticky", ext.get("sticky")), 0)),
                cooldown=max(0, _safe_int(item.get("cooldown", ext.get("cooldown")), 0)),
                delay=max(0, _safe_int(item.get("delay", ext.get("delay")), 0)),
                exclude_recursion=bool(item.get("excludeRecursion", ext.get("exclude_recursion", False))),
                prevent_recursion=bool(item.get("preventRecursion", ext.get("prevent_recursion", False))),
                delay_until_recursion=max(0, _safe_int(delay_rec, 0)),
                group=str(item.get("group") or ext.get("group") or ""),
                group_weight=max(1, _safe_int(item.get("groupWeight", ext.get("group_weight")), 100)),
                outlet_name=str(item.get("outletName") or ext.get("outlet_name") or ""),
                sort_order=idx + 1,
            )
        )

    return Lorebook(id="", name=name, description=description, config=config, entries=entries)


def to_st_world_info(lorebook: Lorebook) -> Dict[str, Any]:
    """Export a Lorebook to standard SillyTavern World Info JSON."""
    entries_dict: Dict[str, Any] = {}
    for idx, entry in enumerate(lorebook.entries):
        uid = entry.uid if entry.uid >= 0 else idx
        key_str = str(uid)
        while key_str in entries_dict:
            uid += 1
            key_str = str(uid)
        entries_dict[key_str] = {
            "uid": uid,
            "key": list(entry.keys),
            "keysecondary": list(entry.secondary_keys),
            "comment": entry.comment,
            "content": entry.content,
            "constant": bool(entry.constant),
            "selective": bool(entry.selective),
            "selectiveLogic": int(entry.selective_logic),
            "order": int(entry.order),
            "position": int(entry.position),
            "disable": not bool(entry.enabled),
            "excludeRecursion": bool(entry.exclude_recursion),
            "preventRecursion": bool(entry.prevent_recursion),
            "delayUntilRecursion": int(entry.delay_until_recursion) if entry.delay_until_recursion else False,
            "probability": int(entry.probability),
            "useProbability": bool(entry.use_probability),
            "depth": int(entry.depth),
            "role": int(entry.role),
            "group": entry.group,
            "groupWeight": int(entry.group_weight),
            "sticky": int(entry.sticky),
            "cooldown": int(entry.cooldown),
            "delay": int(entry.delay),
            "caseSensitive": entry.case_sensitive,
            "matchWholeWords": entry.match_whole_words,
            "use_regex": bool(entry.use_regex),
            "outletName": entry.outlet_name,
        }
    return {
        "name": lorebook.name,
        "description": lorebook.description,
        "scan_depth": lorebook.config.scan_depth,
        "token_budget": lorebook.config.token_budget,
        "recursive_scanning": lorebook.config.recursive_scanning,
        "max_recursion_steps": lorebook.config.max_recursion_steps,
        "entries": entries_dict,
    }


# --------------------------------------------------------------------------- #
# Matching & Deterministic Evaluation
# --------------------------------------------------------------------------- #
def _match_single_key(
    key: str,
    haystack: str,
    *,
    case_sensitive: bool,
    whole_words: bool,
    force_regex: bool,
) -> bool:
    if not key:
        return False
    m = _REGEX_KEY_RE.match(key)
    if m or force_regex:
        pattern = m.group(1) if m else key
        raw_flags = m.group(2) if m else ""
        flags = 0
        if "i" in raw_flags or (not m and not case_sensitive):
            flags |= re.IGNORECASE
        if "m" in raw_flags:
            flags |= re.MULTILINE
        if "s" in raw_flags:
            flags |= re.DOTALL
        try:
            return re.search(pattern, haystack, flags) is not None
        except re.error:
            return False

    if whole_words:
        escaped = re.escape(key)
        prefix = r"(?<![A-Za-z0-9_])" if _ASCII_WORD_RE.match(key[0]) else ""
        suffix = r"(?![A-Za-z0-9_])" if _ASCII_WORD_RE.match(key[-1]) else ""
        flags = 0 if case_sensitive else re.IGNORECASE
        return re.search(prefix + escaped + suffix, haystack, flags) is not None

    if case_sensitive:
        return key in haystack
    return key.lower() in haystack.lower()


_IDENTITY_MACRO_RE = re.compile(r"\{\{\s*(user|char)\s*\}\}", re.IGNORECASE)


def _expand_identity_macros(text: str, user_name: Optional[str], char_name: Optional[str]) -> str:
    if not text or "{{" not in text or (user_name is None and char_name is None):
        return text

    def _sub(match: re.Match[str]) -> str:
        key = match.group(1).lower()
        if key == "user" and user_name is not None:
            return user_name
        if key == "char" and char_name is not None:
            return char_name
        return match.group(0)

    return _IDENTITY_MACRO_RE.sub(_sub, text)


def _match_entry(
    entry: LoreEntry,
    haystack: str,
    book_cfg: LorebookConfig,
    *,
    user_name: Optional[str] = None,
    char_name: Optional[str] = None,
) -> Optional[str]:
    if not entry.keys:
        return None
    cs = book_cfg.case_sensitive if entry.case_sensitive is None else entry.case_sensitive
    ww = book_cfg.match_whole_words if entry.match_whole_words is None else entry.match_whole_words

    matched_primary: Optional[str] = None
    for raw_key in entry.keys:
        key = _expand_identity_macros(raw_key, user_name, char_name)
        if _match_single_key(key, haystack, case_sensitive=cs, whole_words=ww, force_regex=entry.use_regex):
            matched_primary = key
            break
    if matched_primary is None:
        return None

    if not entry.selective or not entry.secondary_keys:
        return matched_primary

    sec_hits = [
        _match_single_key(
            _expand_identity_macros(raw_key, user_name, char_name),
            haystack,
            case_sensitive=cs,
            whole_words=ww,
            force_regex=entry.use_regex,
        )
        for raw_key in entry.secondary_keys
    ]
    logic = entry.selective_logic
    if logic == LOGIC_AND_ANY:
        ok = any(sec_hits)
    elif logic == LOGIC_NOT_ALL:
        ok = not all(sec_hits)
    elif logic == LOGIC_NOT_ANY:
        ok = not any(sec_hits)
    elif logic == LOGIC_AND_ALL:
        ok = all(sec_hits)
    else:
        ok = any(sec_hits)
    return matched_primary if ok else None


@dataclass
class _Candidate:
    book: Lorebook
    entry: LoreEntry
    reason: str
    matched_key: str = ""
    recursion_step: int = 0


def _stable_rng(seed: int, salt: str) -> random.Random:
    digest = hashlib.sha256(f"{seed}:{salt}".encode("utf-8")).digest()
    return random.Random(int.from_bytes(digest[:8], "big"))


def evaluate_lorebooks(
    lorebooks: Sequence[Lorebook],
    history: Sequence[Dict[str, Any]],
    *,
    current_turn: int = 1,
    seed: int = 42,
    states: Optional[Dict[str, LoreEntryState]] = None,
    extra_scan_text: str = "",
    token_budget_override: Optional[int] = None,
    transform_content: Optional[Callable[[str], str]] = None,
    user_name: Optional[str] = None,
    char_name: Optional[str] = None,
) -> LoreEvaluationResult:
    """Evaluate one or more Lorebooks deterministically against recent chat history."""
    if not lorebooks:
        return LoreEvaluationResult(
            next_states=dict(states or {}),
            trace={
                "activated": [],
                "dropped_by_budget": [],
                "skipped_by_cooldown": [],
                "skipped_by_delay": [],
                "skipped_by_group": [],
                "skipped_by_probability": [],
                "tokens_used": 0,
                "token_budget": token_budget_override or 0,
                "recursion_steps_used": 0,
            },
        )

    prior_states = dict(states or {})
    effective_budget = (
        token_budget_override
        if token_budget_override is not None
        else max((b.config.token_budget for b in lorebooks), default=2048)
    )
    max_scan_depth = max((b.config.scan_depth for b in lorebooks), default=4)
    allow_recursion = any(b.config.recursive_scanning for b in lorebooks)
    max_rec_steps = max((b.config.max_recursion_steps for b in lorebooks if b.config.recursive_scanning), default=0)

    def _base_buffer_for_depth(depth: int) -> str:
        if depth <= 0:
            chunks: List[str] = []
        else:
            chunks = [str(m.get("content") or "") for m in list(history)[-depth:] if m.get("content")]
        if extra_scan_text.strip():
            chunks.append(extra_scan_text)
        return "\n\n".join(chunks)

    per_book_base = {b.id or b.name: _base_buffer_for_depth(b.config.scan_depth) for b in lorebooks}

    skipped_by_delay: List[Dict[str, Any]] = []
    skipped_by_cooldown: List[Dict[str, Any]] = []
    skipped_by_group: List[Dict[str, Any]] = []
    skipped_by_probability: List[Dict[str, Any]] = []

    activated_map: Dict[str, _Candidate] = {}
    eligible_keyword: List[Tuple[Lorebook, LoreEntry]] = []

    for book in lorebooks:
        for entry in book.entries:
            if not entry.enabled or not entry.content.strip():
                continue
            if entry.delay > 0 and current_turn < entry.delay:
                skipped_by_delay.append({
                    "entry_id": entry.id,
                    "lorebook": book.name,
                    "title": entry.comment,
                    "delay": entry.delay,
                })
                continue
            st = prior_states.get(entry.id)
            if st and st.sticky_until_turn >= current_turn:
                activated_map[entry.id] = _Candidate(book=book, entry=entry, reason="sticky")
                continue
            if st and st.cooldown_until_turn >= current_turn:
                skipped_by_cooldown.append({
                    "entry_id": entry.id,
                    "lorebook": book.name,
                    "title": entry.comment,
                    "cooldown_until_turn": st.cooldown_until_turn,
                })
                continue
            if entry.constant:
                activated_map[entry.id] = _Candidate(book=book, entry=entry, reason="constant")
                continue
            eligible_keyword.append((book, entry))

    # Step 0: initial keyword scan
    newly_activated: List[_Candidate] = list(activated_map.values())
    for book, entry in eligible_keyword:
        if entry.delay_until_recursion > 0:
            continue
        haystack = per_book_base.get(book.id or book.name, "")
        hit = _match_entry(entry, haystack, book.config, user_name=user_name, char_name=char_name)
        if hit is not None:
            cand = _Candidate(book=book, entry=entry, reason="keyword", matched_key=hit, recursion_step=0)
            activated_map[entry.id] = cand
            newly_activated.append(cand)

    # Recursive scanning steps
    rec_steps_used = 0
    if allow_recursion and max_rec_steps > 0:
        recursion_chunks: List[str] = [
            _expand_identity_macros(c.entry.content, user_name, char_name)
            for c in newly_activated
            if not c.entry.prevent_recursion and c.entry.content.strip()
        ]
        for step in range(1, max_rec_steps + 1):
            if not recursion_chunks:
                break
            rec_text = "\n\n".join(recursion_chunks)
            step_hits: List[_Candidate] = []
            for book, entry in eligible_keyword:
                if entry.id in activated_map:
                    continue
                if entry.exclude_recursion:
                    continue
                if entry.delay_until_recursion > step:
                    continue
                if not book.config.recursive_scanning or step > book.config.max_recursion_steps:
                    continue
                hit = _match_entry(entry, rec_text, book.config, user_name=user_name, char_name=char_name)
                if hit is not None:
                    cand = _Candidate(
                        book=book,
                        entry=entry,
                        reason="recursion",
                        matched_key=hit,
                        recursion_step=step,
                    )
                    activated_map[entry.id] = cand
                    step_hits.append(cand)
            if not step_hits:
                break
            rec_steps_used = step
            recursion_chunks = [
                _expand_identity_macros(c.entry.content, user_name, char_name)
                for c in step_hits
                if not c.entry.prevent_recursion and c.entry.content.strip()
            ]

    candidates = list(activated_map.values())

    # Inclusion group conflict resolution (mutually exclusive entries sharing a group name)
    grouped: Dict[str, List[_Candidate]] = {}
    ungrouped: List[_Candidate] = []
    for cand in candidates:
        g = cand.entry.group.strip()
        if g:
            grouped.setdefault(g, []).append(cand)
        else:
            ungrouped.append(cand)

    after_groups: List[_Candidate] = list(ungrouped)
    for group_name, members in sorted(grouped.items()):
        if len(members) == 1:
            after_groups.append(members[0])
            continue
        # Sticky or constant member wins immediately if sole one, else weighted draw
        rng = _stable_rng(seed, f"turn:{current_turn}:group:{group_name}")
        weights = [max(1, m.entry.group_weight) for m in members]
        winner = rng.choices(members, weights=weights, k=1)[0]
        after_groups.append(winner)
        for m in members:
            if m is not winner:
                skipped_by_group.append({
                    "entry_id": m.entry.id,
                    "lorebook": m.book.name,
                    "title": m.entry.comment,
                    "group": group_name,
                    "winner": winner.entry.comment,
                })

    # Probability filter (sticky entries bypass probability roll)
    after_prob: List[_Candidate] = []
    for cand in after_groups:
        if cand.reason == "sticky" or not cand.entry.use_probability or cand.entry.probability >= 100:
            after_prob.append(cand)
            continue
        if cand.entry.probability <= 0:
            skipped_by_probability.append({
                "entry_id": cand.entry.id,
                "lorebook": cand.book.name,
                "title": cand.entry.comment,
                "probability": cand.entry.probability,
            })
            continue
        rng = _stable_rng(seed, f"turn:{current_turn}:prob:{cand.entry.id}")
        roll = rng.randint(1, 100)
        if roll <= cand.entry.probability:
            after_prob.append(cand)
        else:
            skipped_by_probability.append({
                "entry_id": cand.entry.id,
                "lorebook": cand.book.name,
                "title": cand.entry.comment,
                "probability": cand.entry.probability,
                "roll": roll,
            })

    # Sort by priority (order descending, then sort_order ascending, then uid/id)
    after_prob.sort(key=lambda c: (-c.entry.order, c.entry.sort_order, c.entry.uid, c.entry.id))

    before_char: List[str] = []
    after_char: List[str] = []
    depth_injections: List[LoreDepthInjection] = []
    outlets: Dict[str, List[str]] = {}
    activated_trace: List[Dict[str, Any]] = []
    dropped_by_budget: List[Dict[str, Any]] = []
    next_states: Dict[str, LoreEntryState] = {
        k: LoreEntryState(v.sticky_until_turn, v.cooldown_until_turn)
        for k, v in prior_states.items()
        if v.sticky_until_turn >= current_turn or v.cooldown_until_turn >= current_turn
    }

    tokens_used = 0
    for cand in after_prob:
        body = _expand_identity_macros(cand.entry.content, user_name, char_name)
        if transform_content is not None:
            body = transform_content(body)
        if not body.strip():
            continue
        est = estimate_lore_tokens(body)
        if effective_budget > 0 and tokens_used + est > effective_budget:
            dropped_by_budget.append({
                "entry_id": cand.entry.id,
                "lorebook": cand.book.name,
                "title": cand.entry.comment,
                "tokens": est,
                "order": cand.entry.order,
                "reason": cand.reason,
            })
            continue
        tokens_used += est

        pos = cand.entry.position
        if pos in (POS_BEFORE_CHAR, POS_EM_TOP):
            before_char.append(body)
        elif pos == POS_AT_DEPTH:
            depth_injections.append(
                LoreDepthInjection(
                    entry_id=cand.entry.id,
                    lorebook_name=cand.book.name,
                    title=cand.entry.comment,
                    role=_ROLE_INT_MAP.get(cand.entry.role, ROLE_SYSTEM),
                    depth=cand.entry.depth,
                    order=cand.entry.order,
                    content=body,
                )
            )
        elif pos == POS_OUTLET and cand.entry.outlet_name.strip():
            outlets.setdefault(cand.entry.outlet_name.strip(), []).append(body)
        else:
            after_char.append(body)

        activated_trace.append({
            "entry_id": cand.entry.id,
            "lorebook_id": cand.book.id,
            "lorebook": cand.book.name,
            "title": cand.entry.comment,
            "reason": cand.reason,
            "matched_key": cand.matched_key,
            "recursion_step": cand.recursion_step,
            "position": pos,
            "depth": cand.entry.depth if pos == POS_AT_DEPTH else None,
            "order": cand.entry.order,
            "tokens": est,
            "outlet_name": cand.entry.outlet_name if pos == POS_OUTLET else "",
        })

        # Update sticky / cooldown persistence state
        if cand.entry.sticky > 0 or cand.entry.cooldown > 0:
            prev = prior_states.get(cand.entry.id)
            if cand.reason == "sticky" and prev is not None:
                sticky_until = prev.sticky_until_turn
            else:
                sticky_until = (current_turn + cand.entry.sticky) if cand.entry.sticky > 0 else 0
            cooldown_until = (
                (max(sticky_until, current_turn) + cand.entry.cooldown)
                if cand.entry.cooldown > 0
                else (prev.cooldown_until_turn if prev else 0)
            )
            next_states[cand.entry.id] = LoreEntryState(
                sticky_until_turn=sticky_until,
                cooldown_until_turn=cooldown_until,
            )

    return LoreEvaluationResult(
        before_char=before_char,
        after_char=after_char,
        depth_injections=depth_injections,
        outlets=outlets,
        next_states=next_states,
        trace={
            "activated": activated_trace,
            "dropped_by_budget": dropped_by_budget,
            "skipped_by_cooldown": skipped_by_cooldown,
            "skipped_by_delay": skipped_by_delay,
            "skipped_by_group": skipped_by_group,
            "skipped_by_probability": skipped_by_probability,
            "tokens_used": tokens_used,
            "token_budget": effective_budget,
            "scan_depth": max_scan_depth,
            "recursion_steps_used": rec_steps_used,
        },
    )
