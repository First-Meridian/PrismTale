"""Model listing per provider kind (M6).

Each vendor exposes its catalogue at a different path with a different envelope,
so the shapes are parsed here and nowhere else. Keys are never echoed back: any
error string is redacted before it can reach the client.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

import httpx

from .anthropic import API_VERSION, DEFAULT_BASE_URL as ANTHROPIC_BASE
from .base import make_http_client
from .factory import DEFAULT_BASE_URLS
from .gemini import DEFAULT_BASE_URL as GEMINI_BASE
from .openai import DEFAULT_BASE_URL as OPENAI_BASE


class ModelListError(RuntimeError):
    def __init__(self, message: str, status: int = 502) -> None:
        super().__init__(message)
        self.status = status


def _redact(text: str, secret: str) -> str:
    if secret:
        text = text.replace(secret, "sk-***")
    return text.strip()[:400]


def _openai(items: List[Dict[str, Any]]) -> List[Dict[str, str]]:
    return [
        {"name": str(item["id"]), "display_name": str(item.get("id"))}
        for item in items
        if item.get("id")
    ]


def _anthropic(items: List[Dict[str, Any]]) -> List[Dict[str, str]]:
    return [
        {"name": str(item["id"]), "display_name": str(item.get("display_name") or item["id"])}
        for item in items
        if item.get("id")
    ]


def _gemini(items: List[Dict[str, Any]]) -> List[Dict[str, str]]:
    out: List[Dict[str, str]] = []
    for item in items:
        raw = str(item.get("name") or "")
        if not raw:
            continue
        name = raw[len("models/") :] if raw.startswith("models/") else raw
        out.append({"name": name, "display_name": str(item.get("displayName") or name)})
    return out


async def list_models(
    kind: str,
    api_key: str,
    base_url: Optional[str] = None,
    client: Optional[httpx.AsyncClient] = None,
    *,
    headers: Optional[Dict[str, str]] = None,
    proxy_url: Optional[str] = None,
    use_system_proxy: bool = False,
) -> List[Dict[str, str]]:
    own_client = client is None
    http = client or make_http_client(
        timeout=httpx.Timeout(20.0, connect=10.0),
        proxy_url=proxy_url,
        use_system_proxy=use_system_proxy,
    )
    extra_headers = dict(headers or {})
    try:
        if kind == "openai":
            base = (base_url or DEFAULT_BASE_URLS["openai"] or OPENAI_BASE).rstrip("/")
            req_headers = {"Authorization": "Bearer %s" % api_key} if api_key else {}
            req_headers.update(extra_headers)
            response = await http.get("%s/models" % base, headers=req_headers)
            parser = _openai
        elif kind == "anthropic":
            base = (base_url or ANTHROPIC_BASE).rstrip("/")
            req_headers = {"x-api-key": api_key, "anthropic-version": API_VERSION}
            req_headers.update(extra_headers)
            response = await http.get("%s/models?limit=1000" % base, headers=req_headers)
            parser = _anthropic
        elif kind == "gemini":
            base = (base_url or GEMINI_BASE).rstrip("/")
            req_headers = {"x-goog-api-key": api_key}
            req_headers.update(extra_headers)
            response = await http.get("%s/models?pageSize=1000" % base, headers=req_headers)
            parser = _gemini
        else:
            raise ModelListError("未知的 provider kind：%r" % kind, status=400)

        if response.status_code >= 400:
            raise ModelListError(
                _redact(
                    "获取模型列表失败（HTTP %d）：%s" % (response.status_code, response.text),
                    api_key,
                ),
                status=401 if response.status_code in (401, 403) else 502,
            )

        payload = response.json()
        items = payload.get("data") if "data" in payload else payload.get("models")
        if not isinstance(items, list):
            raise ModelListError("未识别的模型列表响应：%s" % _redact(str(payload), api_key))
        return parser([item for item in items if isinstance(item, dict)])
    except httpx.HTTPError as exc:
        raise ModelListError(_redact("连接上游失败：%s" % exc, api_key)) from exc
    finally:
        if own_client:
            await http.aclose()


def default_base_url(kind: str) -> Optional[str]:
    return DEFAULT_BASE_URLS.get(kind)
