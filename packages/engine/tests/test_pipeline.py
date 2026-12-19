"""Pipeline model + 8-phase assembly semantics (CALIBRATION §1-§3)."""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from prompt_engine import Fragment, Injection, Layer, Pipeline, SpecError, assemble  # noqa: E402


def _pipe(layers, **kw) -> Pipeline:
    return Pipeline(id="p", name="p", layers=layers, **kw)


def _layer(key, anchor, fragments, *, enabled=True, collapse="system"):
    return Layer(
        id="layer_%s" % key,
        name=key,
        enabled=enabled,
        injection=Injection(mode="anchor", anchor=anchor),
        collapse=collapse,
        fragments=fragments,
    )


def _frag(ident, order, content, role="system", enabled=True, locked=False):
    return Fragment(id=ident, name=ident, role=role, content=content, order=order, enabled=enabled, locked=locked)


def test_merge_system_mode_folds_every_system_block():
    pipe = _pipe(
        [
            _layer("a", "pre_history", [_frag("f1", 0, "AAA")]),
            _layer("b", "post_history", [_frag("f2", 1, "BBB")]),
        ]
    )
    kept = assemble(pipe, [{"role": "user", "content": "hi"}], 42)
    assert [m.role for m in kept.messages].count("system") == 2

    pipe.system_mode = "merge"
    merged = assemble(pipe, [{"role": "user", "content": "hi"}], 42)
    roles = [m.role for m in merged.messages]
    assert roles.count("system") == 1, "合并后只应剩一条系统消息"
    assert roles[0] == "system", "合并结果留在原第一条系统消息的位置"
    assert merged.messages[0].content.index("AAA") < merged.messages[0].content.index("BBB")


def test_system_mode_is_unset_by_default_and_survives_serialisation():
    pipe = _pipe([_layer("a", "pre_history", [_frag("f1", 0, "x")])])
    assert pipe.system_mode is None, "缺省表示交给上层决定"
    assert "system_mode" not in pipe.to_dict(), "缺省不写进 JSON"
    assert Pipeline.from_dict(pipe.to_dict()).system_mode is None

    pipe.system_mode = "keep"
    assert pipe.to_dict()["system_mode"] == "keep", "显式选择必须持久化"
    assert Pipeline.from_dict(pipe.to_dict()).system_mode == "keep"


def test_roundtrip_through_dict():
    pipe = _pipe([_layer("a", "pre_history", [_frag("f1", 0, "hello")])])
    restored = Pipeline.from_dict(pipe.to_dict())
    assert restored.to_dict() == pipe.to_dict()


def test_collapse_system_merges_adjacent_same_role():
    pipe = _pipe([_layer("a", "pre_history", [_frag("f1", 0, "A"), _frag("f2", 1, "B")])])
    result = assemble(pipe, [], 1)
    assert [m.content for m in result.messages] == ["A\n\nB"]


def test_collapse_never_keeps_two_messages():
    pipe = _pipe(
        [_layer("a", "pre_history", [_frag("f1", 0, "A"), _frag("f2", 1, "B")], collapse="never")]
    )
    result = assemble(pipe, [], 1)
    assert [m.content for m in result.messages] == ["A", "B"]


def test_collapse_auto_merges_only_inside_one_layer():
    pipe = _pipe(
        [
            _layer("a", "pre_history", [_frag("f1", 0, "A")], collapse="auto"),
            _layer("b", "pre_history", [_frag("f2", 1, "B")], collapse="auto"),
        ]
    )
    result = assemble(pipe, [], 1)
    assert [m.content for m in result.messages] == ["A", "B"]


def test_phases_are_ordered_and_fragment_order_rules_inside_a_phase():
    pipe = _pipe(
        [
            _layer("end", "end", [_frag("f_end", 9, "END")]),
            _layer("pre", "pre_history", [_frag("f2", 1, "second"), _frag("f1", 0, "first")]),
            # user role, so the cross-phase merge (collapse=system) does not fuse it
            _layer("start", "start", [_frag("f_start", 5, "START", role="user")]),
        ]
    )
    result = assemble(pipe, [{"role": "user", "content": "HISTORY"}], 1)
    assert [m.content for m in result.messages] == ["START", "first\n\nsecond", "HISTORY", "END"]


def test_depth_inserts_from_the_tail():
    depth = Layer(
        id="layer_depth",
        name="depth",
        injection=Injection(mode="depth", depth=1),
        collapse="never",
        fragments=[_frag("f_depth", 10, "DEEP")],
    )
    pipe = _pipe([_layer("pre", "pre_history", [_frag("f1", 0, "A")]), depth])
    history = [
        {"role": "user", "content": "u1"},
        {"role": "assistant", "content": "a1"},
    ]
    result = assemble(pipe, history, 1)
    assert [m.content for m in result.messages] == ["A", "u1", "DEEP", "a1"]


def test_prefill_appends_an_assistant_tail():
    pipe = _pipe([_layer("pre", "pre_history", [_frag("f1", 0, "A")])], prefill={"enabled": True, "text": "<content>"})
    result = assemble(pipe, [{"role": "user", "content": "u"}], 1)
    assert result.messages[-1].role == "assistant"
    assert result.messages[-1].content == "<content>"


def test_disabled_layer_skips_unlocked_but_keeps_locked():
    layer = _layer(
        "policy",
        "pre_history",
        [_frag("open", 0, "plain"), _frag("wall", 1, "load bearing", locked=True)],
        enabled=False,
    )
    result = assemble(_pipe([layer]), [], 1)
    assert [m.content for m in result.messages] == ["load bearing"]
    states = {row.identifier: row.state for row in result.report}
    assert states["open"] == "skipped"
    assert states["wall"] == "emitted"


def test_empty_fragment_is_reported_not_silently_dropped():
    pipe = _pipe([_layer("pre", "pre_history", [_frag("f1", 0, "{{setvar::x::y}}"), _frag("f2", 1, "  ")])])
    result = assemble(pipe, [], 1)
    assert result.messages == []
    assert result.counts()["empty"] == 2


def test_spec_error_on_bad_injection():
    bad = Layer(id="l", name="l", injection=Injection(mode="anchor", anchor="nope"))
    try:
        _pipe([bad]).validate()
    except SpecError as exc:
        assert "anchor" in str(exc)
    else:
        raise AssertionError("expected SpecError")


def test_duplicate_order_is_a_warning_not_a_crash():
    pipe = _pipe([_layer("pre", "pre_history", [_frag("f1", 0, "A"), _frag("f2", 0, "B")])])
    warnings = pipe.validate()
    assert any("order" in warning for warning in warnings)
