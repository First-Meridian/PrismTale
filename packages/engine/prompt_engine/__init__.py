"""Pure-Python prompt preset engine: macro evaluation + deterministic assembly.

Stdlib only. No fastapi / sqlmodel / httpx / pydantic (ARCHITECTURE §2.3).
"""

from .assembly import (
    AssemblyResult,
    BlockReport,
    Message,
    assemble,
    assemble_from_st,
    build_turn_context,
    format_guidance,
    merge_by_role,
    render_turn_macros,
)
from .constants import (
    MACRO_MODE_LENIENT,
    MACRO_MODE_STRICT,
    PROTOCOL_CLASSIC_CHAT,
    PROTOCOL_TOOL_CONTEXT,
    SCHEMA,
    TURN_DYNAMIC_MACROS,
)
from .macros import MAX_MACRO_DEPTH, MacroEngine, MacroTrace
from .shape import to_anthropic, to_gemini, to_openai
from .spec import Fragment, Injection, Layer, Pipeline, SpecError
from .st_import import (
    build_pipeline,
    build_sequence,
    classify,
    export_st,
    inspect_st_preset,
    pick_order,
    resolve_order_entry,
    split_at_history,
)

__version__ = "0.2.0"

__all__ = [
    "SCHEMA",
    "PROTOCOL_TOOL_CONTEXT",
    "PROTOCOL_CLASSIC_CHAT",
    "MACRO_MODE_LENIENT",
    "MACRO_MODE_STRICT",
    "TURN_DYNAMIC_MACROS",
    "AssemblyResult",
    "BlockReport",
    "Message",
    "assemble",
    "assemble_from_st",
    "build_turn_context",
    "format_guidance",
    "merge_by_role",
    "render_turn_macros",
    "MacroEngine",
    "MacroTrace",
    "MAX_MACRO_DEPTH",
    "to_openai",
    "to_gemini",
    "to_anthropic",
    "Pipeline",
    "Layer",
    "Fragment",
    "Injection",
    "SpecError",
    "pick_order",
    "resolve_order_entry",
    "build_sequence",
    "build_pipeline",
    "inspect_st_preset",
    "export_st",
    "classify",
    "split_at_history",
]
