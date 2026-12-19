"""Self-contained synthetic ST presets used by engine regression tests."""

from __future__ import annotations

import copy


def sample_st_preset(*, with_prefill: bool = True) -> dict:
    """Synthetic ST preset spanning all 6 semantic buckets across chatHistory."""
    preset = {
        "name": "Sample ST Preset" if with_prefill else "Sample ST Preset Base",
        "temperature": 0.9,
        "frequency_penalty": 0.1,
        "presence_penalty": 0.2,
        "top_p": 0.95,
        "top_k": 40,
        "openai_max_tokens": 2048,
        "squash_system_messages": False,
        "assistant_prefill": "<content>" if with_prefill else "",
        "prompts": [
            {
                "identifier": "core_pre",
                "name": "🗺️ 世界设定",
                "role": "system",
                "content": "{{// comment block}}世界={{setvar::realm::云境}} 角色={{char}} 用户={{user}} 文件={{current_chapter_file}}",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "style_pre",
                "name": "🎨 前置文风",
                "role": "system",
                "content": "目标字数={{target_length}} 视角={{perspective_rules}} 骰子={{roll 20}}",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "tx_pre",
                "name": "📚 会话转录开始",
                "role": "user",
                "content": "<transcript>{{getvar::realm}}</transcript>",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "chatHistory",
                "name": "Chat History",
                "role": "system",
                "content": "",
                "injection_position": None,
                "injection_depth": None,
            },
            {
                "identifier": "tx_post",
                "name": "📁 会话转录结束",
                "role": "user",
                "content": "</transcript>",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "policy_post",
                "name": "⚖️ 规则约束",
                "role": "system",
                "content": "遵守叙事规则，会话={{conversation_id}}，通道={{ipc_pipe_name}}。",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "style_post",
                "name": "✍️ 后置文风",
                "role": "assistant",
                "content": "延续{{getvar::realm}}氛围，目标字数={{target_length}}。",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "core_post",
                "name": "🎬 场景推进",
                "role": "system",
                "content": "保持节奏，参考字数={{target_length}}。",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "tool_post",
                "name": "🛠️ 工具说明",
                "role": "system",
                "content": "工具模式说明，额外参考={{target_length}}。",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "noise_post",
                "name": "🎲 随机扰动",
                "role": "system",
                "content": "抽签={{random::alpha::beta::gamma}} 骰子={{roll 100}}",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "disabled_block",
                "name": "🚫 已禁用模块",
                "role": "system",
                "content": "DISABLED_CONTENT_SHOULD_NOT_EMIT",
                "injection_position": 0,
                "injection_depth": 4,
            },
        ],
        "prompt_order": [
            {
                "character_id": 100000,
                "order": [
                    {"identifier": "core_pre", "enabled": True},
                    {"identifier": "style_pre", "enabled": True},
                    {"identifier": "tx_pre", "enabled": True},
                    {"identifier": "chatHistory", "enabled": True},
                    {"identifier": "tx_post", "enabled": True},
                    {"identifier": "policy_post", "enabled": True},
                    {"identifier": "style_post", "enabled": True},
                    {"identifier": "core_post", "enabled": True},
                    {"identifier": "tool_post", "enabled": True},
                    {"identifier": "noise_post", "enabled": True},
                    {"identifier": "disabled_block", "enabled": False},
                ],
            }
        ],
        "extensions": {
            "SPreset": {
                "RegexBinding": {
                    "regexes": [
                        {
                            "scriptName": "Strip Think",
                            "findRegex": "/<think>[\\s\\S]*?<\\/think>/g",
                            "replaceString": "",
                            "placement": [2],
                            "promptOnly": True,
                            "markdownOnly": False,
                            "disabled": False,
                        }
                    ]
                }
            }
        },
    }
    if not with_prefill:
        preset["prompts"] = [
            p for p in preset["prompts"] if p["identifier"] not in ("tool_post", "noise_post")
        ]
        preset["prompt_order"][0]["order"] = [
            o for o in preset["prompt_order"][0]["order"]
            if o["identifier"] not in ("tool_post", "noise_post")
        ]
    return copy.deepcopy(preset)
