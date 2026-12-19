"""Frozen enums and defaults.

Values are locked by docs/CALIBRATION-M-1.md §1. Changing one of these is a
breaking change for saved pipelines, so it needs a schema bump, not a patch.
"""

from __future__ import annotations

from datetime import datetime
from typing import Dict

SCHEMA = "loom.pipeline/1"

# -- roles ------------------------------------------------------------------ #
ROLE_SYSTEM = "system"
ROLE_USER = "user"
ROLE_ASSISTANT = "assistant"
ROLES = (ROLE_SYSTEM, ROLE_USER, ROLE_ASSISTANT)

FILL_FIELDS = (
    "",
    "user_profile",
    "character_profiles",
    "world_background",
    "writing_style",
    "conversation_context",
    "reply_instruction",
    "turn_direction",
    "reply_revision",
)
GUIDANCE_FIELDS = ("turn_direction", "reply_revision")
UNFROZEN_FIELDS = ("reply_instruction", "turn_direction", "reply_revision")
GUIDANCE_PLACEHOLDERS = {
    "turn_direction": ("guidance",),
    "reply_revision": ("draft", "guidance"),
}

# -- injection -------------------------------------------------------------- #
MODE_ANCHOR = "anchor"
MODE_DEPTH = "depth"
MODE_ORDERED = "ordered"
INJECTION_MODES = (MODE_ANCHOR, MODE_DEPTH, MODE_ORDERED)

ANCHOR_START = "start"
ANCHOR_PRE_HISTORY = "pre_history"
ANCHOR_POST_HISTORY = "post_history"
ANCHOR_END = "end"
# `before_last_user` is deliberately absent: v1 dropped it rather than ship an
# anchor that does nothing. Re-adding it needs a new entry here + real semantics.
ANCHORS = (ANCHOR_START, ANCHOR_PRE_HISTORY, ANCHOR_POST_HISTORY, ANCHOR_END)

COLLAPSE_SYSTEM = "system"
COLLAPSE_NEVER = "never"
COLLAPSE_AUTO = "auto"
COLLAPSES = (COLLAPSE_SYSTEM, COLLAPSE_NEVER, COLLAPSE_AUTO)

# -- postprocess ------------------------------------------------------------ #
PLACEMENT_USER_INPUT = 1
PLACEMENT_AI_OUTPUT = 2
PLACEMENT_SLASH_COMMAND = 3
PLACEMENTS = (PLACEMENT_USER_INPUT, PLACEMENT_AI_OUTPUT, PLACEMENT_SLASH_COMMAND)

# -- tools ------------------------------------------------------------------ #
TOOLS_NATIVE = "native"
TOOLS_SIMULATED = "simulated"
TOOLS_OFF = "off"
TOOLS_MODES = (TOOLS_NATIVE, TOOLS_SIMULATED, TOOLS_OFF)

RESULT_MODE_AS_REPLY = "as_reply"
RESULT_MODE_AS_TOOL_MESSAGE = "as_tool_message"
RESULT_MODES = (RESULT_MODE_AS_REPLY, RESULT_MODE_AS_TOOL_MESSAGE)

# -- assembly report states ------------------------------------------------- #
STATE_EMITTED = "emitted"
STATE_SKIPPED = "skipped"
STATE_EMPTY = "empty"
STATE_HISTORY = "history"

# -- SillyTavern source specifics ------------------------------------------- #
#: block whose position splits prompt_order into pre/post history groups
HISTORY_BLOCK_ID = "chatHistory"
#: blocks ST treats as always-on regardless of prompt_order toggles
ALWAYS_ON = frozenset(
    {"chatHistory", "worldInfoBefore", "worldInfoAfter", "personaDescription"}
)
#: block-name emoji prefixes -> tags heuristic (PRESET-SPEC §6)
TAG_PREFIXES = (
    (("⚖️", "🛡️", "🚫", "🔒"), ("policy",)),
    (("🎲", "🏁"), ("noise", "jailbreak")),
    (("🖥️", "🛠️", "🏷️", "📦", "⚡", "📥"), ("tool",)),
    (("🎨", "✍️", "📏", "🌐"), ("style",)),
)

# -- defaults --------------------------------------------------------------- #
DEFAULT_USER_NAME = "User"
DEFAULT_CHAR_NAME = "Assistant"

#: NOT defaults. Injected by nobody unless a caller wants them (``--var`` or
#: ``Pipeline.vars``). The reference renderer hardcoded these three to make its
#: report look nice, but ST presets carry no vars field -- so the seed=42 baselines
#: were produced in a zero-injection state, and that is the state we keep
#: (CALIBRATION-M-1 D-7 裁定).
DEFAULT_SEED_VARS: Dict[str, str] = {}

#: example values worth pasting into ``--var`` / a Pipeline; not injected
EXAMPLE_VARS = {
    "current_chapter_file": "chapters/current.md",
    "target_length": "3500",
    "perspective_rules": "- 锁定第三人称有限视角，只呈现当前视点人物的可见范围。",
}

#: frozen clock so {{date}}/{{time}} never break determinism (invariant 1).
#: Matches the reference renderer's hardcoded values exactly.
DEFAULT_NOW = datetime(2026, 1, 1, 12, 0, 0)
