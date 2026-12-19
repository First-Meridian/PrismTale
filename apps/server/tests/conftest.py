import pytest


@pytest.fixture(autouse=True)
def isolate_tools(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOM_TOOL_ROOT", str(tmp_path / "tools"))
