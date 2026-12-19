"""Assembly cases: ordering, merging, history placement, reporting.

No pytest fixtures, plain asserts -- runnable standalone.
"""

import pathlib
import sys
import traceback

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from prompt_engine import assemble_from_st, split_at_history  # noqa: E402


def _block(ident, content, role="system", name=None):
    return {"identifier": ident, "name": name or ident, "role": role, "content": content}


def _preset(prompts, order):
    return {
        "prompts": prompts,
        "prompt_order": [{"character_id": 100000, "order": [{"identifier": i, "enabled": e} for i, e in order]}],
    }


def test_adjacent_system_blocks_merge():
    preset = _preset(
        [_block("a", "第一段"), _block("b", "第二段")],
        [("a", True), ("b", True)],
    )
    result = assemble_from_st(preset, [], 42)
    assert len(result.messages) == 1
    assert result.messages[0].content == "第一段\n\n第二段"
    assert result.messages[0].sources == ["a", "b"]


def test_different_roles_stay_separate():
    preset = _preset(
        [_block("a", "系统"), _block("b", "正文", role="assistant")],
        [("a", True), ("b", True)],
    )
    result = assemble_from_st(preset, [], 42)
    assert [m.role for m in result.messages] == ["system", "assistant"]


def test_history_is_inserted_at_the_marker_and_never_merged():
    preset = _preset(
        [_block("a", "设定"), _block("chatHistory", ""), _block("b", "尾注")],
        [("a", True), ("chatHistory", True), ("b", True)],
    )
    history = [
        {"role": "user", "content": "第一句"},
        {"role": "user", "content": "第二句"},
    ]
    result = assemble_from_st(preset, history, 42)
    assert [m.content for m in result.messages] == ["设定", "第一句", "第二句", "尾注"]
    # two genuine consecutive user turns must not be fused into one
    assert [m.role for m in result.messages] == ["system", "user", "user", "system"]
    assert result.counts()["history"] == 1


def test_disabled_block_is_reported_not_dropped():
    preset = _preset(
        [_block("a", "保留"), _block("b", "被关掉的一整段文字")],
        [("a", True), ("b", False)],
    )
    result = assemble_from_st(preset, [], 42)
    assert len(result.messages) == 1
    skipped = [r for r in result.report if r.state == "skipped"]
    assert len(skipped) == 1
    assert skipped[0].raw == len("被关掉的一整段文字")  # the character count is visible
    assert skipped[0].out == 0


def test_block_outside_prompt_order_is_appended_disabled():
    preset = _preset(
        [_block("a", "在序列里"), _block("orphan", "不在序列里")],
        [("a", True)],
    )
    result = assemble_from_st(preset, [], 42)
    assert [m.content for m in result.messages] == ["在序列里"]
    states = {r.identifier: r.state for r in result.report}
    assert states["orphan"] == "skipped"


def test_whitespace_only_block_is_empty_not_skipped():
    preset = _preset(
        [_block("a", "正文"), _block("b", "{{setvar::k::v}}"), _block("c", "  \n ")],
        [("a", True), ("b", True), ("c", True)],
    )
    result = assemble_from_st(preset, [], 42)
    states = {r.identifier: r.state for r in result.report}
    assert states["b"] == "empty"  # renders to nothing
    assert states["c"] == "empty"
    assert result.counts()["emitted"] == 1
    assert result.counts()["empty"] == 2


def test_flat_text_keeps_role_and_name_headers():
    preset = _preset([_block("a", "X", role="user", name="用户块")], [("a", True)])
    flat = assemble_from_st(preset, [], 42).flat_text()
    assert flat == "<!-- [用户块 | USER] -->\nX"


def test_payload_has_the_four_contract_keys():
    preset = _preset([_block("a", "S"), _block("b", "A", role="assistant")], [("a", True), ("b", True)])
    payload = assemble_from_st(preset, [], 42).payload("p.json")
    assert list(payload) == ["preset", "seed", "messages", "openai", "gemini"]
    assert payload["preset"] == "p.json"
    assert payload["seed"] == 42
    assert payload["gemini"]["systemInstruction"]["parts"][0]["text"] == "S"
    assert payload["gemini"]["contents"][0]["role"] == "model"


def test_split_at_history_uses_the_marker_position():
    preset = _preset(
        [_block("a", "1"), _block("b", "2"), _block("chatHistory", ""), _block("c", "3")],
        [("a", True), ("b", True), ("chatHistory", True), ("c", True)],
    )
    groups = split_at_history(preset)
    assert [g["block"]["identifier"] for g in groups["pre_history"]] == ["a", "b"]
    assert [g["block"]["identifier"] for g in groups["post_history"]] == ["c"]


def test_split_at_history_without_marker_puts_everything_pre():
    preset = _preset([_block("a", "1"), _block("b", "2")], [("a", True), ("b", True)])
    groups = split_at_history(preset)
    assert [g["block"]["identifier"] for g in groups["pre_history"]] == ["a", "b"]
    assert groups["post_history"] == []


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
