"""Macro engine cases. Covers PRESET-SPEC §8 items 1-5 plus the extras.

No pytest fixtures, plain asserts -- these run under pytest or standalone.
"""

import pathlib
import random
import re
import sys
import traceback

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from prompt_engine import MAX_MACRO_DEPTH, MacroEngine  # noqa: E402


def _engine(seed=42, **kw):
    return MacroEngine(random.Random(seed), **kw)


def test_cross_block_setvar_getvar():
    eng = _engine()
    assert eng.render("{{setvar::target_length::3500}}") == ""
    # a later block sees the value written by an earlier one
    assert eng.render("目标长度 {{getvar::target_length}} 字") == "目标长度 3500 字"


def test_setvar_cannot_nest_braces():
    """The macro regex is non-greedy, so braces cannot nest inside a setvar value.

    Values are only re-evaluated when they already contain macros from somewhere
    else (pre-seeded vars / getvar); see the next test. This is reference
    behaviour, not an oversight.
    """
    eng = _engine(seed=1)
    eng.render("{{setvar::n::{{roll 6}}}}")
    assert not eng.vars["n"].isdigit()


def test_getvar_evaluates_macros_stored_in_the_value():
    eng = MacroEngine(random.Random(1), extra={"tmpl": "{{roll 6}}"})
    out = eng.render("{{getvar::tmpl}}")
    assert out.isdigit() and 1 <= int(out) <= 6


def test_421_rolls_all_evaluate():
    eng = _engine()
    out = eng.render("{{roll 1999999}}" * 421)
    assert eng.stats["roll"] == 421
    assert "{{" not in out
    # Adjacent values fuse into fewer digit runs than there are macros -- that is
    # exactly the defect P2 patches. The engine must not insert separators.
    assert re.fullmatch(r"[0-9]+", out)
    assert len(re.findall(r"[0-9]+", out)) < 421


def test_roll_respects_bound():
    eng = _engine(seed=7)
    values = [int(eng.render("{{roll 6}}")) for _ in range(200)]
    assert set(values) <= {1, 2, 3, 4, 5, 6}
    assert len(set(values)) == 6


def test_random_is_uniform_enough():
    eng = _engine(seed=11)
    draws = [eng.render("{{random::A::B::C::D::E}}") for _ in range(500)]
    assert set(draws) == set("ABCDE")
    for option in "ABCDE":
        assert 70 < draws.count(option) < 130, (option, draws.count(option))


def test_comment_disappears_even_multiline():
    text = "before{{//\n假装这里是注释\n}}after"
    assert _engine().render(text) == "beforeafter"


def test_unknown_macro_is_preserved_and_counted():
    eng = _engine()
    assert eng.render("a{{nope}}b") == "a{{nope}}b"
    assert eng.unknown == {"{{nope}}": 1}
    eng.render("{{nope}}")
    assert eng.unknown == {"{{nope}}": 2}


def test_space_separated_and_double_colon_forms_agree():
    a = _engine(seed=3).render("{{roll 6}}")
    b = _engine(seed=3).render("{{roll::6}}")
    assert a == b


def test_depth_guard_stops_recursion():
    eng = _engine()
    assert eng.render("{{x}}", depth=MAX_MACRO_DEPTH + 1) == "{{x}}"


def test_incvar_decvar_delvar():
    eng = _engine()
    eng.render("{{setvar::n::5}}")
    assert eng.render("{{incvar::n}}") == "6"
    assert eng.render("{{decvar::n}}") == "5"
    eng.render("{{delvar::n}}")
    assert eng.render("{{getvar::n}}") == ""


def test_date_time_are_frozen_by_default():
    eng = _engine()
    assert eng.render("{{date}}") == "2026-01-01"
    assert eng.render("{{time}}") == "12:00"


def test_user_char_model():
    eng = _engine(user="User", char="Assistant", model="gpt-4o")
    assert eng.render("{{user}}/{{char}}/{{model}}") == "User/Assistant/gpt-4o"


def test_traces_record_raw_and_result():
    eng = _engine(seed=5)
    eng.render("前缀 {{roll 6}}", frag="frag_01")
    trace = eng.traces[-1]
    assert trace.frag == "frag_01"
    assert trace.raw == "{{roll 6}}"
    assert trace.kind == "roll"
    assert trace.result.isdigit()
    assert trace.offset == 3


def test_vars_pre_seeded_are_visible_to_getvar():
    eng = _engine(extra={"target_length": "3500"})
    assert eng.render("{{getvar::target_length}}") == "3500"


def test_bare_macro_resolution_order():
    """builtins > macros > vars > unknown (D-7 裁定 c)."""
    eng = MacroEngine(
        random.Random(1),
        extra={"only_var": "V", "both": "V2"},
        macros={"only_macro": "M", "both": "M2", "nested": "{{only_macro}}+"},
    )
    assert eng.render("{{only_macro}}") == "M"
    assert eng.render("{{only_var}}") == "V"
    assert eng.render("{{both}}") == "M2"          # macros wins over vars
    assert eng.render("{{nested}}") == "M+"
    assert eng.render("{{user}}") == "User"        # builtin still wins
    assert eng.render("{{nowhere}}") == "{{nowhere}}"


def test_bare_macro_with_arguments_stays_unknown():
    """Dropping 'bar' silently would be worse than showing the gap."""
    eng = MacroEngine(random.Random(1), extra={"target_length": "3500"})
    assert eng.render("{{target_length extra}}") == "{{target_length extra}}"
    assert eng.unknown == {"{{target_length extra}}": 1}


def test_setvar_value_is_readable_through_a_bare_macro():
    eng = MacroEngine(random.Random(1))
    eng.render("{{setvar::tag::K7}}")
    assert eng.render("{{tag}}") == "K7"


def test_char_macros_support_a_cast():
    """{{char}} is the lead; {{charN}} the Nth entry; unknown indexes stay empty."""
    engine = MacroEngine(random.Random(1), user="User", char="林渊", chars=["林渊", "青崖", "货郎"])
    assert engine.render("{{char}}") == "林渊"
    assert engine.render("{{char2}}") == "青崖"
    assert engine.render("{{char3}}") == "货郎"
    assert engine.render("{{char9}}") == "", "越界应为空，而不是回落到主角"
    assert engine.render("{{char_list}}") == "林渊、青崖、货郎"
    assert engine.render("{{user}}") == "User"


def test_single_char_defaults_to_the_lead():
    engine = MacroEngine(random.Random(1), char="林渊")
    assert engine.render("{{char}}") == "林渊"
    assert engine.render("{{char2}}") == ""
    assert engine.render("{{char_list}}") == "林渊"


if __name__ == "__main__":
    failures = 0
    for test_name, fn in sorted(globals().items()):
        if test_name.startswith("test_") and callable(fn):
            try:
                fn()
                print("ok   %s" % test_name)
            except Exception:
                failures += 1
                print("FAIL %s" % test_name)
                traceback.print_exc()
    raise SystemExit(1 if failures else 0)
