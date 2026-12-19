"""Streaming tool_calls arrive as fragments; accumulation must be exact."""

from loom_server.providers.openai import accumulate_tool_calls, finalize_tool_calls


def test_single_call_fragmented_arguments():
    state: dict = {}
    accumulate_tool_calls(state, [{"index": 0, "id": "call_1", "function": {"name": "get_weather", "arguments": ""}}])
    accumulate_tool_calls(state, [{"index": 0, "function": {"arguments": '{"ci'}}])
    accumulate_tool_calls(state, [{"index": 0, "function": {"arguments": 'ty":"SF"}'}}])

    calls = finalize_tool_calls(state)
    assert len(calls) == 1
    assert calls[0].id == "call_1"
    assert calls[0].name == "get_weather"
    assert calls[0].arguments == '{"city":"SF"}'


def test_two_calls_interleaved_by_index():
    state: dict = {}
    accumulate_tool_calls(state, [{"index": 0, "id": "a", "function": {"name": "one", "arguments": "{"}}])
    accumulate_tool_calls(state, [{"index": 1, "id": "b", "function": {"name": "two", "arguments": "["}}])
    accumulate_tool_calls(state, [{"index": 0, "function": {"arguments": '"x":1}'}}])
    accumulate_tool_calls(state, [{"index": 1, "function": {"arguments": "1,2]"}}])

    calls = finalize_tool_calls(state)
    assert [(c.id, c.name, c.arguments) for c in calls] == [
        ("a", "one", '{"x":1}'),
        ("b", "two", "[1,2]"),
    ]


def test_id_and_name_are_not_duplicated_when_repeated():
    state: dict = {}
    fragment = {"index": 0, "id": "call_1", "function": {"name": "echo", "arguments": "{}"}}
    accumulate_tool_calls(state, [fragment])
    accumulate_tool_calls(state, [fragment])

    calls = finalize_tool_calls(state)
    assert calls[0].id == "call_1"
    assert calls[0].name == "echo"
    # arguments legitimately concatenate; id/name must not
    assert calls[0].arguments == "{}{}"


def test_empty_state_yields_no_calls():
    assert finalize_tool_calls({}) == []
