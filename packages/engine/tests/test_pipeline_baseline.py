"""ST import -> Pipeline -> assemble must reproduce the frozen ST render."""

import pathlib
import sys

PKG = pathlib.Path(__file__).resolve().parents[1]
TESTS_DIR = pathlib.Path(__file__).resolve().parent
for p in (str(PKG), str(TESTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from _fixtures import sample_st_preset  # noqa: E402
from prompt_engine import assemble, assemble_from_st, build_pipeline  # noqa: E402


def test_base_pipeline_reproduces_the_st_render_exactly():
    preset = sample_st_preset(with_prefill=False)
    st = assemble_from_st(preset, [], 42)
    pipe = build_pipeline(preset, pipeline_id="p_base", name="Sample Base")
    got = assemble(pipe, [], 42)

    assert [m.as_dict() for m in got.messages] == [m.as_dict() for m in st.messages]
    assert got.flat_text() == st.flat_text()
    assert got.unknown == st.unknown
    assert got.stats == st.stats
    assert got.counts()["emitted"] == 7


def test_prefill_pipeline_reproduces_the_st_render_plus_prefill():
    preset = sample_st_preset(with_prefill=True)
    st = assemble_from_st(preset, [], 42)
    pipe = build_pipeline(preset, pipeline_id="p_full", name="Sample Full")
    got = assemble(pipe, [], 42)

    assert len(got.messages) == len(st.messages) + 1
    assert [m.as_dict() for m in got.messages[:-1]] == [m.as_dict() for m in st.messages]
    assert got.messages[-1].role == "assistant"
    assert got.messages[-1].content == preset["assistant_prefill"]

    assert got.flat_text() == st.flat_text()
    assert got.counts()["emitted"] == 9
    assert got.unknown == st.unknown


def test_full_preset_imports_into_six_semantic_groups():
    pipe = build_pipeline(sample_st_preset(with_prefill=True))
    groups = pipe.groups()

    assert len(groups) == 6, sorted(groups)
    assert set(groups) == {"core", "style", "transcript", "policy", "tool", "noise"}
    assert len(pipe.layers) == 9, [layer.name for layer in pipe.layers]

    straddling = sorted(key for key, layers in groups.items() if len(layers) > 1)
    assert straddling == ["core", "style", "transcript"]


def test_import_keeps_disabled_blocks_visible():
    pipe = build_pipeline(sample_st_preset(with_prefill=True))
    disabled = [frag for layer in pipe.layers for frag in layer.fragments if not frag.enabled]
    assert disabled, "禁用的块必须留在 pipeline 里（可见、可开），不能消失"
    got = assemble(pipe, [], 42)
    assert got.counts()["skipped"] >= len(disabled)


def test_import_carries_params_prefill_and_regex_rules():
    preset = sample_st_preset(with_prefill=True)
    pipe = build_pipeline(preset)

    assert pipe.params.get("temperature") == preset["temperature"]
    assert pipe.params.get("max_tokens") == preset["openai_max_tokens"]
    assert pipe.prefill["enabled"] is True
    assert pipe.prefill["text"] == preset["assistant_prefill"]
    assert "prefill" in pipe.requires
    for rule in pipe.postprocess["rules"]:
        assert rule["enabled"] is False, "后处理规则必须默认关闭"


def test_import_without_prefill_has_no_prefill_requirement():
    pipe = build_pipeline(sample_st_preset(with_prefill=False))
    assert pipe.prefill["enabled"] is False
    assert "prefill" not in pipe.requires


def test_pipeline_json_roundtrip_preserves_assembly():
    pipe = build_pipeline(sample_st_preset(with_prefill=True))
    restored = type(pipe).from_json(pipe.to_json())
    assert assemble(restored, [], 42).messages == assemble(pipe, [], 42).messages


def test_classification_covers_every_block():
    pipe = build_pipeline(sample_st_preset(with_prefill=True))
    buckets = {layer.id.split("_")[1] for layer in pipe.layers}
    assert buckets == {"core", "style", "transcript", "policy", "tool", "noise"}
