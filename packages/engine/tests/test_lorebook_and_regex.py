"""Unit tests for pure-Python Lorebook and multi-scope Regex engines."""

from __future__ import annotations

from prompt_engine import (
    Fragment,
    Injection,
    Layer,
    LOGIC_AND_ALL,
    LOGIC_AND_ANY,
    LOGIC_NOT_ALL,
    LOGIC_NOT_ANY,
    Lorebook,
    LorebookConfig,
    LoreEntry,
    LoreEntryState,
    POS_AFTER_CHAR,
    POS_AT_DEPTH,
    POS_BEFORE_CHAR,
    POS_OUTLET,
    Pipeline,
    RegexRule,
    apply_regex_rules,
    apply_regex_to_history,
    assemble,
    evaluate_lorebooks,
    from_st_regex_scripts,
    from_st_world_info,
    render_turn_macros,
    to_st_regex_script,
    to_st_world_info,
)
from prompt_engine.constants import (
    PLACEMENT_AI_OUTPUT,
    PLACEMENT_REASONING,
    PLACEMENT_USER_INPUT,
    PLACEMENT_WORLD_INFO,
)


def test_st_world_info_and_ccv3_character_book_round_trip():
    st_wi = {
        "name": "雾港档案",
        "scan_depth": 6,
        "token_budget": 1024,
        "recursive_scanning": True,
        "entries": {
            "0": {
                "uid": 0,
                "key": ["钟楼", "/clock\\s*tower/i"],
                "keysecondary": ["雨夜"],
                "comment": "雾港钟楼",
                "content": "雾港最高的石砌钟楼。",
                "constant": False,
                "selective": True,
                "selectiveLogic": LOGIC_AND_ANY,
                "order": 120,
                "position": POS_AT_DEPTH,
                "depth": 2,
                "role": 0,
                "sticky": 2,
                "cooldown": 3,
                "delay": 1,
                "disable": False,
            }
        },
    }
    book = from_st_world_info(st_wi)
    assert book.name == "雾港档案"
    assert book.config.scan_depth == 6
    assert len(book.entries) == 1
    e = book.entries[0]
    assert e.keys == ["钟楼", "/clock\\s*tower/i"]
    assert e.secondary_keys == ["雨夜"]
    assert e.position == POS_AT_DEPTH and e.depth == 2
    assert e.sticky == 2 and e.cooldown == 3 and e.delay == 1

    exported = to_st_world_info(book)
    reimported = from_st_world_info(exported)
    assert reimported.entries[0].content == e.content
    assert reimported.entries[0].position == POS_AT_DEPTH
    assert reimported.entries[0].sticky == 2

    # CCv3 list-style character_book with string position and extensions
    ccv3_book = {
        "name": "角色内嵌书",
        "entries": [
            {
                "id": 7,
                "name": "秘密组织",
                "keys": ["灰鸦"],
                "content": "地下情报网。",
                "enabled": True,
                "priority": 200,
                "position": "after_char",
                "extensions": {"outlet_name": "lore_slot"},
            }
        ],
    }
    parsed = from_st_world_info(ccv3_book)
    assert parsed.entries[0].uid == 7
    assert parsed.entries[0].order == 200
    assert parsed.entries[0].position == POS_AFTER_CHAR


def test_selective_logic_whole_word_and_regex_keys():
    entries = [
        LoreEntry(id="e_and_any", uid=1, comment="AND_ANY", keys=["cat"], secondary_keys=["black", "white"],
                  selective_logic=LOGIC_AND_ANY, match_whole_words=True, content="A"),
        LoreEntry(id="e_not_any", uid=2, comment="NOT_ANY", keys=["雾港"], secondary_keys=["晴天"],
                  selective_logic=LOGIC_NOT_ANY, match_whole_words=True, content="B"),
        LoreEntry(id="e_and_all", uid=3, comment="AND_ALL", keys=["/magic\\d+/i"], secondary_keys=["fire", "ice"],
                  selective_logic=LOGIC_AND_ALL, content="C"),
        LoreEntry(id="e_not_all", uid=4, comment="NOT_ALL", keys=["剑"], secondary_keys=["断", "锈"],
                  selective_logic=LOGIC_NOT_ALL, content="D"),
    ]
    book = Lorebook(id="b1", name="Test", entries=entries)
    # "caterpillar" must NOT match whole word "cat"
    res1 = evaluate_lorebooks([book], [{"role": "user", "content": "A caterpillar in 雾港 with MAGIC9 fire and 断剑"}])
    hit_ids = {row["entry_id"] for row in res1.trace["activated"]}
    assert "e_and_any" not in hit_ids
    assert "e_not_any" in hit_ids
    assert "e_and_all" not in hit_ids
    assert "e_not_all" in hit_ids

    res2 = evaluate_lorebooks([book], [{"role": "user", "content": "The white cat cast magic42 with fire and ice"}])
    hit_ids2 = {row["entry_id"] for row in res2.trace["activated"]}
    assert "e_and_any" in hit_ids2
    assert "e_and_all" in hit_ids2


def test_recursion_sticky_cooldown_delay_group_and_budget():
    book = Lorebook(
        id="b_adv",
        name="Advanced",
        config=LorebookConfig(scan_depth=2, token_budget=60, recursive_scanning=True, max_recursion_steps=3),
        entries=[
            LoreEntry(id="e_const", uid=1, comment="Const", constant=True, order=300, content="常驻设定"),
            LoreEntry(id="e_root", uid=2, comment="Root", keys=["钥匙"], order=200, sticky=2, cooldown=2,
                      content="指向密室的线索。"),
            LoreEntry(id="e_rec", uid=3, comment="Rec", keys=["密室"], order=150, delay_until_recursion=1,
                      content="密室藏着星图。"),
            LoreEntry(id="e_no_rec", uid=4, comment="Excluded", keys=["密室"], exclude_recursion=True, order=140,
                      content="不应被递归触发。"),
            LoreEntry(id="e_delayed", uid=5, comment="Delayed", keys=["钥匙"], delay=3, order=130,
                      content="第3轮才解锁。"),
            LoreEntry(id="e_grp1", uid=6, comment="G1", keys=["钥匙"], group="weather", group_weight=999, order=120,
                      content="暴雨"),
            LoreEntry(id="e_grp2", uid=7, comment="G2", keys=["钥匙"], group="weather", group_weight=1, order=119,
                      content="晴朗"),
            LoreEntry(id="e_huge", uid=8, comment="Huge", keys=["钥匙"], order=10,
                      content="超长背景设定。" * 40),
        ],
    )

    # Turn 1: trigger root -> recurses into e_rec, excludes e_no_rec, delays e_delayed, drops e_huge by budget
    r1 = evaluate_lorebooks([book], [{"role": "user", "content": "拿到钥匙"}], current_turn=1, seed=42)
    ids1 = [row["entry_id"] for row in r1.trace["activated"]]
    assert "e_const" in ids1 and "e_root" in ids1 and "e_rec" in ids1
    assert "e_no_rec" not in ids1
    assert any(d["entry_id"] == "e_delayed" for d in r1.trace["skipped_by_delay"])
    assert any(d["entry_id"] == "e_huge" for d in r1.trace["dropped_by_budget"])
    assert len(r1.trace["skipped_by_group"]) == 1
    assert r1.next_states["e_root"].sticky_until_turn == 3
    assert r1.next_states["e_root"].cooldown_until_turn == 5

    # Turn 2: no keyword, but e_root stays active via sticky!
    r2 = evaluate_lorebooks([book], [{"role": "user", "content": "闲聊"}], current_turn=2, seed=42, states=r1.next_states)
    assert any(row["entry_id"] == "e_root" and row["reason"] == "sticky" for row in r2.trace["activated"])

    # Turn 4: sticky expired (until 3), now in cooldown (until 5) even with keyword!
    r4 = evaluate_lorebooks([book], [{"role": "user", "content": "钥匙"}], current_turn=4, seed=42, states=r2.next_states)
    assert not any(row["entry_id"] == "e_root" for row in r4.trace["activated"])
    assert any(row["entry_id"] == "e_root" for row in r4.trace["skipped_by_cooldown"])
    assert any(row["entry_id"] == "e_delayed" for row in r4.trace["activated"])


def test_lorebook_integration_with_pipeline_assembly_and_outlet():
    book = Lorebook(
        id="b_pipe",
        name="PipeBook",
        entries=[
            LoreEntry(id="l_bef", uid=1, comment="Before", constant=True, position=POS_BEFORE_CHAR, content="LORE_BEFORE"),
            LoreEntry(id="l_aft", uid=2, comment="After", constant=True, position=POS_AFTER_CHAR, content="LORE_AFTER"),
            LoreEntry(id="l_dep", uid=3, comment="Depth", constant=True, position=POS_AT_DEPTH, depth=1, order=15, role=0, content="LORE_DEPTH_1"),
            LoreEntry(id="l_out", uid=4, comment="Outlet", constant=True, position=POS_OUTLET, outlet_name="codex", content="LORE_OUTLET_DATA"),
        ],
    )
    lore_res = evaluate_lorebooks([book], [{"role": "user", "content": "hello"}])
    pipeline = Pipeline(
        id="p1",
        name="P1",
        protocol="classic_chat",
        layers=[
            Layer(
                id="main",
                name="Main",
                collapse="never",
                fragments=[
                    Fragment(id="wi_b", name="WI Before", fill_field="world_info_before", order=0),
                    Fragment(id="char", name="Char", content="CHAR_BODY + {{outlet::codex}}", order=1),
                    Fragment(id="wi_a", name="WI After", fill_field="world_info_after", order=2),
                    Fragment(id="ctx", name="Ctx", fill_field="conversation_context", order=3),
                ],
            )
        ],
    )
    res = assemble(pipeline, [{"role": "user", "content": "hello"}], literal=True, protocol="classic_chat", lore_result=lore_res)
    msgs = render_turn_macros(
        [{"role": m.role, "content": m.content, "source_ids": m.source_ids} for m in res.messages],
        history=[{"role": "user", "content": "hello"}],
        outlets=lore_res.outlets,
    )
    contents = [m["content"] for m in msgs]
    assert contents[0] == "LORE_BEFORE"
    assert contents[1] == "CHAR_BODY + LORE_OUTLET_DATA"
    assert contents[2] == "LORE_AFTER"
    assert contents[3] == "LORE_DEPTH_1"
    assert contents[4] == "hello"


def test_regex_engine_placements_depths_macros_and_st_round_trip():
    st_scripts = [
        {
            "scriptName": "Strip Status On Older Prompts",
            "findRegex": "/<status>[\\s\\S]*?<\\/status>/gi",
            "replaceString": "",
            "placement": [PLACEMENT_AI_OUTPUT],
            "promptOnly": True,
            "markdownOnly": False,
            "minDepth": 1,
            "maxDepth": 5,
        },
        {
            "scriptName": "Highlight User Name With Match",
            "findRegex": "/{{user}}/g",
            "replaceString": "**{{match}}**",
            "trimStrings": ["!"],
            "placement": [PLACEMENT_AI_OUTPUT],
            "markdownOnly": True,
            "promptOnly": False,
            "substituteRegex": 2,
        },
        {
            "scriptName": "World Info Clean",
            "findRegex": "/\\[DRAFT\\]\\s*/g",
            "replaceString": "",
            "placement": [PLACEMENT_WORLD_INFO],
            "promptOnly": True,
        },
        {
            "scriptName": "Reasoning Clean",
            "findRegex": "/SECRET/g",
            "replaceString": "[REDACTED]",
            "placement": [PLACEMENT_REASONING],
            "markdownOnly": True,
        },
        {
            "scriptName": "User Input Tag",
            "findRegex": "/^\\/ooc\\s+/i",
            "replaceString": "[OOC] ",
            "placement": [PLACEMENT_USER_INPUT],
            "promptOnly": True,
        },
    ]
    rules = from_st_regex_scripts(st_scripts, owner_kind="global")
    assert len(rules) == 5
    exported = to_st_regex_script(rules[0])
    assert exported["minDepth"] == 1 and exported["maxDepth"] == 5 and exported["promptOnly"] is True

    history = [
        {"role": "assistant", "content": "<status>old</status>First reply"},  # depth=2 -> stripped
        {"role": "user", "content": "/ooc hello"},                           # depth=1 -> [OOC] hello
        {"role": "assistant", "content": "<status>latest</status>Newest"},   # depth=0 -> NOT stripped (min_depth=1)
    ]
    prompt_rows = apply_regex_to_history(history, rules, channel="prompt", user_name="A.B")
    assert prompt_rows[0]["content"] == "First reply"
    assert prompt_rows[1]["content"] == "[OOC] hello"
    assert prompt_rows[2]["content"] == "<status>latest</status>Newest"

    # Display channel: substituteRegex=2 safely escapes "A.B" (doesn't match "AXB")
    disp = apply_regex_rules("Hello A.B and AXB", rules, placement=PLACEMENT_AI_OUTPUT, channel="display", user_name="A.B")
    assert disp == "Hello **A.B** and AXB"

    # World Info placement=5 & Reasoning placement=6
    wi_clean = apply_regex_rules("[DRAFT] Secret Lore", rules, placement=PLACEMENT_WORLD_INFO, channel="prompt")
    assert wi_clean == "Secret Lore"
    rs_clean = apply_regex_rules("Internal SECRET plan", rules, placement=PLACEMENT_REASONING, channel="display")
    assert rs_clean == "Internal [REDACTED] plan"
