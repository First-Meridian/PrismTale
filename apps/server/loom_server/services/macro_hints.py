"""A small dictionary for macros that hosts (not SillyTavern) are expected to fill.

SillyTavern's own builtins resolve inside the engine; these are the placeholders an
imported preset carries because it was written for a different host app. Knowing what
each one *means* is the difference between "22 unknown macros" and a two-minute fix.
"""

from __future__ import annotations

from typing import Any, Dict, List

HINTS: Dict[str, Dict[str, str]] = {
    "current_chapter_file": {
        "description": "当前章节正文的文件路径（预览/写入用）",
        "example": "chapters/chapter_01.md",
    },
    "target_length": {
        "description": "期望的单次正文长度（字数）",
        "example": "3000",
    },
    "conversation_id": {
        "description": "会话/对话的稳定标识，用于日志与外部对账",
        "example": "conv_20261112_001",
    },
    "perspective_rules": {
        "description": "叙事视角与限知范围",
        "example": "第三人称限知，只跟随主角",
    },
    "ipc_pipe_name": {
        "description": "宿主进程间通信的管道名",
        "example": "loom_ipc",
    },
    "scene_id": {
        "description": "当前场景编号，便于分镜与回溯",
        "example": "scene_012",
    },
    "outline_file": {
        "description": "大纲文件路径",
        "example": "outline/main.md",
    },
    "style_guide_file": {
        "description": "文风指南文件路径",
        "example": "rules/writing_guidelines.md",
    },
    "character_card": {
        "description": "角色卡内容或路径",
        "example": "characters/heroine.md",
    },
    "world_rules": {
        "description": "世界观设定摘要",
        "example": "低魔东方，雨多山多",
    },
}


def items() -> List[Dict[str, str]]:
    return [
        {"name": name, **hint}
        for name, hint in sorted(HINTS.items())
    ]


def lookup(name: str) -> Dict[str, Any]:
    return HINTS.get(name, {})
