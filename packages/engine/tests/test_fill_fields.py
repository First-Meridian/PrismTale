import pytest

from prompt_engine import Fragment, Injection, Layer, Pipeline, SpecError, assemble, build_pipeline, export_st


def test_fill_fields_roundtrip_without_changing_literal_order_or_positions():
    pipeline = Pipeline(id="p", name="p", layers=[
        Layer(id="first", name="first", fill_field="user_profile", collapse="never",
              fragments=[Fragment(id="user", name="user", content="USER", order=0)]),
        Layer(id="after", name="after", injection=Injection(mode="anchor", anchor="post_history"),
              fragments=[Fragment(id="cast", name="cast", content="CAST", fill_field="character_profiles", order=1)]),
    ])
    restored = Pipeline.from_json(pipeline.to_json())
    assert restored.to_dict() == pipeline.to_dict()
    assert restored.validate() == []
    assert [message.content for message in assemble(restored, [{"role": "user", "content": "HISTORY"}], literal=True).messages] == ["USER", "HISTORY", "CAST"]


@pytest.mark.parametrize("field", ["custom", "char", "role", "../path"])
def test_arbitrary_fill_identifiers_are_rejected(field):
    for pipeline in (Pipeline(id="p", name="p", layers=[Layer(id="l", name="l", fill_field=field)]),
                     Pipeline(id="p", name="p", layers=[Layer(id="l", name="l", fragments=[Fragment(id="f", name="f", fill_field=field)])])):
        with pytest.raises(SpecError, match="未知填充字段"):
            pipeline.validate()


def test_duplicate_slot_is_invalid_even_when_disabled_or_renamed():
    pipeline = Pipeline(id="p", name="p", layers=[
        Layer(id="a", name="renamed", fragments=[Fragment(id="a", name="a", fill_field="character_profiles")]),
        Layer(id="b", name="other", enabled=False, fragments=[Fragment(id="b", name="b", fill_field="character_profiles")]),
    ])
    with pytest.raises(SpecError, match="重复"):
        pipeline.validate()


def test_export_import_preserves_fill_destinations_even_when_layer_binding_becomes_fragment_binding():
    pipeline = Pipeline(id="p", name="p", layers=[
        Layer(id="world", name="World", fill_field="world_background", fragments=[Fragment(id="world_text", name="World", order=1)]),
        Layer(id="style", name="Style", fragments=[Fragment(id="style_text", name="Style", fill_field="writing_style", order=2)]),
    ])
    restored = build_pipeline(export_st(pipeline))
    restored.validate()
    assert {fragment.fill_field for fragment in restored.fragments()} == {"world_background", "writing_style"}


@pytest.mark.parametrize("injection", [Injection(mode="ordered"), Injection(mode="anchor", anchor="end"), Injection(mode="depth", depth=2)])
def test_context_slot_roundtrip_preserves_runtime_injection(injection):
    pipeline = Pipeline(id="p", name="p", layers=[Layer(id="c", name="Context", injection=injection,
        fragments=[Fragment(id="ctx", name="Context", fill_field="conversation_context")])])
    restored = build_pipeline(export_st(pipeline))
    restored.validate()
    assert restored.layers[0].injection == injection
    slot = assemble(restored, literal=True).messages[0]
    assert slot.runtime_field == "conversation_context" and slot.collapse == "never"


def test_guidance_fields_and_frozen_flags_roundtrip_and_activate_only_on_demand():
    pipeline = Pipeline(
        id="p",
        name="p",
        turn_guidance_initialized=True,
        layers=[
            Layer(
                id="flow",
                name="Flow",
                collapse="system",
                fragments=[
                    Fragment(id="before", name="Before", role="user", content="BEFORE {{char}}", order=0, frozen=False),
                    Fragment(
                        id="dir",
                        name="Direction",
                        role="user",
                        fill_field="turn_direction",
                        content="[DIR for {{user}}]: {{guidance}}",
                        order=1,
                    ),
                    Fragment(
                        id="rev",
                        name="Revision",
                        role="user",
                        fill_field="reply_revision",
                        content="[REV {{char}}]",
                        order=2,
                        frozen=True,
                    ),
                    Fragment(id="after", name="After", role="user", content="AFTER", order=3),
                ],
            )
        ],
    )
    frags = pipeline.layers[0].fragments
    assert frags[0].is_frozen() is False
    assert frags[1].is_frozen() is False  # turn_direction defaults to unfrozen
    assert frags[2].is_frozen() is True   # explicit override wins
    assert frags[3].is_frozen() is True   # manual layer defaults to frozen

    restored = build_pipeline(export_st(pipeline))
    restored.validate()
    assert restored.turn_guidance_initialized is True
    r_frags = sorted(restored.fragments(), key=lambda f: f.order)
    assert [f.is_frozen() for f in r_frags] == [False, False, True, True]

    # Normal assembly without runtime_guidance skips both guidance layers and lets BEFORE + AFTER merge!
    normal = assemble(pipeline, strict=True, user_name="Reader", char_name="Narrator")
    assert [m.content for m in normal.messages] == ["BEFORE Narrator\n\nAFTER"]
    # Static macro resolved while {{guidance}} stays intact for snapshot freezing:
    assert normal.rendered_fragments["dir"] == "[DIR for Reader]: {{guidance}}"
    assert any(t.frag == "dir" and t.kind == "runtime" and t.raw == "{{guidance}}" for t in normal.traces)

    # Activating turn_direction inserts at exact position and merges with surrounding user blocks:
    directed = assemble(
        pipeline,
        user_name="Reader",
        char_name="Narrator",
        runtime_guidance={"field": "turn_direction", "guidance": "Keep mystery"},
    )
    assert [m.content for m in directed.messages] == ["BEFORE Narrator\n\n[DIR for Reader]: Keep mystery\n\nAFTER"]

    # Activating reply_revision without explicit placeholders appends structured XML blocks safely:
    revised = assemble(
        pipeline,
        user_name="Reader",
        char_name="Narrator",
        runtime_guidance={"field": "reply_revision", "guidance": "Slow pacing", "draft": "Draft with {{guidance}} literal"},
    )
    assert len(revised.messages) == 1
    assert "<original_draft>\nDraft with {{guidance}} literal\n</original_draft>" in revised.messages[0].content
    assert "<revision_request>\nSlow pacing\n</revision_request>" in revised.messages[0].content
    assert "[DIR for Reader]" not in revised.messages[0].content

    # Preview sample mode emits both guidance layers:
    previewed = assemble(pipeline, user_name="Reader", char_name="Narrator", runtime_guidance={"preview": True})
    assert "[DIR for Reader]:" in previewed.messages[0].content
    assert "<original_draft>" in previewed.messages[0].content
