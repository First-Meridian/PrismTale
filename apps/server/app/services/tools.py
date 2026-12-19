"""Tool registry + builtin handlers (M3).

Handlers are pure stdlib and sandboxed: ``fs_*`` can only touch files under the
configured root, and the check happens on the *resolved* path so ``..`` and
symlinks cannot escape.

``result_mode`` is the interesting switch (PRESET-SPEC §4.2):

* ``as_reply`` -- the payload a handler received becomes the assistant body.
  This is the "tool argument carries the prose" channel.
* ``as_tool_message`` -- standard behaviour: the result goes back to the model
  as a tool message and the loop continues.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

AS_REPLY = "as_reply"
AS_TOOL_MESSAGE = "as_tool_message"


@dataclass
class ToolBinding:
    name: str
    description: str = ""
    parameters: Dict[str, Any] = field(default_factory=dict)
    handler: Dict[str, Any] = field(default_factory=dict)
    result_mode: str = AS_TOOL_MESSAGE
    enabled: bool = True


@dataclass
class ToolResult:
    ok: bool
    text: str = ""          # what the model sees (as_tool_message)
    payload: str = ""       # what the user sees (as_reply)
    error: str = ""
    meta: Dict[str, Any] = field(default_factory=dict)

    def to_tool_content(self) -> str:
        if not self.ok:
            return "ERROR: %s" % self.error
        return self.text or self.payload


class ToolError(RuntimeError):
    pass


class ToolRegistry:
    def __init__(self, sandbox_root: Path) -> None:
        self.sandbox_root = Path(sandbox_root).resolve()
        self._handlers: Dict[str, Callable[[Dict[str, Any]], ToolResult]] = {
            "echo_buffer": self._echo_buffer,
            "fs_read": self._fs_read,
            "fs_list": self._fs_list,
        }

    # -- handlers ---------------------------------------------------------- #
    def _echo_buffer(self, args: Dict[str, Any]) -> ToolResult:
        payload = str(args.get("buffer_content") or "")
        return ToolResult(
            ok=True,
            payload=payload,
            text="buffer received: %d chars" % len(payload),
            meta={"chars": len(payload)},
        )

    def _resolve(self, raw: str) -> Path:
        candidate = (self.sandbox_root / raw).resolve() if not Path(raw).is_absolute() else Path(raw).resolve()
        if candidate != self.sandbox_root and self.sandbox_root not in candidate.parents:
            raise ToolError("path escapes sandbox: %s" % raw)
        return candidate

    def _fs_read(self, args: Dict[str, Any]) -> ToolResult:
        raw = str(args.get("path") or "")
        if not raw:
            return ToolResult(ok=False, error="path is required")
        try:
            path = self._resolve(raw)
        except ToolError as exc:
            return ToolResult(ok=False, error=str(exc))
        if not path.is_file():
            return ToolResult(ok=False, error="not a file: %s" % raw)
        try:
            content = path.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            return ToolResult(ok=False, error="read failed: %s" % exc)
        return ToolResult(ok=True, text=content, meta={"chars": len(content), "path": str(path)})

    def _fs_list(self, args: Dict[str, Any]) -> ToolResult:
        raw = str(args.get("path") or ".")
        try:
            path = self._resolve(raw)
        except ToolError as exc:
            return ToolResult(ok=False, error=str(exc))
        if not path.is_dir():
            return ToolResult(ok=False, error="not a directory: %s" % raw)
        entries = sorted(
            "%s%s" % (child.name, "/" if child.is_dir() else "") for child in path.iterdir()
        )
        return ToolResult(ok=True, text="\n".join(entries), meta={"count": len(entries)})

    # -- call -------------------------------------------------------------- #
    def call(self, binding: ToolBinding, arguments: Dict[str, Any]) -> ToolResult:
        handler_id = str((binding.handler or {}).get("id") or "")
        handler = self._handlers.get(handler_id)
        if handler is None:
            return ToolResult(ok=False, error="unknown handler: %r" % handler_id)
        try:
            return handler(arguments)
        except Exception as exc:  # noqa: BLE001 - a handler must never kill the turn
            return ToolResult(ok=False, error="handler crashed: %s" % exc)


# --------------------------------------------------------------------------- #
# pipeline <-> tools
# --------------------------------------------------------------------------- #
def bindings_from_tools_config(config: Dict[str, Any]) -> List[ToolBinding]:
    bindings: List[ToolBinding] = []
    for raw in config.get("bindings") or []:
        if not isinstance(raw, dict) or not raw.get("enabled", True):
            continue
        bindings.append(
            ToolBinding(
                name=str(raw.get("name") or ""),
                description=str(raw.get("description") or ""),
                parameters=dict(raw.get("parameters") or {}),
                handler=dict(raw.get("handler") or {}),
                result_mode=str(raw.get("result_mode") or AS_TOOL_MESSAGE),
                enabled=bool(raw.get("enabled", True)),
            )
        )
    return bindings


def tool_schemas(bindings: List[ToolBinding]) -> List[Dict[str, Any]]:
    """OpenAI-shaped ``tools`` array."""
    return [
        {
            "type": "function",
            "function": {
                "name": binding.name,
                "description": binding.description,
                "parameters": binding.parameters or {"type": "object", "properties": {}},
            },
        }
        for binding in bindings
    ]


def parse_arguments(raw: str) -> Dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return {"__raw__": raw}
    return parsed if isinstance(parsed, dict) else {"__raw__": parsed}


# --------------------------------------------------------------------------- #
# simulated channel (models without native tool support)
# --------------------------------------------------------------------------- #
TOOL_BLOCK = re.compile(r"```tool\s*(\{[\s\S]*?\})\s*```")


def simulated_instruction(bindings: List[ToolBinding], required: bool = False) -> str:
    """Teach the text protocol. Kept short: long instructions dilute the preset."""
    lines = [
        "你可以调用下列工具。需要调用时**只输出一个**代码块，不要再写别的内容：",
        "```tool",
        '{"name": "<工具名>", "args": { ... }}',
        "```",
        "",
        "可用工具：",
    ]
    for binding in bindings:
        lines.append("- %s: %s" % (binding.name, binding.description or "（无描述）"))
    lines.append("")
    if required:
        lines.append("**每次回复都必须先调用工具**，不得直接输出正文；工具结果返回后再继续。")
    else:
        lines.append("收到工具结果后我会再让你继续，届时再给出最终答复。")
    return "\n".join(lines)


def parse_tool_blocks(text: str) -> List[Dict[str, Any]]:
    """Extract ```tool {...}``` blocks as ``[{"name":..., "args":{...}}]``."""
    found: List[Dict[str, Any]] = []
    for match in TOOL_BLOCK.finditer(text or ""):
        try:
            payload = json.loads(match.group(1))
        except json.JSONDecodeError:
            continue
        if not isinstance(payload, dict):
            continue
        name = str(payload.get("name") or "")
        if not name:
            continue
        args = payload.get("args")
        found.append({"name": name, "args": args if isinstance(args, dict) else {}})
    return found
