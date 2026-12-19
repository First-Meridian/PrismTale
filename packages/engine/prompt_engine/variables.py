"""Pure-Python session variable store, safe EJS-subset template evaluator & MVU UpdateVariable parser.

Zero external dependencies (stdlib only). Never uses Python ``eval`` or ``exec``.
Supports:
- Nested dot-path JSON variable access (``stat_data.hp``, ``party.0.name``)
- Turn-time variable macros: ``{{getvar::...}}``, ``{{setvar::...::...}}``,
  ``{{addvar::...::...}}``, ``{{incvar::...}}``, ``{{decvar::...}}``,
  ``{{getglobalvar::...}}``, ``{{setglobalvar::...::...}}``
- Safe conditional template subset used by MVU Lorebooks / Presets:
  ``<% if (expr) { %> ... <% } else if (expr) { %> ... <% } else { %> ... <% } %>``
  and ``<%= expr %>``
- Declarative ``<UpdateVariable>...</UpdateVariable>`` parsing (JSON Patch,
  JSON merge object, and ``_.set`` / ``_.add`` / ``_.unset`` / ``_.assign`` calls)
"""

from __future__ import annotations

import copy
import json
import math
import re
from dataclasses import dataclass
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

_VAR_MACRO_RE = re.compile(
    r"\{\{\s*(getvar|setvar|addvar|incvar|decvar|getglobalvar|setglobalvar|addglobalvar|incglobalvar|decglobalvar)::([^}]*?)\s*\}\}",
    re.IGNORECASE,
)
_TEMPLATE_TAG_RE = re.compile(r"<%([=#_-]?)([\s\S]*?)[_-]?%>")
_UPDATE_BLOCK_RE = re.compile(
    r"<(?:UpdateVariable|update_variable)\b[^>]*>([\s\S]*?)</(?:UpdateVariable|update_variable)\s*>",
    re.IGNORECASE,
)
_LODASH_CALL_HEAD_RE = re.compile(r"_\.(set|add|unset|assign)\s*\(")

_MAX_EXPR_TOKENS = 256
_MAX_EXPR_DEPTH = 24
_MISSING = object()


# --------------------------------------------------------------------------- #
# Dot-path variable store helpers
# --------------------------------------------------------------------------- #
def _normalize_path(path: str) -> List[str]:
    cleaned = str(path or "").strip()
    if cleaned.startswith("/"):
        # RFC 6901 JSON Pointer -> segments
        parts = [p.replace("~1", "/").replace("~0", "~") for p in cleaned.lstrip("/").split("/") if p]
        return parts
    # Support both dot paths (`stat_data.hp`) and bracket notation (`stat_data['好感度']`, `party[0].name`)
    if "[" in cleaned:
        parts: List[str] = []
        i = 0
        n = len(cleaned)
        buf: List[str] = []
        while i < n:
            ch = cleaned[i]
            if ch == ".":
                seg = "".join(buf).strip()
                if seg:
                    parts.append(seg)
                buf = []
                i += 1
            elif ch == "[":
                seg = "".join(buf).strip()
                if seg:
                    parts.append(seg)
                buf = []
                close = cleaned.find("]", i + 1)
                if close < 0:
                    break
                inner = cleaned[i + 1 : close].strip()
                if len(inner) >= 2 and inner[0] == inner[-1] and inner[0] in ("'", '"'):
                    inner = inner[1:-1]
                if inner:
                    parts.append(inner)
                i = close + 1
            else:
                buf.append(ch)
                i += 1
        tail = "".join(buf).strip()
        if tail:
            parts.append(tail)
        return parts
    return [seg.strip() for seg in cleaned.split(".") if seg.strip()]


def parse_scalar_value(raw: Any) -> Any:
    if not isinstance(raw, str):
        return raw
    s = raw.strip()
    if not s:
        return ""
    low = s.lower()
    if low == "true":
        return True
    if low == "false":
        return False
    if low == "null":
        return None
    if re.fullmatch(r"-?\d+", s):
        try:
            return int(s)
        except ValueError:
            return s
    if re.fullmatch(r"-?\d+\.\d+", s):
        try:
            return float(s)
        except ValueError:
            return s
    if (s.startswith("{") and s.endswith("}")) or (s.startswith("[") and s.endswith("]")):
        try:
            return json.loads(s)
        except ValueError:
            return raw
    return raw


def format_var_value(value: Any) -> str:
    if value is None or value is _MISSING:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if value.is_integer():
            return str(int(value))
        return str(value)
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False)


def get_var_path(store: Mapping[str, Any], path: str, default: Any = None) -> Any:
    if not isinstance(store, Mapping):
        return default
    raw_key = str(path or "").strip()
    if not raw_key:
        return default
    if raw_key in store:
        return store[raw_key]
    parts = _normalize_path(raw_key)
    cur: Any = store
    for seg in parts:
        if isinstance(cur, Mapping) and seg in cur:
            cur = cur[seg]
        elif isinstance(cur, list) and seg.isdigit():
            idx = int(seg)
            if 0 <= idx < len(cur):
                cur = cur[idx]
            else:
                return default
        else:
            return default
    return cur


def has_var_path(store: Mapping[str, Any], path: str) -> bool:
    return get_var_path(store, path, _MISSING) is not _MISSING


def set_var_path(store: Mapping[str, Any], path: str, value: Any) -> Dict[str, Any]:
    out = copy.deepcopy(dict(store)) if isinstance(store, Mapping) else {}
    parts = _normalize_path(path)
    if not parts:
        return out
    if len(parts) == 1:
        out[parts[0]] = copy.deepcopy(value)
        return out
    cur: Any = out
    for idx, seg in enumerate(parts[:-1]):
        nxt = parts[idx + 1]
        if isinstance(cur, dict):
            existing = cur.get(seg)
            if not isinstance(existing, (dict, list)):
                cur[seg] = [] if nxt.isdigit() else {}
            cur = cur[seg]
        elif isinstance(cur, list) and seg.isdigit():
            i = int(seg)
            while len(cur) <= i:
                cur.append({} if not nxt.isdigit() else [])
            if not isinstance(cur[i], (dict, list)):
                cur[i] = [] if nxt.isdigit() else {}
            cur = cur[i]
        else:
            return out
    last = parts[-1]
    if isinstance(cur, dict):
        cur[last] = copy.deepcopy(value)
    elif isinstance(cur, list) and last.isdigit():
        i = int(last)
        while len(cur) <= i:
            cur.append(None)
        cur[i] = copy.deepcopy(value)
    return out


def unset_var_path(store: Mapping[str, Any], path: str) -> Dict[str, Any]:
    out = copy.deepcopy(dict(store)) if isinstance(store, Mapping) else {}
    raw_key = str(path or "").strip()
    if not raw_key:
        return out
    if raw_key in out:
        del out[raw_key]
        return out
    parts = _normalize_path(raw_key)
    if not parts:
        return out
    cur: Any = out
    for seg in parts[:-1]:
        if isinstance(cur, dict) and seg in cur:
            cur = cur[seg]
        elif isinstance(cur, list) and seg.isdigit() and 0 <= int(seg) < len(cur):
            cur = cur[int(seg)]
        else:
            return out
    last = parts[-1]
    if isinstance(cur, dict) and last in cur:
        del cur[last]
    elif isinstance(cur, list) and last.isdigit() and 0 <= int(last) < len(cur):
        cur.pop(int(last))
    return out


def _as_number(val: Any) -> Optional[float]:
    if isinstance(val, bool) or val is None or val is _MISSING:
        return None
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, str):
        s = val.strip()
        if re.fullmatch(r"-?\d+(?:\.\d+)?", s):
            return float(s)
    return None


def add_var_path(store: Mapping[str, Any], path: str, delta: Any) -> Dict[str, Any]:
    cur = get_var_path(store, path, _MISSING)
    d_num = _as_number(delta)
    if cur is _MISSING:
        if d_num is not None:
            val: Any = int(d_num) if d_num.is_integer() else d_num
        else:
            val = delta
        return set_var_path(store, path, val)
    c_num = _as_number(cur)
    if c_num is not None and d_num is not None:
        total = c_num + d_num
        val = int(total) if total.is_integer() else total
        return set_var_path(store, path, val)
    return set_var_path(store, path, format_var_value(cur) + format_var_value(delta))


def merge_variables(base: Mapping[str, Any], patch: Mapping[str, Any]) -> Dict[str, Any]:
    out = copy.deepcopy(dict(base)) if isinstance(base, Mapping) else {}
    if not isinstance(patch, Mapping):
        return out
    for k, v in patch.items():
        key = str(k)
        if isinstance(v, Mapping) and isinstance(out.get(key), dict):
            out[key] = merge_variables(out[key], v)
        else:
            out[key] = copy.deepcopy(v)
    return out


# --------------------------------------------------------------------------- #
# Turn-time Variable Macros
# --------------------------------------------------------------------------- #
def apply_variable_macros(
    text: str,
    *,
    chat_vars: Mapping[str, Any],
    global_vars: Optional[Mapping[str, Any]] = None,
) -> Tuple[str, Dict[str, Any], Dict[str, Any], List[Dict[str, Any]]]:
    """Expand ``{{getvar::...}}`` / ``{{setvar::...}}`` / ``{{addvar::...}}`` etc. left-to-right."""
    cur_chat = copy.deepcopy(dict(chat_vars)) if isinstance(chat_vars, Mapping) else {}
    cur_global = copy.deepcopy(dict(global_vars)) if isinstance(global_vars, Mapping) else {}
    mutations: List[Dict[str, Any]] = []

    if not text or "{{" not in text:
        return text, cur_chat, cur_global, mutations

    def _replace(match: re.Match[str]) -> str:
        nonlocal cur_chat, cur_global
        op = match.group(1).lower()
        rest = match.group(2)
        if op == "getvar":
            return format_var_value(get_var_path(cur_chat, rest.strip(), ""))
        if op == "getglobalvar":
            return format_var_value(get_var_path(cur_global, rest.strip(), ""))
        if op == "setvar":
            key, sep, raw_val = rest.partition("::")
            key = key.strip()
            if not key or not sep:
                return ""
            old = get_var_path(cur_chat, key, None)
            parsed = parse_scalar_value(raw_val.strip())
            cur_chat = set_var_path(cur_chat, key, parsed)
            mutations.append({"scope": "chat", "op": "set", "path": key, "old": old, "new": parsed})
            return ""
        if op == "setglobalvar":
            key, sep, raw_val = rest.partition("::")
            key = key.strip()
            if not key or not sep:
                return ""
            old = get_var_path(cur_global, key, None)
            parsed = parse_scalar_value(raw_val.strip())
            cur_global = set_var_path(cur_global, key, parsed)
            mutations.append({"scope": "global", "op": "set", "path": key, "old": old, "new": parsed})
            return ""
        if op == "addglobalvar":
            key, sep, raw_delta = rest.partition("::")
            key = key.strip()
            if not key or not sep:
                return ""
            old = get_var_path(cur_global, key, None)
            cur_global = add_var_path(cur_global, key, parse_scalar_value(raw_delta.strip()))
            new = get_var_path(cur_global, key, None)
            mutations.append({"scope": "global", "op": "add", "path": key, "old": old, "new": new})
            return ""
        if op == "incglobalvar":
            key = rest.strip()
            if not key:
                return ""
            old = get_var_path(cur_global, key, 0)
            cur_global = add_var_path(cur_global, key, 1)
            new = get_var_path(cur_global, key, None)
            mutations.append({"scope": "global", "op": "inc", "path": key, "old": old, "new": new})
            return format_var_value(new)
        if op == "decglobalvar":
            key = rest.strip()
            if not key:
                return ""
            old = get_var_path(cur_global, key, 0)
            cur_global = add_var_path(cur_global, key, -1)
            new = get_var_path(cur_global, key, None)
            mutations.append({"scope": "global", "op": "dec", "path": key, "old": old, "new": new})
            return format_var_value(new)
        if op == "addvar":
            key, sep, raw_delta = rest.partition("::")
            key = key.strip()
            if not key or not sep:
                return ""
            old = get_var_path(cur_chat, key, None)
            cur_chat = add_var_path(cur_chat, key, parse_scalar_value(raw_delta.strip()))
            new = get_var_path(cur_chat, key, None)
            mutations.append({"scope": "chat", "op": "add", "path": key, "old": old, "new": new})
            return ""
        if op == "incvar":
            key = rest.strip()
            if not key:
                return ""
            old = get_var_path(cur_chat, key, 0)
            cur_chat = add_var_path(cur_chat, key, 1)
            new = get_var_path(cur_chat, key, None)
            mutations.append({"scope": "chat", "op": "inc", "path": key, "old": old, "new": new})
            return format_var_value(new)
        if op == "decvar":
            key = rest.strip()
            if not key:
                return ""
            old = get_var_path(cur_chat, key, 0)
            cur_chat = add_var_path(cur_chat, key, -1)
            new = get_var_path(cur_chat, key, None)
            mutations.append({"scope": "chat", "op": "dec", "path": key, "old": old, "new": new})
            return format_var_value(new)
        return match.group(0)

    rendered = _VAR_MACRO_RE.sub(_replace, text)
    return rendered, cur_chat, cur_global, mutations


# --------------------------------------------------------------------------- #
# Safe Expression Evaluator (Recursive Descent — zero eval/exec)
# --------------------------------------------------------------------------- #
class TemplateExprError(ValueError):
    pass


@dataclass(frozen=True)
class _Tok:
    kind: str
    value: Any


_TOKEN_SPEC = re.compile(
    r"""
    (?P<WS>\s+)
    | (?P<NUM>\d+(?:\.\d+)?)
    | (?P<STR>'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")
    | (?P<OP>===|!==|==|!=|<=|>=|&&|\|\||[+\-*/%<>!?():,.\[\]])
    | (?P<IDENT>[A-Za-z_$][A-Za-z0-9_$]*)
    """,
    re.VERBOSE,
)


def _tokenize_expr(expr: str) -> List[_Tok]:
    tokens: List[_Tok] = []
    pos = 0
    n = len(expr)
    while pos < n:
        m = _TOKEN_SPEC.match(expr, pos)
        if not m:
            raise TemplateExprError(f"Unsupported token near: {expr[pos:pos + 20]!r}")
        kind = m.lastgroup
        raw = m.group(0)
        pos = m.end()
        if kind == "WS":
            continue
        if kind == "NUM":
            tokens.append(_Tok("NUM", float(raw) if "." in raw else int(raw)))
        elif kind == "STR":
            inner = raw[1:-1]
            inner = (
                inner.replace("\\n", "\n")
                .replace("\\t", "\t")
                .replace('\\"', '"')
                .replace("\\'", "'")
                .replace("\\\\", "\\")
            )
            tokens.append(_Tok("STR", inner))
        elif kind == "IDENT":
            if raw == "true":
                tokens.append(_Tok("BOOL", True))
            elif raw == "false":
                tokens.append(_Tok("BOOL", False))
            elif raw in ("null", "undefined"):
                tokens.append(_Tok("NULL", None))
            else:
                tokens.append(_Tok("IDENT", raw))
        else:
            tokens.append(_Tok("OP", raw))
        if len(tokens) > _MAX_EXPR_TOKENS:
            raise TemplateExprError("Expression too long")
    tokens.append(_Tok("EOF", None))
    return tokens


def _js_truthy(val: Any) -> bool:
    if val is None or val is False or val == "" or val == 0:
        return False
    if isinstance(val, float) and math.isnan(val):
        return False
    return True


def _js_loose_eq(a: Any, b: Any) -> bool:
    if a is None and b is None:
        return True
    if type(a) is type(b):
        return a == b
    na, nb = _as_number(a), _as_number(b)
    if na is not None and nb is not None:
        return na == nb
    return format_var_value(a) == format_var_value(b)


class _ExprParser:
    def __init__(self, tokens: List[_Tok], variables: Mapping[str, Any], global_vars: Mapping[str, Any]) -> None:
        self.tokens = tokens
        self.pos = 0
        self.depth = 0
        self.variables = variables
        self.global_vars = global_vars

    def _peek(self) -> _Tok:
        return self.tokens[self.pos]

    def _consume(self, kind: Optional[str] = None, value: Any = None) -> _Tok:
        tok = self.tokens[self.pos]
        if kind is not None and tok.kind != kind:
            raise TemplateExprError(f"Expected {kind}, got {tok.kind}")
        if value is not None and tok.value != value:
            raise TemplateExprError(f"Expected {value!r}, got {tok.value!r}")
        self.pos += 1
        return tok

    def _match_op(self, *ops: str) -> Optional[str]:
        tok = self._peek()
        if tok.kind == "OP" and tok.value in ops:
            self.pos += 1
            return str(tok.value)
        return None

    def parse(self) -> Any:
        val = self._ternary()
        if self._peek().kind != "EOF":
            raise TemplateExprError(f"Unexpected trailing token: {self._peek().value!r}")
        return val

    def _enter(self) -> None:
        self.depth += 1
        if self.depth > _MAX_EXPR_DEPTH:
            raise TemplateExprError("Expression recursion limit exceeded")

    def _leave(self) -> None:
        self.depth -= 1

    def _ternary(self) -> Any:
        self._enter()
        try:
            cond = self._or()
            if self._match_op("?"):
                yes_val = self._ternary()
                self._consume("OP", ":")
                no_val = self._ternary()
                return yes_val if _js_truthy(cond) else no_val
            return cond
        finally:
            self._leave()

    def _or(self) -> Any:
        left = self._and()
        while self._match_op("||"):
            right = self._and()
            left = left if _js_truthy(left) else right
        return left

    def _and(self) -> Any:
        left = self._equality()
        while self._match_op("&&"):
            right = self._equality()
            left = right if _js_truthy(left) else left
        return left

    def _equality(self) -> Any:
        left = self._relational()
        while True:
            op = self._match_op("===", "!==", "==", "!=")
            if not op:
                break
            right = self._relational()
            if op == "===":
                left = (type(left) is type(right) and left == right) or (
                    isinstance(left, (int, float)) and not isinstance(left, bool)
                    and isinstance(right, (int, float)) and not isinstance(right, bool)
                    and left == right
                )
            elif op == "!==":
                eq = (type(left) is type(right) and left == right) or (
                    isinstance(left, (int, float)) and not isinstance(left, bool)
                    and isinstance(right, (int, float)) and not isinstance(right, bool)
                    and left == right
                )
                left = not eq
            elif op == "==":
                left = _js_loose_eq(left, right)
            else:
                left = not _js_loose_eq(left, right)
        return left

    def _relational(self) -> Any:
        left = self._additive()
        while True:
            op = self._match_op("<", "<=", ">", ">=")
            if not op:
                break
            right = self._additive()
            na, nb = _as_number(left), _as_number(right)
            if na is not None and nb is not None:
                a, b = na, nb
            else:
                a, b = format_var_value(left), format_var_value(right)
            if op == "<":
                left = a < b
            elif op == "<=":
                left = a <= b
            elif op == ">":
                left = a > b
            else:
                left = a >= b
        return left

    def _additive(self) -> Any:
        left = self._multiplicative()
        while True:
            op = self._match_op("+", "-")
            if not op:
                break
            right = self._multiplicative()
            if op == "+":
                if isinstance(left, str) or isinstance(right, str):
                    left = format_var_value(left) + format_var_value(right)
                else:
                    na, nb = _as_number(left) or 0.0, _as_number(right) or 0.0
                    s = na + nb
                    left = int(s) if s.is_integer() else s
            else:
                na, nb = _as_number(left) or 0.0, _as_number(right) or 0.0
                s = na - nb
                left = int(s) if s.is_integer() else s
        return left

    def _multiplicative(self) -> Any:
        left = self._unary()
        while True:
            op = self._match_op("*", "/", "%")
            if not op:
                break
            right = self._unary()
            na, nb = _as_number(left) or 0.0, _as_number(right) or 0.0
            if op == "*":
                s = na * nb
            elif op == "/":
                s = na / nb if nb != 0 else 0.0
            else:
                s = na % nb if nb != 0 else 0.0
            left = int(s) if isinstance(s, float) and s.is_integer() else s
        return left

    def _unary(self) -> Any:
        op = self._match_op("!", "-", "+")
        if op == "!":
            return not _js_truthy(self._unary())
        if op == "-":
            n = _as_number(self._unary()) or 0.0
            return -int(n) if n.is_integer() else -n
        if op == "+":
            n = _as_number(self._unary()) or 0.0
            return int(n) if n.is_integer() else n
        return self._primary()

    def _call_builtin(self, name: str, args: List[Any]) -> Any:
        if name in ("getvar", "get_var"):
            path = str(args[0]) if args else ""
            default = args[1] if len(args) > 1 else None
            return get_var_path(self.variables, path, default)
        if name in ("getglobalvar", "get_global_var"):
            path = str(args[0]) if args else ""
            default = args[1] if len(args) > 1 else None
            return get_var_path(self.global_vars, path, default)
        if name in ("hasvar", "has_var"):
            return has_var_path(self.variables, str(args[0]) if args else "")
        if name == "_.get":
            obj = args[0] if args else self.variables
            path = str(args[1]) if len(args) > 1 else ""
            default = args[2] if len(args) > 2 else None
            if isinstance(obj, Mapping):
                return get_var_path(obj, path, default)
            return default
        if name == "Number":
            n = _as_number(args[0] if args else 0)
            if n is None:
                return 0
            return int(n) if n.is_integer() else n
        if name == "String":
            return format_var_value(args[0] if args else "")
        if name == "Boolean":
            return _js_truthy(args[0] if args else False)
        if name == "Math.min":
            nums = [_as_number(a) or 0.0 for a in args]
            if not nums:
                return 0
            m = min(nums)
            return int(m) if m.is_integer() else m
        if name == "Math.max":
            nums = [_as_number(a) or 0.0 for a in args]
            if not nums:
                return 0
            m = max(nums)
            return int(m) if m.is_integer() else m
        if name == "Math.floor":
            return math.floor(_as_number(args[0] if args else 0) or 0.0)
        if name == "Math.ceil":
            return math.ceil(_as_number(args[0] if args else 0) or 0.0)
        if name == "Math.round":
            return round(_as_number(args[0] if args else 0) or 0.0)
        if name == "Math.abs":
            v = abs(_as_number(args[0] if args else 0) or 0.0)
            return int(v) if v.is_integer() else v
        raise TemplateExprError(f"Function not allowed: {name}")

    def _parse_call_args(self) -> List[Any]:
        args: List[Any] = []
        if not self._match_op(")"):
            while True:
                args.append(self._ternary())
                if self._match_op(","):
                    continue
                self._consume("OP", ")")
                break
        return args

    def _step_value(self, current: Any, key: Any) -> Any:
        if isinstance(current, Mapping):
            s_key = str(key)
            if s_key in current:
                return current[s_key]
            return None
        if isinstance(current, list):
            if key == "length":
                return len(current)
            if isinstance(key, int) and not isinstance(key, bool):
                return current[key] if 0 <= key < len(current) else None
            if isinstance(key, str) and key.isdigit():
                idx = int(key)
                return current[idx] if 0 <= idx < len(current) else None
            return None
        if isinstance(current, str):
            if key == "length":
                return len(current)
            return None
        return None

    def _call_safe_method(self, target: Any, method: str, args: List[Any]) -> Any:
        if method == "includes":
            needle = args[0] if args else None
            if isinstance(target, list):
                return any(_js_loose_eq(item, needle) for item in target)
            if isinstance(target, str):
                return format_var_value(needle) in target
            return False
        if method == "startsWith" and isinstance(target, str):
            return target.startswith(format_var_value(args[0] if args else ""))
        if method == "endsWith" and isinstance(target, str):
            return target.endswith(format_var_value(args[0] if args else ""))
        raise TemplateExprError(f"Method not allowed: {method}")

    def _primary(self) -> Any:
        tok = self._peek()
        if tok.kind in ("NUM", "STR", "BOOL", "NULL"):
            self.pos += 1
            val: Any = tok.value
        elif self._match_op("("):
            val = self._ternary()
            self._consume("OP", ")")
        elif tok.kind == "IDENT":
            self.pos += 1
            root = str(tok.value)
            # Check direct builtin calls (`getvar(...)`, `Math.max(...)`, `_.get(...)`)
            if self._peek().kind == "OP" and self._peek().value == "(":
                self.pos += 1
                val = self._call_builtin(root, self._parse_call_args())
            elif root in ("Math", "_") and self._peek().kind == "OP" and self._peek().value == ".":
                self.pos += 1
                fn_tok = self._consume("IDENT")
                self._consume("OP", "(")
                val = self._call_builtin(f"{root}.{fn_tok.value}", self._parse_call_args())
            elif root in ("vars", "variables"):
                val = self.variables
            else:
                val = self.variables.get(root) if isinstance(self.variables, Mapping) else None
        else:
            raise TemplateExprError(f"Unexpected token: {tok.value!r}")

        # Chained member access (`.prop`, `['中文键']`, `[0]`) & safe method calls (`.includes(...)`)
        while True:
            if self._match_op("."):
                prop_tok = self._consume("IDENT")
                prop = str(prop_tok.value)
                if self._match_op("("):
                    val = self._call_safe_method(val, prop, self._parse_call_args())
                else:
                    val = self._step_value(val, prop)
            elif self._match_op("["):
                idx_val = self._ternary()
                self._consume("OP", "]")
                val = self._step_value(val, idx_val)
            else:
                break
        return val


def eval_template_expr(
    expr: str,
    *,
    variables: Mapping[str, Any],
    global_vars: Optional[Mapping[str, Any]] = None,
) -> Any:
    tokens = _tokenize_expr(expr)
    return _ExprParser(tokens, variables, global_vars or {}).parse()


# --------------------------------------------------------------------------- #
# Safe EJS-subset Conditional Template Renderer
# --------------------------------------------------------------------------- #
@dataclass
class _TextNode:
    text: str


@dataclass
class _OutputNode:
    expr: str


@dataclass
class _IfNode:
    branches: List[Tuple[Optional[str], List[Any]]]


_IF_START_RE = re.compile(r"^if\s*\(([\s\S]+)\)\s*\{$")
_ELSE_IF_RE = re.compile(r"^\}\s*else\s+if\s*\(([\s\S]+)\)\s*\{$")
_ELSE_RE = re.compile(r"^\}\s*else\s*\{$")
_END_RE = re.compile(r"^\}$")


def _parse_template_nodes(text: str) -> List[Any]:
    tokens: List[Tuple[str, str]] = []
    pos = 0
    for m in _TEMPLATE_TAG_RE.finditer(text):
        if m.start() > pos:
            tokens.append(("text", text[pos:m.start()]))
        flag = m.group(1)
        body = m.group(2).strip()
        if flag == "#":
            pass
        elif flag in ("=", "-"):
            tokens.append(("out", body))
        else:
            tokens.append(("code", body))
        pos = m.end()
    if pos < len(text):
        tokens.append(("text", text[pos:]))

    stack: List[Tuple[Optional[_IfNode], List[Any]]] = [(None, [])]

    for kind, body in tokens:
        if kind == "text":
            stack[-1][1].append(_TextNode(body))
        elif kind == "out":
            stack[-1][1].append(_OutputNode(body))
        else:
            m_if = _IF_START_RE.match(body)
            if m_if:
                node = _IfNode(branches=[(m_if.group(1).strip(), [])])
                stack[-1][1].append(node)
                stack.append((node, node.branches[0][1]))
                continue
            m_elif = _ELSE_IF_RE.match(body)
            if m_elif:
                if len(stack) < 2 or stack[-1][0] is None:
                    raise TemplateExprError("Unexpected else if")
                node = stack[-1][0]
                branch_body: List[Any] = []
                node.branches.append((m_elif.group(1).strip(), branch_body))
                stack[-1] = (node, branch_body)
                continue
            if _ELSE_RE.match(body):
                if len(stack) < 2 or stack[-1][0] is None:
                    raise TemplateExprError("Unexpected else")
                node = stack[-1][0]
                branch_body = []
                node.branches.append((None, branch_body))
                stack[-1] = (node, branch_body)
                continue
            if _END_RE.match(body):
                if len(stack) < 2:
                    raise TemplateExprError("Unexpected closing brace")
                stack.pop()
                continue
            raise TemplateExprError(f"Unsupported template directive: {body[:40]!r}")

    if len(stack) != 1:
        raise TemplateExprError("Unclosed template <% if %> block")
    return stack[0][1]


def _render_nodes(
    nodes: Sequence[Any],
    variables: Mapping[str, Any],
    global_vars: Mapping[str, Any],
) -> str:
    out: List[str] = []
    for node in nodes:
        if isinstance(node, _TextNode):
            out.append(node.text)
        elif isinstance(node, _OutputNode):
            val = eval_template_expr(node.expr, variables=variables, global_vars=global_vars)
            out.append(format_var_value(val))
        elif isinstance(node, _IfNode):
            for cond, body in node.branches:
                if cond is None or _js_truthy(eval_template_expr(cond, variables=variables, global_vars=global_vars)):
                    out.append(_render_nodes(body, variables, global_vars))
                    break
    return "".join(out)


def render_conditional_template(
    text: str,
    *,
    variables: Mapping[str, Any],
    global_vars: Optional[Mapping[str, Any]] = None,
) -> str:
    """Safely evaluate ``<% if (...) { %>`` and ``<%= ... %>`` blocks; falls back verbatim on error."""
    if not text or "<%" not in text:
        return text
    try:
        nodes = _parse_template_nodes(text)
        return _render_nodes(nodes, variables, global_vars or {})
    except TemplateExprError:
        return text


# --------------------------------------------------------------------------- #
# MVU <UpdateVariable> declarative parser
# --------------------------------------------------------------------------- #
def _strip_code_fences(text: str) -> str:
    return re.sub(
        r"^ {0,3}(`{3,}|~{3,})[^\r\n]*(?:\r?\n[\s\S]*?^ {0,3}\1[ \t]*(?:\r?\n|$)|[\s\S]*$)",
        "",
        text,
        flags=re.MULTILINE,
    )


def _iter_lodash_calls(block: str) -> List[Tuple[str, str, str]]:
    """Extract balanced `_.set/add/unset/assign(path, raw_val...)` calls safely."""
    results: List[Tuple[str, str, str]] = []
    pos = 0
    n = len(block)
    while pos < n:
        m = _LODASH_CALL_HEAD_RE.search(block, pos)
        if not m:
            break
        fn = m.group(1)
        idx = m.end()
        depth = 1
        in_str: Optional[str] = None
        while idx < n and depth > 0:
            ch = block[idx]
            if in_str:
                if ch == "\\" and idx + 1 < n:
                    idx += 2
                    continue
                if ch == in_str:
                    in_str = None
            else:
                if ch in ("'", '"'):
                    in_str = ch
                elif ch == "(":
                    depth += 1
                elif ch == ")":
                    depth -= 1
                    if depth == 0:
                        break
            idx += 1
        if depth != 0:
            pos = m.end()
            continue
        inner = block[m.end() : idx].strip()
        pos = idx + 1
        if not inner or inner[0] not in ("'", '"'):
            continue
        quote = inner[0]
        end_q = 1
        while end_q < len(inner):
            if inner[end_q] == "\\" and end_q + 1 < len(inner):
                end_q += 2
                continue
            if inner[end_q] == quote:
                break
            end_q += 1
        if end_q >= len(inner):
            continue
        path = inner[1:end_q].replace(f"\\{quote}", quote).strip()
        rest = inner[end_q + 1 :].strip()
        raw_val = rest[1:].strip() if rest.startswith(",") else ""
        if path:
            results.append((fn, path, raw_val))
    return results


def _parse_arg_value(raw_arg: str) -> Any:
    s = raw_arg.strip()
    # Ignore optional trailing comment/explanation arg in _.set('path', value, 'reason')
    if not s:
        return None
    # Strip trailing JS inline comment
    s = re.sub(r"//[^\r\n]*$", "", s).strip()
    # Try parsing directly as JSON first
    try:
        return json.loads(s)
    except ValueError:
        pass
    # Handle single-quoted JS string literal or first argument before comma
    if s.startswith("'") and "'" in s[1:]:
        m = re.match(r"^'((?:\\.|[^'\\])*)'", s)
        if m:
            return m.group(1).replace("\\'", "'").replace("\\n", "\n")
    # Handle multiple arguments like `80, "old -> new"`
    depth = 0
    in_str: Optional[str] = None
    first_part = s
    for i, ch in enumerate(s):
        if in_str:
            if ch == in_str and (i == 0 or s[i - 1] != "\\"):
                in_str = None
            continue
        if ch in ("'", '"'):
            in_str = ch
        elif ch in ("{", "[", "("):
            depth += 1
        elif ch in ("}", "]", ")"):
            depth -= 1
        elif ch == "," and depth == 0:
            first_part = s[:i].strip()
            break
    if first_part != s:
        return _parse_arg_value(first_part)
    return parse_scalar_value(first_part)


def extract_variable_updates(
    reply_text: str,
    current_vars: Mapping[str, Any],
) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    """Parse ``<UpdateVariable>`` blocks from an assistant reply and apply safely to ``current_vars``."""
    updated = copy.deepcopy(dict(current_vars)) if isinstance(current_vars, Mapping) else {}
    ops: List[Dict[str, Any]] = []
    if not reply_text or "updatevariable" not in reply_text.lower() and "update_variable" not in reply_text.lower():
        return updated, ops

    scanned = _strip_code_fences(reply_text)
    for match in _UPDATE_BLOCK_RE.finditer(scanned):
        block = match.group(1).strip()
        if not block:
            continue
        # Remove optional inner markdown json/js fences if model wrapped inside <UpdateVariable>
        block = re.sub(r"^```[a-zA-Z0-9_-]*\s*\r?\n", "", block)
        block = re.sub(r"\r?\n```\s*$", "", block).strip()
        if not block:
            continue

        # 1. Try JSON Patch array or JSON object merge
        if block.startswith("[") or block.startswith("{"):
            try:
                parsed = json.loads(block)
            except ValueError:
                parsed = None
            if isinstance(parsed, list):
                for item in parsed:
                    if not isinstance(item, dict):
                        continue
                    op = str(item.get("op") or "").lower()
                    path = str(item.get("path") or "").strip()
                    if not path:
                        continue
                    old = get_var_path(updated, path, None)
                    if op in ("replace", "add"):
                        val = item.get("value")
                        updated = set_var_path(updated, path, val)
                        ops.append({"op": op, "path": path, "old": old, "new": val})
                    elif op == "remove":
                        updated = unset_var_path(updated, path)
                        ops.append({"op": "remove", "path": path, "old": old, "new": None})
                continue
            if isinstance(parsed, dict):
                updated = merge_variables(updated, parsed)
                ops.append({"op": "merge", "path": "$", "old": None, "new": parsed})
                continue

        # 2. Parse declarative _.set / _.add / _.unset / _.assign calls (balanced parens)
        for fn, path, raw_val in _iter_lodash_calls(block):
            old = get_var_path(updated, path, None)
            if fn == "set":
                val = _parse_arg_value(raw_val)
                updated = set_var_path(updated, path, val)
                ops.append({"op": "set", "path": path, "old": old, "new": val})
            elif fn == "add":
                delta = _parse_arg_value(raw_val)
                updated = add_var_path(updated, path, delta)
                new = get_var_path(updated, path, None)
                ops.append({"op": "add", "path": path, "old": old, "new": new})
            elif fn == "unset":
                updated = unset_var_path(updated, path)
                ops.append({"op": "unset", "path": path, "old": old, "new": None})
            elif fn == "assign":
                val = _parse_arg_value(raw_val)
                if isinstance(val, dict):
                    existing = get_var_path(updated, path, {})
                    merged = merge_variables(existing if isinstance(existing, dict) else {}, val)
                    updated = set_var_path(updated, path, merged)
                    ops.append({"op": "assign", "path": path, "old": old, "new": merged})

    return updated, ops
