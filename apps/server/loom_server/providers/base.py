"""Provider abstraction (ARCHITECTURE §4.1), M1 slice.

Only what the chat path needs: capabilities, a normalized event stream, and an
error type that carries a machine-readable code. Message shaping lives in
``shape.py`` of the engine later; M1 sends OpenAI-shaped messages directly.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Dict, List, Literal, Optional, Protocol


@dataclass(frozen=True)
class Capabilities:
    stream: bool = True
    tools: bool = False
    parallel_tools: bool = False
    prefill: bool = False
    system_multiple: bool = True
    vision: bool = False
    reasoning: bool = False
    json_mode: bool = False


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: str


@dataclass
class ToolCallDelta:
    index: int
    id: str = ""
    name: str = ""
    arguments: str = ""


@dataclass
class Event:
    """One normalized stream event."""

    type: Literal["text", "usage", "tool_call", "tool_delta", "diagnostics", "error", "done"]
    text: str = ""
    usage: Optional[Dict[str, int]] = None
    tool_calls: List[ToolCall] = field(default_factory=list)
    code: str = ""
    message: str = ""
    retryable: bool = False
    tool_deltas: List[ToolCallDelta] = field(default_factory=list)
    diagnostics: Optional[Dict[str, Any]] = None


class ProviderError(RuntimeError):
    """Carries the API's error code taxonomy, not a stack trace."""

    def __init__(self, code: str, message: str, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable

    def as_event(self) -> Event:
        return Event(
            type="error", code=self.code, message=self.message, retryable=self.retryable
        )


class Provider(Protocol):
    capabilities: Capabilities

    def stream(
        self,
        *,
        model: str,
        messages: List[Dict[str, Any]],
        params: Optional[Dict[str, Any]] = None,
        cancel: Optional[Any] = None,
        tools: Optional[List[Dict[str, Any]]] = None,
        tool_choice: Optional[Any] = None,
    ) -> AsyncIterator[Event]: ...
