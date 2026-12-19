"""App-level assembly defaults that must not leak into the engine.

The engine already treats an unset ``system_mode`` as ``keep``; this module exists
so the *app* could pick a different default without touching engine semantics or
the SillyTavern byte-identical baselines. It currently keeps the engine behaviour:
system blocks stay where the preset put them. A preset (or the Composer switch)
sets ``"merge"`` to fold them into one leading block for backends that only read
``messages[0]``.
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from prompt_engine import Pipeline

DEFAULT_SYSTEM_MODE = "keep"


def apply_app_defaults(pipeline: Pipeline, spec: Optional[Dict[str, Any]]) -> Pipeline:
    """Fill the app default only when the preset does not pin a choice."""
    if pipeline.system_mode is None:
        pipeline.system_mode = DEFAULT_SYSTEM_MODE
    return pipeline
