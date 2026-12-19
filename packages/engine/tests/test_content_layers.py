import pytest

from prompt_engine import Fragment, Injection, Layer, Pipeline, SpecError, assemble, build_pipeline, export_st


def test_layers_in_one_block_have_independent_positions_and_merge_policies():
    pipeline = Pipeline(id="p", name="p", layers=[Layer(id="materials", name="Materials", collapse="system", fragments=[
        Fragment(id="characters", name="Characters", content="CHARACTERS", order=0,
                 injection=Injection(mode="anchor", anchor="start"), collapse="never"),
        Fragment(id="world", name="World", content="WORLD", order=1,
                 injection=Injection(mode="depth", depth=1), collapse="never"),
        Fragment(id="style", name="Style", content="STYLE", order=2,
                 injection=Injection(mode="anchor", anchor="end"), collapse="never"),
    ])])
    restored = Pipeline.from_json(pipeline.to_json())
    restored.validate()
    assert restored.to_dict() == pipeline.to_dict()
    result = assemble(restored, [{"role": "user", "content": "QUESTION"}], literal=True)
    assert [message.content for message in result.messages] == ["CHARACTERS", "QUESTION", "WORLD", "STYLE"]
    assert [message.source_ids for message in result.messages] == [["characters"], ["<history>"], ["world"], ["style"]]


def test_disabled_block_and_locked_layer_preserve_existing_enable_behavior():
    pipeline = Pipeline(id="p", name="p", layers=[Layer(id="b", name="Block", enabled=False, fragments=[
        Fragment(id="off", name="Off", content="HIDDEN", injection=Injection(mode="anchor", anchor="start")),
        Fragment(id="locked", name="Locked", content="VISIBLE", locked=True, injection=Injection(mode="anchor", anchor="end")),
    ])])
    result = assemble(pipeline, literal=True)
    assert [message.content for message in result.messages] == ["VISIBLE"]
    assert any(row.identifier == "off" and row.state == "skipped" for row in result.report)


@pytest.mark.parametrize("injection", [Injection(mode="invalid"), Injection(mode="anchor", anchor="invalid"), Injection(mode="depth", depth=-1)])
def test_invalid_layer_position_is_rejected(injection):
    pipeline = Pipeline(id="p", name="p", layers=[Layer(id="b", name="Block", fragments=[Fragment(id="f", name="F", injection=injection)])])
    with pytest.raises(SpecError):
        pipeline.validate()


def test_st_roundtrip_keeps_independent_material_layer_settings():
    pipeline = Pipeline(id="p", name="p", layers=[Layer(id="materials", name="Materials", display_order=4, fragments=[
        Fragment(id="roles", name="Roles", content="ROLES", fill_field="character_profiles", order=1,
                 injection=Injection(mode="anchor", anchor="end"), collapse="never"),
        Fragment(id="world", name="World", content="WORLD", fill_field="world_background", order=2,
                 injection=Injection(mode="depth", depth=1), collapse="system"),
    ])])
    restored = build_pipeline(export_st(pipeline))
    restored.validate()
    fields = {fragment.fill_field: fragment for fragment in restored.fragments()}
    assert fields["character_profiles"].injection == Injection(mode="anchor", anchor="end")
    assert fields["world_background"].injection == Injection(mode="depth", depth=1)
    assert fields["character_profiles"].collapse == "never"
    assert fields["world_background"].collapse == "system"
    assert Pipeline.from_json(pipeline.to_json()).layers[0].display_order == 4
