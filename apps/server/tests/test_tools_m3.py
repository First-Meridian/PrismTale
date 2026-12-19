"""Legacy tool registry utilities; chat submission is covered in test_tool_chat."""
from loom_server.services.tools import ToolBinding, ToolRegistry

def _binding(handler: str, mode: str, name: str = "tool") -> ToolBinding:
    return ToolBinding(
        name=name,
        description="",
        parameters={"type": "object", "properties": {}},
        handler={"kind": "builtin", "id": handler},
        result_mode=mode,
    )



def test_echo_buffer_returns_payload(tmp_path):
    registry = ToolRegistry(tmp_path)
    result = registry.call(_binding("echo_buffer", "as_reply"), {"buffer_content": "正文"})
    assert result.ok
    assert result.payload == "正文"
    assert "2 chars" in result.text



def test_fs_read_stays_inside_the_sandbox(tmp_path):
    (tmp_path / "note.txt").write_text("hello", encoding="utf-8")
    registry = ToolRegistry(tmp_path)

    inside = registry.call(_binding("fs_read", "as_tool_message"), {"path": "note.txt"})
    assert inside.ok and inside.text == "hello"

    escape = registry.call(_binding("fs_read", "as_tool_message"), {"path": "../outside.txt"})
    assert not escape.ok
    assert "escapes sandbox" in escape.error



def test_fs_list_lists_directories(tmp_path):
    (tmp_path / "a.txt").write_text("x", encoding="utf-8")
    (tmp_path / "sub").mkdir()
    registry = ToolRegistry(tmp_path)

    result = registry.call(_binding("fs_list", "as_tool_message"), {"path": "."})
    assert result.ok
    assert "a.txt" in result.text
    assert "sub/" in result.text



def test_parse_tool_blocks():
    from loom_server.services.tools import parse_tool_blocks

    text = '前缀\n```tool\n{"name":"read_buffer","args":{"buffer_content":"x"}}\n```\n后缀'
    parsed = parse_tool_blocks(text)
    assert parsed == [{"name": "read_buffer", "args": {"buffer_content": "x"}}]
    assert parse_tool_blocks("没有工具块") == []
    assert parse_tool_blocks("```tool\nnot json\n```") == []
