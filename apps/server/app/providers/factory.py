"""Provider factory + capability lookup (M5).

One place decides which adapter a ``kind`` maps to and what it can do, so the
degradation logic in the chat service never has to know provider specifics.
"""

from __future__ import annotations

import json
from typing import Any, Dict, Optional, Type

from .anthropic import AnthropicProvider
from .base import Capabilities, Provider
from .gemini import GeminiProvider
from .openai import OpenAIProvider

REGISTRY: Dict[str, Type[Any]] = {
    "openai": OpenAIProvider,
    "anthropic": AnthropicProvider,
    "gemini": GeminiProvider,
}

DEFAULT_BASE_URLS = {
    "openai": "https://api.openai.com/v1",
    "anthropic": "https://api.anthropic.com/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta",
}


class UnsupportedKind(ValueError):
    pass


def capabilities_for(kind: str) -> Capabilities:
    cls = REGISTRY.get(kind)
    if cls is None:
        return Capabilities(stream=False)
    return cls.capabilities


def build_provider(row: Dict[str, Any], api_key: str) -> Provider:
    kind = str(row.get("kind") or "")
    cls = REGISTRY.get(kind)
    if cls is None:
        raise UnsupportedKind("未实现的 provider kind：%r（支持 %s）" % (kind, sorted(REGISTRY)))
    headers = json.loads(row.get("headers_json") or "{}")
    caps = json.loads(row.get("caps_json") or "{}")
    return cls(
        api_key=api_key,
        base_url=row.get("base_url"),
        headers=headers,
        proxy_url=caps.get("proxy_url"),
        use_system_proxy=bool(caps.get("use_system_proxy", False)),
    )


def describe(kind: str) -> Dict[str, Any]:
    caps = capabilities_for(kind)
    return {
        "kind": kind,
        "base_url": DEFAULT_BASE_URLS.get(kind),
        "stream": caps.stream,
        "tools": caps.tools,
        "prefill": caps.prefill,
        "system_multiple": caps.system_multiple,
        "reasoning": caps.reasoning,
    }
