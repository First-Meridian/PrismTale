"""Pure-Python prompt preset engine: macro evaluation + deterministic assembly.

Stdlib only. No fastapi / sqlmodel / httpx / pydantic (ARCHITECTURE §2.3).
"""

from .assembly import (
    AssemblyResult,
    BlockReport,
    Message,
    assemble,
    assemble_from_st,
    format_guidance,
    merge_by_role,
)
from .constants import SCHEMA
from .macros import MAX_MACRO_DEPTH, MacroEngine, MacroTrace
from .shape import to_anthropic, to_gemini, to_openai
from .spec import Fragment, Injection, Layer, Pipeline, SpecError
from .st_import import (
    build_pipeline,
    build_sequence,
    classify,
    export_st,
    pick_order,
    split_at_history,
)

__version__ = "0.2.0"

__all__ = [
    "SCHEMA",
    "AssemblyResult",
    "BlockReport",
    "Message",
    "assemble",
    "assemble_from_st",
    "format_guidance",
    "merge_by_role",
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
    "build_sequence",
    "build_pipeline",
    "export_st",
    "classify",
    "split_at_history",
]
