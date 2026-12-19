"""Provider abstraction, HTTP client helper, and normalized event taxonomy."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Dict, List, Literal, Optional, Protocol

import httpx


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
    """One normalized stream/non-stream event."""

    type: Literal["text", "reasoning", "usage", "tool_call", "tool_delta", "diagnostics", "error", "done"]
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


_VALID_PROXY_SCHEMES = ("http://", "https://", "socks5://", "socks5h://")


def validate_proxy_url(proxy_url: Optional[str]) -> Optional[str]:
    if proxy_url is None:
        return None
    cleaned = str(proxy_url).strip()
    if not cleaned:
        return None
    if not cleaned.lower().startswith(_VALID_PROXY_SCHEMES):
        raise ValueError("代理地址需以 http://、https:// 或 socks5:// 开头")
    return cleaned


def make_http_client(
    *,
    timeout: httpx.Timeout,
    proxy_url: Optional[str] = None,
    use_system_proxy: bool = False,
) -> httpx.AsyncClient:
    """Create an httpx.AsyncClient honoring explicit proxy opt-in without accidental dev proxy hijack."""
    cleaned = validate_proxy_url(proxy_url)
    if cleaned:
        return httpx.AsyncClient(timeout=timeout, proxy=cleaned, trust_env=False)
    return httpx.AsyncClient(timeout=timeout, trust_env=bool(use_system_proxy))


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
        stream: bool = True,
    ) -> AsyncIterator[Event]: ...
