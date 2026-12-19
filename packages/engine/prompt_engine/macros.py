r"""Macro evaluation: single pass, left to right, stateful across blocks.

Resolution order (CALIBRATION-M-1 D-7 裁定 c), fixed and not configurable:

    builtins (user/char/model/date/time/datetime/uuid/roll/random/setvar/...)
      -> pipeline.macros
      -> render-context vars
      -> unknown: keep verbatim, count it, never invent a value

State written by ``setvar`` lands on the *vars* level, so a later block can read it
back through either ``getvar`` or a bare ``{{name}}``.

Two deliberate behaviours:

* **No ``\{{`` escape** (D-8). In this corpus ``\{{`` is a Windows path separator
  immediately before a macro -- ``...\chapters\{{current_chapter_file}}`` -- so
  treating it as an escape would eat the separator *and* stop the expansion.
  PRESET-SPEC §3.1 dropped the rule; if escaping is ever needed it gets an
  explicit sentinel, not a backslash.
* **A bare macro only resolves without arguments.** ``{{foo bar}}`` stays unknown:
  silently dropping ``bar`` would be worse than showing the gap in the UI.
"""

from __future__ import annotations

import hashlib
import random
import re
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Dict, Iterable, List, Optional, Tuple

from .constants import DEFAULT_NOW, TURN_DYNAMIC_MACROS

MACRO_RE = re.compile(r"\{\{(.*?)\}\}", re.DOTALL)
DICE_RE = re.compile(r"^\s*(\d*)[dD](\d+)(?:([+-])(\d+))?\s*$")
_TRIM_SENTINEL = "\x00__TRIM__\x00"
_TRIM_RE = re.compile(r"[ \t\r\n]*" + re.escape(_TRIM_SENTINEL) + r"[ \t\r\n]*")
MAX_MACRO_DEPTH = 8
STAT_KEYS = ("roll", "random", "setvar", "getvar", "comment")
_WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


class MacroResolutionError(ValueError):
    pass


@dataclass(frozen=True)
class MacroTrace:
    """One evaluation, for the Composer's macro inspector (PRESET-SPEC §3.3)."""

    frag: str
    raw: str
    kind: str
    args: Tuple[str, ...]
    result: str
    offset: int

    def as_dict(self) -> Dict[str, Any]:
        return {
            "frag": self.frag,
            "raw": self.raw,
            "kind": self.kind,
            "args": list(self.args),
            "result": self.result,
            "offset": self.offset,
        }


class MacroEngine:
    """Stateful macro evaluator.

    State written by ``{{setvar}}`` in an early block is visible to a later
    block's ``{{getvar}}``; that is why assembly order is part of the contract and
    why a macro cannot be evaluated in isolation.
    """

    def __init__(
        self,
        rng: Optional[random.Random] = None,
        *,
        user: str = "User",
        char: str = "Assistant",
        chars: Optional[List[str]] = None,
        char_profiles: Optional[List[str]] = None,
        model: str = "",
        extra: Optional[Dict[str, str]] = None,
        macros: Optional[Dict[str, str]] = None,
        trace: bool = True,
        now: Optional[datetime] = None,
        strict: bool = False,
        passthrough: Optional[Iterable[str]] = None,
        preserve_turn_macros: bool = False,
        card_fields: Optional[Dict[str, str]] = None,
        turn_context: Optional[Dict[str, str]] = None,
        global_vars: Optional[Dict[str, str]] = None,
        original: str = "",
    ) -> None:
        self.rng = rng if rng is not None else random.Random()
        self.user = user
        self.char = char
        #: ordered cast; ``{{char}}`` is the first entry, ``{{char2}}`` the second …
        self.chars: List[str] = [str(item) for item in chars] if chars else ([char] if char else [])
        #: per-character setting text, index-aligned with ``chars``
        self.char_profiles: List[str] = [str(item or "") for item in (char_profiles or [])]
        while len(self.char_profiles) < len(self.chars):
            self.char_profiles.append("")
        self.model = model
        self.vars: Dict[str, str] = dict(extra or {})
        self.global_vars: Dict[str, str] = dict(global_vars or {})
        self.macros: Dict[str, str] = dict(macros or {})
        self.card_fields: Dict[str, str] = {str(k): str(v or "") for k, v in (card_fields or {}).items()}
        self.turn_context: Dict[str, str] = {str(k): str(v or "") for k, v in (turn_context or {}).items()}
        self.original: str = str(original or "")
        self.unknown: Dict[str, int] = {}
        # pre-seeded so the stats dict always has the same five keys in the same
        # order -- the reference renderer prints and compares it that way.
        self.stats: Dict[str, int] = {k: 0 for k in STAT_KEYS}
        self.traces: Optional[List[MacroTrace]] = [] if trace else None
        self.now = now or DEFAULT_NOW
        self.strict = strict
        self.preserve_turn_macros = preserve_turn_macros
        self.passthrough: set[str] = {str(item) for item in (passthrough or ()) if str(item)}

    # -- public ------------------------------------------------------------- #
    def render(self, text: str, frag: str = "", depth: int = 0, offset: int = 0) -> str:
        if depth > MAX_MACRO_DEPTH and "{{" in text and self.strict:
            raise MacroResolutionError("宏循环引用或嵌套超过 %d 层：%s" % (MAX_MACRO_DEPTH, text[:100]))
        if depth > MAX_MACRO_DEPTH or "{{" not in text:
            return text
        out: List[str] = []
        pos = 0
        for m in MACRO_RE.finditer(text):
            out.append(text[pos:m.start()])
            out.append(self._eval(m.group(1), depth, frag, offset + m.start()))
            pos = m.end()
        out.append(text[pos:])
        joined = "".join(out)
        if depth == 0 and _TRIM_SENTINEL in joined:
            joined = _TRIM_RE.sub("", joined)
        return joined

    # -- internals ---------------------------------------------------------- #
    def _bump(self, kind: str) -> None:
        self.stats[kind] = self.stats.get(kind, 0) + 1

    def _trace(self, frag: str, raw: str, kind: str, args: Any, result: str, offset: int) -> None:
        if self.traces is not None:
            self.traces.append(MacroTrace(frag, raw, kind, tuple(args), result, offset))

    def _eval(self, body: str, depth: int, frag: str, offset: int) -> str:
        raw = "{{" + body + "}}"
        stripped = body.strip()

        if stripped.startswith("//"):
            self._bump("comment")
            self._trace(frag, raw, "comment", (), "", offset)
            return ""

        head, sep, rest = stripped.partition("::")
        if sep:
            name = head.strip()
            args = rest.split("::")
        else:
            # space-separated form: {{roll 1999999}}, {{user}}
            parts = stripped.split()
            name = parts[0] if parts else ""
            args = parts[1:]

        if not args and (
            name in self.passthrough
            or (self.preserve_turn_macros and name in TURN_DYNAMIC_MACROS)
        ):
            self._trace(frag, raw, "runtime", (), raw, offset)
            return raw

        result, kind = self._dispatch(name, args, depth, frag=frag, offset=offset)
        if kind is None and not args and name:
            # bare macro: pipeline.macros -> vars, both re-rendered so a table entry
            # may itself contain macros ({"conversation_id": "{{uuid}}"})
            if name in self.macros:
                result, kind = self.render(self.macros[name], depth=depth + 1), "macro"
            elif name in self.vars:
                result, kind = self.render(self.vars[name], depth=depth + 1), "var"
        if kind is None:
            if self.strict:
                raise MacroResolutionError("未定义宏 %s" % raw)
            # unknown macro: keep it verbatim so the gap is visible in the UI
            self.unknown[raw] = self.unknown.get(raw, 0) + 1
            self._trace(frag, raw, "unknown", args, raw, offset)
            return raw
        if kind in ("user", "char", "model") and "{{" in result:
            result = self.render(result, depth=depth + 1)
        self._trace(frag, raw, kind, args, result, offset)
        return result

    def _dispatch(
        self, name: str, args: List[str], depth: int, *, frag: str = "", offset: int = 0
    ) -> Tuple[str, Optional[str]]:
        if name == "trim" and not args:
            return _TRIM_SENTINEL, "trim"

        if name == "newline" and not args:
            return "\n", "newline"

        if name == "original" and not args:
            return self.original, "original"

        if name == "roll":
            self._bump("roll")
            spec = " ".join(args).strip() if args else ""
            dice_match = DICE_RE.match(spec) if spec else None
            if dice_match:
                count = int(dice_match.group(1) or 1)
                sides = max(int(dice_match.group(2)), 1)
                count = max(1, min(count, 1000))
                total = sum(self.rng.randint(1, sides) for _ in range(count))
                if dice_match.group(3) and dice_match.group(4):
                    delta = int(dice_match.group(4))
                    total = total + delta if dice_match.group(3) == "+" else total - delta
                return str(total), "roll"
            try:
                n = int(args[0]) if args else 100
            except ValueError:
                n = 100
            return str(self.rng.randint(1, max(n, 1))), "roll"

        if name == "random":
            self._bump("random")
            if not args:
                return "", "random"
            return self.rng.choice(args), "random"

        if name == "pick":
            self._bump("random")
            if not args:
                return "", "pick"
            digest = hashlib.sha256(
                ("%s:%d:%s" % (frag, offset, "::".join(args))).encode("utf-8")
            ).digest()
            idx = int.from_bytes(digest[:4], "big") % len(args)
            return args[idx], "pick"

        if name == "setvar":
            self._bump("setvar")
            if len(args) < 2:
                return "", "setvar"
            key = args[0].strip()
            # nested macros inside the value are evaluated immediately
            self.vars[key] = self.render("::".join(args[1:]), depth=depth + 1)
            return "", "setvar"

        if name == "getvar":
            self._bump("getvar")
            key = args[0].strip() if args else ""
            return self.render(self.vars.get(key, ""), depth=depth + 1), "getvar"

        if name in ("setglobalvar", "getglobalvar", "addglobalvar", "subglobalvar"):
            self._bump(name)
            key = args[0].strip() if args else ""
            if name == "setglobalvar":
                if len(args) >= 2:
                    self.global_vars[key] = self.render("::".join(args[1:]), depth=depth + 1)
                return "", name
            if name == "getglobalvar":
                return self.render(self.global_vars.get(key, ""), depth=depth + 1), name
            raw_cur = self.global_vars.get(key, "0")
            raw_delta = self.render("::".join(args[1:]), depth=depth + 1) if len(args) >= 2 else "0"
            try:
                cur_num = float(raw_cur or 0)
                delta_num = float(raw_delta or 0)
                res_num = cur_num + delta_num if name == "addglobalvar" else cur_num - delta_num
                res_str = str(int(res_num)) if res_num.is_integer() else str(res_num)
            except ValueError:
                res_str = (raw_cur + raw_delta) if name == "addglobalvar" else raw_cur
            self.global_vars[key] = res_str
            return res_str, name

        if name in ("addvar", "subvar"):
            self._bump(name)
            key = args[0].strip() if args else ""
            raw_cur = self.vars.get(key, "0")
            raw_delta = self.render("::".join(args[1:]), depth=depth + 1) if len(args) >= 2 else "0"
            try:
                cur_num = float(raw_cur or 0)
                delta_num = float(raw_delta or 0)
                res_num = cur_num + delta_num if name == "addvar" else cur_num - delta_num
                res_str = str(int(res_num)) if res_num.is_integer() else str(res_num)
            except ValueError:
                res_str = (raw_cur + raw_delta) if name == "addvar" else raw_cur
            self.vars[key] = res_str
            return res_str, name

        if name == "incvar" or name == "decvar":
            self._bump(name)
            key = args[0].strip() if args else ""
            try:
                cur = int(self.vars.get(key, "0") or 0)
            except ValueError:
                cur = 0
            nxt = cur + 1 if name == "incvar" else cur - 1
            self.vars[key] = str(nxt)
            return self.vars[key], name

        if name == "delvar":
            self._bump("delvar")
            self.vars.pop(args[0].strip() if args else "", None)
            return "", "delvar"

        if name in TURN_DYNAMIC_MACROS and not args:
            return self.turn_context.get(name, ""), "runtime"

        if name in ("persona", "description", "personality", "scenario", "mesExamples", "charPrompt", "charInstruction") and not args:
            return self.card_fields.get(name, ""), "char"

        if name == "user":
            return self.user, "user"
        if name == "char":
            return (self.chars[0] if self.chars else self.char), "char"
        if name == "char_list":
            return "、".join(self.chars), "char"
        if name.startswith("char") and name[4:].isdigit():
            index = int(name[4:]) - 1
            # out of range resolves to "" -- same as any other empty macro, and it
            # keeps {{char9}} from silently meaning "the first character"
            return (self.chars[index] if 0 <= index < len(self.chars) else ""), "char"
        if name == "char_profile":
            return (self.char_profiles[0] if self.char_profiles else ""), "char"
        if name == "char_profiles":
            entries = [
                "【%s】\n%s" % (char, profile)
                for char, profile in zip(self.chars, self.char_profiles)
                if profile.strip()
            ]
            return "\n\n".join(entries), "char"
        if name.startswith("char") and name.endswith("_profile") and name[4:-8].isdigit():
            index = int(name[4:-8]) - 1
            return (self.char_profiles[index] if 0 <= index < len(self.char_profiles) else ""), "char"
        if name == "model":
            return self.model, "model"
        if name in ("date", "isodate"):
            return self.now.date().isoformat(), "date"
        if name == "time":
            return self.now.strftime("%H:%M"), "time"
        if name == "isotime":
            return self.now.strftime("%H:%M:%S"), "time"
        if name == "weekday":
            return _WEEKDAYS[self.now.weekday()], "date"
        if name == "datetime":
            return self.now.isoformat(), "datetime"
        if name == "uuid":
            # derived from the seeded rng so a fixed seed stays reproducible
            bits = self.rng.getrandbits(128)
            return str(uuid.UUID(int=bits, version=4)), "uuid"

        return "", None
