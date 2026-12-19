"""Unit tests for pure-Python session variables, safe EJS templates & UpdateVariable parser."""
from __future__ import annotations

import pytest
from prompt_engine import (
    TemplateExprError,
    add_var_path,
    apply_variable_macros,
    eval_template_expr,
    extract_variable_updates,
    get_var_path,
    merge_variables,
    render_conditional_template,
    render_turn_macros,
    set_var_path,
    unset_var_path,
)


def test_dot_path_store_and_macros():
    vars_dict = {"stat_data": {"hp": 100, "name": "艾拉", "items": ["法杖"]}}
    assert get_var_path(vars_dict, "stat_data.hp") == 100
    assert get_var_path(vars_dict, "stat_data.items.0") == "法杖"

    updated = add_var_path(vars_dict, "stat_data.hp", -15)
    assert get_var_path(updated, "stat_data.hp") == 85
    assert get_var_path(vars_dict, "stat_data.hp") == 100  # original untouched

    updated = set_var_path(updated, "stat_data.buffs.shield", True)
    assert get_var_path(updated, "stat_data.buffs.shield") is True

    updated = unset_var_path(updated, "stat_data.buffs.shield")
    assert get_var_path(updated, "stat_data.buffs.shield", "none") == "none"

    merged = merge_variables(updated, {"stat_data": {"mp": 50}})
    assert merged["stat_data"]["hp"] == 85
    assert merged["stat_data"]["mp"] == 50

    rendered, next_chat, next_global, muts = apply_variable_macros(
        "HP={{getvar::stat_data.hp}}{{addvar::stat_data.hp::-20}} -> {{getvar::stat_data.hp}}, step={{incvar::turn_step}}, g={{getglobalvar::world}}",
        chat_vars=merged,
        global_vars={"world": "交界地"},
    )
    assert rendered == "HP=85 -> 65, step=1, g=交界地"
    assert next_chat["stat_data"]["hp"] == 65
    assert next_chat["turn_step"] == 1
    assert next_global["world"] == "交界地"
    assert len(muts) == 2


def test_safe_conditional_template_evaluator_and_sandbox_boundaries():
    variables = {"stat_data": {"affection": 75, "mood": "happy", "gold": 120}}
    tpl = (
        "<% if (getvar('stat_data.affection') >= 80) { %>"
        "深情相拥"
        "<% } else if (stat_data.affection >= 60 && stat_data.mood === 'happy') { %>"
        "微笑迎上（好感 <%= stat_data.affection %>，双倍金币 <%= stat_data.gold * 2 %>）"
        "<% } else { %>"
        "保持距离"
        "<% } %>"
    )
    assert render_conditional_template(tpl, variables=variables) == "微笑迎上（好感 75，双倍金币 240）"

    # Security boundary: disallowed calls raise TemplateExprError (and render falls back verbatim)
    with pytest.raises(TemplateExprError):
        eval_template_expr("__import__('os').system('echo 1')", variables=variables)
    with pytest.raises(TemplateExprError):
        eval_template_expr("eval('1+1')", variables=variables)

    hostile = "<% if (eval('1')) { %>pwn<% } %>"
    assert render_conditional_template(hostile, variables=variables) == hostile


def test_extract_variable_updates_json_patch_merge_and_lodash():
    base = {"stat_data": {"hp": 100, "mp": 40, "location": "大厅", "debuff": "毒"}}

    # 1. Lodash declarative syntax
    reply1 = (
        "战斗结束！\n"
        "<UpdateVariable>\n"
        "_.set('stat_data.location', '星塔顶层', '场景转移');\n"
        "_.add('stat_data.hp', -25);\n"
        "_.unset('stat_data.debuff');\n"
        "_.assign('stat_data', {\"mp\": 60});\n"
        "</UpdateVariable>"
    )
    v1, ops1 = extract_variable_updates(reply1, base)
    assert v1["stat_data"]["location"] == "星塔顶层"
    assert v1["stat_data"]["hp"] == 75
    assert v1["stat_data"]["mp"] == 60
    assert "debuff" not in v1["stat_data"]
    assert len(ops1) == 4

    # 2. JSON Patch RFC 6902 syntax (inside markdown code block ignored, outside applied)
    reply2 = (
        "```xml\n<UpdateVariable>[{\"op\":\"replace\",\"path\":\"/stat_data/hp\",\"value\":0}]</UpdateVariable>\n```\n"
        "<UpdateVariable>\n"
        "[{\"op\": \"replace\", \"path\": \"/stat_data/hp\", \"value\": 99}]\n"
        "</UpdateVariable>"
    )
    v2, ops2 = extract_variable_updates(reply2, v1)
    assert v2["stat_data"]["hp"] == 99
    assert len(ops2) == 1


def test_render_turn_macros_with_variables_and_history_protection():
    state_out = {}
    msgs = [
        {
            "role": "system",
            "content": "<% if (stat_data.hp < 50) { %>濒危状态<% } else { %>状态良好<% } %> HP={{getvar::stat_data.hp}}{{setvar::seen::yes}}",
            "source_ids": ["sys"],
        },
        {
            "role": "user",
            "content": "字面保留 {{getvar::stat_data.hp}} <% if (true) { %>x<% } %>",
            "source_ids": ["<history>"],
        },
    ]
    out = render_turn_macros(
        msgs,
        history=[],
        chat_vars={"stat_data": {"hp": 30}},
        vars_state_out=state_out,
    )
    assert out[0]["content"] == "濒危状态 HP=30"
    assert out[1]["content"] == "字面保留 {{getvar::stat_data.hp}} <% if (true) { %>x<% } %>"
    assert state_out["chat_vars"]["seen"] == "yes"


def test_polish_ejs_trim_tags_chinese_brackets_includes_global_ops_and_balanced_parens():
    vars_data = {
        "stat_data": {
            "好感度": 92,
            "items": ["星尘钥匙", "旧灯笼"],
            "party": [{"name": "青崖", "hp": 80}],
        }
    }
    tpl = (
        "<% if (stat_data['好感度'] >= 90 && stat_data.items.includes('星尘钥匙')) { -%>"
        "领队：<%= stat_data.party[0].name %>（共<%= stat_data.items.length %>件，HP=<%= _.get(stat_data, 'party[0].hp', 0) %>）"
        "<% } else { -%>未解锁<% } -%>"
    )
    rendered = render_conditional_template(tpl, variables=vars_data)
    assert rendered == "领队：青崖（共2件，HP=80）"

    # Global arithmetic macros
    text, _, g_vars, muts = apply_variable_macros(
        "{{setglobalvar::world_day::3}}{{addglobalvar::world_day::2}}D={{incglobalvar::world_day}}/{{decglobalvar::world_day}}",
        chat_vars={},
        global_vars={},
    )
    assert text == "D=6/5"
    assert g_vars["world_day"] == 5
    assert len(muts) == 4 and all(m["scope"] == "global" for m in muts)

    # Balanced-parenthesis lodash calls with embedded parens and Chinese bracket path
    reply = (
        "剧情段落。\n<UpdateVariable>\n"
        "_.set(\"stat_data['备注']\", \"抵达星塔 (东侧入口)\");\n"
        "_.add('stat_data.party[0].hp', -15);\n"
        "</UpdateVariable>"
    )
    updated, ops = extract_variable_updates(reply, vars_data)
    assert updated["stat_data"]["备注"] == "抵达星塔 (东侧入口)"
    assert updated["stat_data"]["party"][0]["hp"] == 65
    assert len(ops) == 2
