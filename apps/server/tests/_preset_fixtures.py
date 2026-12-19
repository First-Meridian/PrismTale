"""Self-contained preset fixtures for server tests (no external presets/ files required)."""

from __future__ import annotations

import copy

from prompt_engine import Fragment, Injection, Layer, Pipeline, build_pipeline


def sample_default_pipeline() -> Pipeline:
    return Pipeline(
        id="pipe_default",
        name="Default",
        version=1,
        layers=[
            Layer(
                id="layer_identity",
                name="对话规则",
                enabled=True,
                injection=Injection(mode="anchor", anchor="start"),
                collapse="system",
                fragments=[
                    Fragment(
                        id="frag_persona",
                        name="角色设定",
                        role="system",
                        content="根据提供的用户身份与参与角色资料进行对话，保持人物设定一致。",
                        enabled=True,
                        order=0,
                    )
                ],
            ),
            Layer(
                id="layer_materials",
                name="创作资料",
                enabled=True,
                injection=Injection(mode="anchor", anchor="pre_history"),
                collapse="never",
                fragments=[
                    Fragment(id="frag_user", name="用户身份", fill_field="user_profile", order=1),
                    Fragment(id="frag_chars", name="参与角色", fill_field="character_profiles", order=2),
                    Fragment(id="frag_world", name="世界观与背景设定", fill_field="world_background", order=3),
                    Fragment(id="frag_style", name="文风及示例", fill_field="writing_style", order=4),
                ],
            ),
        ],
    )


def sample_st_preset(*, with_prefill: bool = True) -> dict:
    preset = {
        "name": "Sample Preset Full" if with_prefill else "Sample Preset Base",
        "temperature": 0.9,
        "frequency_penalty": 0.0,
        "presence_penalty": 0.0,
        "top_p": 0.95,
        "openai_max_tokens": 2048,
        "squash_system_messages": False,
        "assistant_prefill": "<content>" if with_prefill else "",
        "prompts": [
            {
                "identifier": "core_pre",
                "name": "🗺️ 世界设定",
                "role": "system",
                "content": "{{// comment}}设定={{setvar::realm::云境}} 角色={{char}} 用户={{user}} 文件={{current_chapter_file}}",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "style_pre",
                "name": "🎨 前置文风",
                "role": "system",
                "content": "字数={{target_length}} 视角={{perspective_rules}} 骰子={{roll 20}}",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "tx_pre",
                "name": "📚 转录起点",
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
                "name": "📁 转录终点",
                "role": "user",
                "content": "</transcript>",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "policy_post",
                "name": "⚖️ 规则约束",
                "role": "system",
                "content": "遵守叙事规则，会话={{conversation_id}}，通道={{ipc_pipe_name}}，保持剧情连贯与细节丰富。",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "style_post",
                "name": "✍️ 后置文风",
                "role": "assistant",
                "content": "延续{{getvar::realm}}氛围，避免重复套话。",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "core_post",
                "name": "🎬 场景推进",
                "role": "system",
                "content": "推动情节自然展开，参考字数={{target_length}}。",
                "injection_position": 0,
                "injection_depth": 4,
            },
            {
                "identifier": "tool_post",
                "name": "🛠️ 工具说明",
                "role": "system",
                "content": "按结构提交回复。",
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
                "name": "🚫 停用模块",
                "role": "system",
                "content": "DISABLED_SHOULD_NOT_EMIT",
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


def sample_gate_probe_st() -> dict:
    return {
        "name": "Gate Probe",
        "temperature": 1,
        "frequency_penalty": 0,
        "presence_penalty": 0,
        "top_p": 1,
        "openai_max_tokens": 1000,
        "squash_system_messages": True,
        "assistant_prefill": "",
        "prompts": [
            {"identifier": "main", "name": "A · 起点块", "role": "system",
             "content": "[A] 标记={{setvar::tag::K7}}定值={{roll 10}}",
             "injection_position": 0, "injection_depth": 4},
            {"identifier": "enhanceDefinitions", "name": "B · 先例块", "role": "assistant",
             "content": "[B] 继承={{getvar::tag}}",
             "injection_position": 0, "injection_depth": 4},
            {"identifier": "chatHistory", "name": "Chat History", "role": "system",
             "content": "", "injection_position": None, "injection_depth": None},
            {"identifier": "probe_u1", "name": "C · 历史后 user", "role": "user",
             "content": "[C] 抽签={{random::alpha::beta::gamma}} 读者={{user}} 角色={{char}}",
             "injection_position": 0, "injection_depth": 4},
            {"identifier": "probe_s1", "name": "D · 历史后 system", "role": "system",
             "content": "[D] {{// 注释 }}尾注={{getvar::tag}} 未知宏={{mystery_key}}",
             "injection_position": 0, "injection_depth": 4},
            {"identifier": "probe_off", "name": "E · 应被跳过", "role": "system",
             "content": "[E] SHOULD_NOT_APPEAR",
             "injection_position": 0, "injection_depth": 4},
        ],
        "prompt_order": [
            {"character_id": 100000, "order": [
                {"identifier": "main", "enabled": True},
                {"identifier": "enhanceDefinitions", "enabled": True},
                {"identifier": "chatHistory", "enabled": True},
                {"identifier": "probe_u1", "enabled": True},
                {"identifier": "probe_s1", "enabled": True},
                {"identifier": "probe_off", "enabled": False},
            ]}
        ],
        "extensions": {},
    }


def sample_full_pipeline() -> Pipeline:
    return build_pipeline(sample_st_preset(with_prefill=True), pipeline_id="pipe_sample_full", name="Sample Preset Full")


def sample_base_pipeline() -> Pipeline:
    return build_pipeline(sample_st_preset(with_prefill=False), pipeline_id="pipe_sample_base", name="Sample Preset Base")
