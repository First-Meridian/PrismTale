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

import random
import re
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Dict, Iterable, List, Optional, Tuple

from .constants import DEFAULT_NOW

MACRO_RE = re.compile(r"\{\{(.*?)\}\}", re.DOTALL)
MAX_MACRO_DEPTH = 8
STAT_KEYS = ("roll", "random", "setvar", "getvar", "comment")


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
        self.macros: Dict[str, str] = dict(macros or {})
        self.unknown: Dict[str, int] = {}
        # pre-seeded so the stats dict always has the same five keys in the same
        # order -- the reference renderer prints and compares it that way.
        self.stats: Dict[str, int] = {k: 0 for k in STAT_KEYS}
        self.traces: Optional[List[MacroTrace]] = [] if trace else None
        self.now = now or DEFAULT_NOW
        self.strict = strict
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
        return "".join(out)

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

        if not args and name in self.passthrough:
            self._trace(frag, raw, "runtime", (), raw, offset)
            return raw

        result, kind = self._dispatch(name, args, depth)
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
        if self.strict and kind in ("user", "char", "model") and "{{" in result:
            result = self.render(result, depth=depth + 1)
        self._trace(frag, raw, kind, args, result, offset)
        return result

    def _dispatch(self, name: str, args: List[str], depth: int) -> Tuple[str, Optional[str]]:
        if name == "roll":
            self._bump("roll")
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
        if name == "date":
            return self.now.date().isoformat(), "date"
        if name == "time":
            return self.now.strftime("%H:%M"), "time"
        if name == "datetime":
            return self.now.isoformat(), "datetime"
        if name == "uuid":
            # derived from the seeded rng so a fixed seed stays reproducible
            bits = self.rng.getrandbits(128)
            return str(uuid.UUID(int=bits, version=4)), "uuid"

        return "", None
