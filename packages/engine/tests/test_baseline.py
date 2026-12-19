"""Deterministic assembly regression tests on self-contained ST presets."""

import hashlib
import json
import pathlib
import sys
import tempfile
import traceback

PKG = pathlib.Path(__file__).resolve().parents[1]
TESTS_DIR = pathlib.Path(__file__).resolve().parent
for p in (str(PKG), str(TESTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from _fixtures import sample_st_preset  # noqa: E402
from prompt_engine import assemble_from_st  # noqa: E402


def _payload_blob(result, name):
    return json.dumps(result.payload(name), ensure_ascii=False, indent=2)


def test_summary_numbers_and_lf_output():
    preset = sample_st_preset(with_prefill=True)
    result = assemble_from_st(preset, [], 42)
    counts = result.counts()
    assert counts["emitted"] == 9, counts
    assert counts["skipped"] == 1, counts
    assert counts["history"] == 1, counts
    assert result.stats["roll"] == 2
    assert result.stats["random"] == 1
    assert result.stats["setvar"] == 1
    assert result.stats["getvar"] == 2
    assert result.stats["comment"] == 1
    assert len(result.unknown) == 5

    blob = _payload_blob(result, "sample.json").encode("utf-8")
    assert b"\r\n" not in blob


def test_cli_writes_deterministic_lf_bytes():
    from prompt_engine.calibrate import main

    preset = sample_st_preset(with_prefill=True)
    expected = _payload_blob(assemble_from_st(preset, [], 42), "sample.json").encode("utf-8")
    expected_sha = hashlib.sha256(expected).hexdigest().upper()

    with tempfile.TemporaryDirectory() as tmp:
        preset_path = pathlib.Path(tmp) / "sample.json"
        out_path = pathlib.Path(tmp) / "messages.json"
        preset_path.write_text(json.dumps(preset, ensure_ascii=False), encoding="utf-8")
        rc = main([str(preset_path), "--seed", "42", "--out", str(out_path)])
        assert rc == 0
        raw = out_path.read_bytes()
        assert b"\r\n" not in raw
        assert hashlib.sha256(raw).hexdigest().upper() == expected_sha


def test_assembly_is_deterministic():
    preset = sample_st_preset(with_prefill=True)
    a = _payload_blob(assemble_from_st(preset, [], 42), "sample.json")
    b = _payload_blob(assemble_from_st(preset, [], 42), "sample.json")
    assert a == b


def test_seed_changes_only_random_macros():
    preset = sample_st_preset(with_prefill=True)
    a = assemble_from_st(preset, [], 42)
    b = assemble_from_st(preset, [], 7)
    assert a.stats == b.stats, "seed must not change how many macros are evaluated"
    assert [m.content for m in a.messages] != [m.content for m in b.messages]


def test_unknown_macros_are_the_bare_ones():
    """No vars are injected, so bare macros stay unresolved and are counted."""
    result = assemble_from_st(sample_st_preset(with_prefill=True), [], 42)
    assert sorted(result.unknown) == [
        "{{conversation_id}}",
        "{{current_chapter_file}}",
        "{{ipc_pipe_name}}",
        "{{perspective_rules}}",
        "{{target_length}}",
    ]
    assert result.unknown["{{target_length}}"] == 4


def test_injected_var_resolves_its_bare_macro():
    """One --var must drop unknown by exactly one and reduce chars deterministically."""
    preset = sample_st_preset(with_prefill=True)
    base = assemble_from_st(preset, [], 42)
    filled = assemble_from_st(preset, [], 42, extra_vars={"target_length": "3500"})

    assert len(base.unknown) == 5
    assert len(filled.unknown) == 4
    assert "{{target_length}}" not in filled.unknown
    # 4 occurrences x (17 chars -> 4 chars) = -52
    assert len(base.flat_text()) - len(filled.flat_text()) == 52


def test_irrelevant_var_changes_nothing():
    """Unknown only shrinks for macros that are actually hit."""
    preset = sample_st_preset(with_prefill=True)
    base = assemble_from_st(preset, [], 42)
    noisy = assemble_from_st(preset, [], 42, extra_vars={"nope": "1"})

    assert len(noisy.unknown) == 5
    assert noisy.flat_text() == base.flat_text()
    assert _payload_blob(noisy, "sample.json") == _payload_blob(base, "sample.json")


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
