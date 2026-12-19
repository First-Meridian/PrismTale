"""Tests for V2 Milestone A engine features: classic_chat, ST 100001/markers/@D, and new ST macros."""

from __future__ import annotations

from datetime import datetime
import random

from prompt_engine import (
    Fragment,
    Injection,
    Layer,
    MacroEngine,
    Pipeline,
    PROTOCOL_CLASSIC_CHAT,
    assemble,
    build_pipeline,
    export_st,
    inspect_st_preset,
    pick_order,
    render_turn_macros,
)


def test_pick_order_prefers_100001_over_100000_when_unspecified():
    preset = {
        "prompts": [
            {"identifier": "a", "name": "A", "role": "system", "content": "A"},
            {"identifier": "b", "name": "B", "role": "system", "content": "B"},
        ],
        "prompt_order": [
            {"character_id": 100000, "order": [{"identifier": "a", "enabled": True}, {"identifier": "b", "enabled": False}]},
            {"character_id": 100001, "order": [{"identifier": "b", "enabled": True}, {"identifier": "a", "enabled": False}]},
        ],
    }
    assert [x["identifier"] for x in pick_order(preset)] == ["b", "a"]
    assert [x["identifier"] for x in pick_order(preset, 100000)] == ["a", "b"]
    diag = inspect_st_preset(preset)
    assert diag["chosen_character_id"] == 100001
    assert diag["available_character_ids"] == [100000, 100001]


def test_st_import_maps_markers_preserves_depth_and_extracts_regexes():
    preset = {
        "name": "Community RP Preset",
        "temperature": 1.1,
        "top_p": 0.92,
        "top_k": 40,
        "min_p": 0.05,
        "repetition_penalty": 1.08,
        "openai_max_tokens": 8192,
        "openai_max_context": 131072,
        "stream_openai": False,
        "squash_system_messages": False,
        "assistant_prefill": "<story>",
        "prompts": [
            {"identifier": "main", "name": "Main Prompt", "role": "system", "content": "You are a storyteller.", "injection_position": 0},
            {"identifier": "worldInfoBefore", "name": "World Info (before)", "role": "system", "content": "", "marker": True},
            {"identifier": "personaDescription", "name": "Persona", "role": "system", "content": "", "marker": True},
            {"identifier": "charDescription", "name": "Char Description", "role": "system", "content": "", "marker": True},
            {"identifier": "charPersonality", "name": "Char Personality", "role": "system", "content": "", "marker": True},
            {"identifier": "scenario", "name": "Scenario", "role": "system", "content": "", "marker": True},
            {"identifier": "dialogueExamples", "name": "Chat Examples", "role": "system", "content": "", "marker": True},
            {"identifier": "worldInfoAfter", "name": "World Info (after)", "role": "system", "content": "", "marker": True},
            {"identifier": "chatHistory", "name": "Chat History", "role": "system", "content": "", "marker": True},
            {
                "identifier": "depth_jb",
                "name": "深度破限 @D1",
                "role": "system",
                "content": "Stay in character. {{lastUserMessage}}",
                "injection_position": 1,
                "injection_depth": 1,
                "injection_order": 50,
            },
            {
                "identifier": "depth_d0",
                "name": "尾部提醒 @D0",
                "role": "user",
                "content": "Continue naturally.",
                "injection_position": 1,
                "injection_depth": 0,
                "injection_order": 200,
            },
        ],
        "prompt_order": [
            {
                "character_id": 100001,
                "order": [
                    {"identifier": "main", "enabled": True},
                    {"identifier": "worldInfoBefore", "enabled": True},
                    {"identifier": "personaDescription", "enabled": True},
                    {"identifier": "charDescription", "enabled": True},
                    {"identifier": "charPersonality", "enabled": True},
                    {"identifier": "scenario", "enabled": True},
                    {"identifier": "dialogueExamples", "enabled": True},
                    {"identifier": "worldInfoAfter", "enabled": True},
                    {"identifier": "chatHistory", "enabled": True},
                    {"identifier": "depth_jb", "enabled": True},
                    {"identifier": "depth_d0", "enabled": True},
                ],
            }
        ],
        "extensions": {
            "regex_scripts": [
                {
                    "scriptName": "Clean CoT",
                    "findRegex": "/<think>[\\s\\S]*?<\\/think>/g",
                    "replaceString": "",
                    "placement": [2],
                    "promptOnly": True,
                    "markdownOnly": False,
                    "minDepth": 0,
                    "maxDepth": 10,
                    "trimStrings": ["<think>"],
                    "disabled": False,
                }
            ]
        },
    }

    pipe = build_pipeline(preset, default_protocol=PROTOCOL_CLASSIC_CHAT, honour_squash=True)
    pipe.validate()
    assert pipe.protocol == PROTOCOL_CLASSIC_CHAT
    assert pipe.stream is False
    assert pipe.params["min_p"] == 0.05
    assert pipe.params["repetition_penalty"] == 1.08
    assert pipe.params["context_window"] == 131072
    assert pipe.params["max_tokens"] == 8192

    by_field = {f.fill_field: f for f in pipe.fragments() if f.fill_field}
    assert set(by_field) == {
        "world_info_before",
        "user_profile",
        "char_description",
        "char_personality",
        "char_scenario",
        "dialogue_examples",
        "world_info_after",
    }

    depth_frags = [f for f in pipe.fragments() if f.injection and f.injection.mode == "depth"]
    assert len(depth_frags) == 2
    by_origin_id = {f.origin.get("identifier"): f for f in depth_frags}
    assert by_origin_id["depth_jb"].injection == Injection(mode="depth", anchor="", depth=1, order=50)
    assert by_origin_id["depth_d0"].injection == Injection(mode="depth", anchor="", depth=0, order=200)

    rules = pipe.postprocess["rules"]
    assert len(rules) == 1
    assert rules[0]["name"] == "Clean CoT"
    assert rules[0]["min_depth"] == 0
    assert rules[0]["max_depth"] == 10
    assert rules[0]["trim_strings"] == ["<think>"]

    # Round-trip export preserves depth, order, stream, and protocol metadata
    exported = export_st(pipe)
    reimported = build_pipeline(exported)
    assert reimported.protocol == PROTOCOL_CLASSIC_CHAT
    assert reimported.stream is False
    re_depth = {f.origin.get("identifier"): f.injection for f in reimported.fragments() if f.injection and f.injection.mode == "depth"}
    assert re_depth["depth_jb"] == Injection(mode="depth", anchor="", depth=1, order=50)


def test_classic_chat_assembly_places_history_depth_and_prefill():
    pipe = Pipeline(
        id="p_classic",
        name="Classic",
        protocol=PROTOCOL_CLASSIC_CHAT,
        prefill={"enabled": True, "text": "<narration>"},
        layers=[
            Layer(
                id="sys",
                name="System",
                injection=Injection(mode="anchor", anchor="pre_history"),
                fragments=[
                    Fragment(id="f_sys", name="Main", role="system", content="Be vivid.", order=0),
                    Fragment(id="f_ctx", name="History", fill_field="conversation_context", order=1),
                ],
            ),
            Layer(
                id="post",
                name="Post",
                injection=Injection(mode="anchor", anchor="post_history"),
                fragments=[
                    Fragment(
                        id="f_d1",
                        name="D1",
                        role="system",
                        content="Focus on: {{lastUserMessage}}",
                        injection=Injection(mode="depth", depth=1, order=10),
                        order=2,
                    ),
                ],
            ),
        ],
    )
    history = [
        {"id": "m1", "role": "assistant", "content": "Welcome to the harbor."},
        {"id": "m2", "role": "user", "content": "Look at the lighthouse."},
    ]
    res = assemble(pipe, history, seed=42, protocol=PROTOCOL_CLASSIC_CHAT)
    roles = [m.role for m in res.messages]
    contents = [m.content for m in res.messages]
    # [system(Main), assistant(m1), system(D1 at depth 1), user(m2), assistant(<narration>)]
    assert roles == ["system", "assistant", "system", "user", "assistant"]
    assert contents[1] == "Welcome to the harbor."
    assert contents[2] == "Focus on: Look at the lighthouse."
    assert contents[3] == "Look at the lighthouse."
    assert contents[4] == "<narration>"


def test_st_macros_trim_dice_pick_globalvars_and_turn_passthrough():
    eng = MacroEngine(
        random.Random(42),
        user="Alice",
        char="Bob",
        now=datetime(2026, 12, 20, 9, 5, 30),
        card_fields={"persona": "Traveler", "description": "Tall", "scenario": "Rainy inn"},
        preserve_turn_macros=True,
    )
    assert eng.render("Hello   {{trim}}  \n World") == "HelloWorld"
    assert eng.render("Line1{{newline}}Line2") == "Line1\nLine2"
    roll_val = int(eng.render("{{roll 2d6+3}}"))
    assert 5 <= roll_val <= 15
    assert eng.render("{{pick::red::blue::green}}") == eng.render("{{pick::red::blue::green}}")
    assert eng.render("{{isodate}} {{isotime}} {{weekday}}") == "2026-12-20 09:05:30 Sunday"
    assert eng.render("{{setvar::hp::10}}{{addvar::hp::5}}{{subvar::hp::2}}={{getvar::hp}}") == "1513=13"
    assert eng.render("{{setglobalvar::gold::100}}{{addglobalvar::gold::25}}={{getglobalvar::gold}}") == "125=125"
    assert eng.render("{{persona}}/{{description}}/{{scenario}}") == "Traveler/Tall/Rainy inn"
    # Turn-dynamic macro preserved verbatim during freeze compilation
    frozen_text = eng.render("Last: {{lastUserMessage}}")
    assert frozen_text == "Last: {{lastUserMessage}}"
    assert eng.unknown == {}

    # Resolved dynamically at turn time without modifying frozen snapshot
    final = render_turn_macros(
        [{"role": "system", "content": frozen_text}, {"role": "user", "content": "Hello {{lastUserMessage}}", "source_ids": ["<history>"]}],
        history=[{"id": "u1", "role": "user", "content": "Open the gate"}],
    )
    assert final[0]["content"] == "Last: Open the gate"
    assert final[1]["content"] == "Hello {{lastUserMessage}}"  # real history untouched
