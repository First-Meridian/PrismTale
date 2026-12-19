"""M4: ST round-trip. Export must reproduce the source when re-imported."""

import pathlib
import sys

PKG = pathlib.Path(__file__).resolve().parents[1]
TESTS_DIR = pathlib.Path(__file__).resolve().parent
for p in (str(PKG), str(TESTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from _fixtures import sample_st_preset  # noqa: E402
from prompt_engine import assemble, build_pipeline, export_st  # noqa: E402


def test_roundtrip_preserves_assembly_base():
    original = sample_st_preset(with_prefill=False)
    first = build_pipeline(original)
    exported = export_st(first)
    second = build_pipeline(exported)

    a = assemble(first, [], 42)
    b = assemble(second, [], 42)
    assert [m.as_dict() for m in a.messages] == [m.as_dict() for m in b.messages]
    assert a.flat_text() == b.flat_text()
    assert a.unknown == b.unknown


def test_roundtrip_preserves_assembly_full():
    original = sample_st_preset(with_prefill=True)
    first = build_pipeline(original)
    exported = export_st(first)
    second = build_pipeline(exported)

    a = assemble(first, [], 42)
    b = assemble(second, [], 42)
    assert [m.as_dict() for m in a.messages] == [m.as_dict() for m in b.messages]
    assert a.unknown == b.unknown


def test_export_keeps_block_count_and_roles():
    original = sample_st_preset(with_prefill=True)
    exported = export_st(build_pipeline(original))

    assert len(exported["prompts"]) == len(original["prompts"])
    assert any(block["identifier"] == "chatHistory" for block in exported["prompts"])

    by_id = {block["identifier"]: block for block in original["prompts"]}
    for block in exported["prompts"]:
        source = by_id.get(block["identifier"])
        if source is None:
            continue
        assert block["role"] == source.get("role")
        assert block["name"] == source.get("name")
        # ST uses null content for marker blocks; the pipeline normalises to ""
        assert (block["content"] or "") == (source.get("content") or "")


def test_export_carries_prefill_params_and_rules():
    original = sample_st_preset(with_prefill=True)
    exported = export_st(build_pipeline(original))

    assert exported["assistant_prefill"] == original["assistant_prefill"]
    assert exported["temperature"] == original["temperature"]
    assert exported["openai_max_tokens"] == original["openai_max_tokens"]
    assert exported["squash_system_messages"] is False

    rules = exported["extensions"]["SPreset"]["RegexBinding"]["regexes"]
    source_rules = (
        (original.get("extensions") or {}).get("SPreset", {}).get("RegexBinding", {}).get("regexes")
        or []
    )
    assert len(rules) == len(source_rules)


def test_export_marks_disabled_blocks():
    pipeline = build_pipeline(sample_st_preset(with_prefill=True))
    exported = export_st(pipeline)
    order = exported["prompt_order"][0]["order"]
    disabled = [item for item in order if not item["enabled"]]
    assert disabled, "预设里本来就有被禁用的块，导出必须保留 enabled=false"
