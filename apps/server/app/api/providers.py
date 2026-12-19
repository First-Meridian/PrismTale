"""Provider CRUD + model catalogue. Responses never carry key material."""

from __future__ import annotations

import inspect
import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

from ..db import session as dbsession
from ..db import store
from ..providers.base import validate_proxy_url
from ..providers.catalog import ModelListError, list_models
from ..providers.factory import REGISTRY
from ..security import crypto
from ..services import runs

router = APIRouter(tags=["providers"])


class ProviderIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    kind: str = Field(default="openai")
    base_url: Optional[str] = None
    api_key: str = ""
    #: models picked while adding; stored so the chat page can offer them offline
    models: List[str] = Field(default_factory=list)
    default_model: Optional[str] = None
    headers: Dict[str, str] = Field(default_factory=dict)
    proxy_url: Optional[str] = None
    use_system_proxy: bool = False

    @field_validator("proxy_url")
    @classmethod
    def check_proxy(cls, value: Optional[str]) -> Optional[str]:
        return validate_proxy_url(value)


class ProviderPatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=100)
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    default_model: Optional[str] = None
    enabled: Optional[bool] = None
    headers: Optional[Dict[str, str]] = None
    proxy_url: Optional[str] = None
    use_system_proxy: Optional[bool] = None

    @field_validator("proxy_url")
    @classmethod
    def check_proxy(cls, value: Optional[str]) -> Optional[str]:
        return validate_proxy_url(value)


class ProviderOut(BaseModel):
    id: str
    name: str
    kind: str
    base_url: Optional[str] = None
    api_key_set: bool
    default_model: Optional[str] = None
    models: List[str] = Field(default_factory=list)
    headers: Dict[str, str] = Field(default_factory=dict)
    proxy_url: Optional[str] = None
    use_system_proxy: bool = False
    created_at: int
    enabled: bool = True


class ProviderList(BaseModel):
    items: List[ProviderOut]


class ModelOut(BaseModel):
    name: str
    display_name: Optional[str] = None


class ModelListOut(BaseModel):
    items: List[ModelOut]


class ModelSelectionIn(BaseModel):
    models: List[str] = Field(min_length=1)

    @field_validator("models")
    @classmethod
    def normalize_models(cls, models: List[str]) -> List[str]:
        names = [name.strip() for name in models]
        if any(not name for name in names):
            raise ValueError("model names must not be blank")
        return list(dict.fromkeys(names))


class ModelSelectionUpdateIn(ModelSelectionIn):
    models: List[str]


class ModelProbeIn(BaseModel):
    kind: str = Field(default="openai")
    base_url: Optional[str] = None
    api_key: str = ""
    #: reuse a saved key instead of asking the user to retype it
    provider_id: Optional[str] = None
    headers: Dict[str, str] = Field(default_factory=dict)
    proxy_url: Optional[str] = None
    use_system_proxy: bool = False

    @field_validator("proxy_url")
    @classmethod
    def check_proxy(cls, value: Optional[str]) -> Optional[str]:
        return validate_proxy_url(value)


def _clean_headers(raw: Optional[Dict[str, str]]) -> Dict[str, str]:
    out: Dict[str, str] = {}
    for k, v in (raw or {}).items():
        key = str(k).strip()
        if key:
            out[key] = str(v)
    return out


def public(row: Dict[str, Any], models: Optional[List[str]] = None) -> Dict[str, Any]:
    """The only shape a provider may leave the process in."""
    headers = json.loads(row.get("headers_json") or "{}")
    caps = json.loads(row.get("caps_json") or "{}")
    return {
        "id": row["id"],
        "name": row["name"],
        "kind": row["kind"],
        "base_url": row.get("base_url"),
        "api_key_set": bool(row.get("api_key_enc")),
        "default_model": row.get("default_model"),
        "models": models or [],
        "headers": headers if isinstance(headers, dict) else {},
        "proxy_url": caps.get("proxy_url") or None,
        "use_system_proxy": bool(caps.get("use_system_proxy", False)),
        "created_at": row["created_at"],
        "enabled": bool(row.get("enabled", 1)),
    }


async def _names(conn: Any, provider_id: str) -> List[str]:
    return [item["name"] for item in await store.list_models(conn, provider_id)]


def _check_kind(kind: str) -> None:
    if kind not in REGISTRY:
        raise HTTPException(
            status_code=400, detail="未知的 kind：%r（支持 %s）" % (kind, sorted(REGISTRY))
        )


def _norm_base_url(value: Optional[str]) -> str:
    return (value or "").strip().rstrip("/")


async def _call_list_models(
    kind: str,
    api_key: str,
    base_url: Optional[str],
    *,
    headers: Optional[Dict[str, str]] = None,
    proxy_url: Optional[str] = None,
    use_system_proxy: bool = False,
) -> List[Dict[str, Any]]:
    kwargs: Dict[str, Any] = {}
    try:
        sig = inspect.signature(list_models)
        has_varkw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
        if has_varkw or "headers" in sig.parameters:
            kwargs["headers"] = headers
        if has_varkw or "proxy_url" in sig.parameters:
            kwargs["proxy_url"] = proxy_url
        if has_varkw or "use_system_proxy" in sig.parameters:
            kwargs["use_system_proxy"] = use_system_proxy
    except (ValueError, TypeError):
        pass
    return await list_models(kind, api_key, base_url, **kwargs)


@router.post("/providers/models", response_model=ModelListOut)
async def probe_models(body: ModelProbeIn) -> Dict[str, Any]:
    """List models for a provider that may not exist yet (the add flow)."""
    _check_kind(body.kind)
    api_key = body.api_key
    base_url = body.base_url

    headers = _clean_headers(body.headers)
    proxy_url = body.proxy_url
    use_system_proxy = body.use_system_proxy

    if body.provider_id and not api_key:
        async with dbsession.connected() as conn:
            row = await store.get_provider(conn, body.provider_id)
        if row is None:
            raise HTTPException(status_code=404, detail="provider not found")
        if body.kind != row["kind"]:
            raise HTTPException(
                status_code=400, detail="修改接口类型时请重新填写 API 密钥，不能复用已存密钥"
            )
        if body.base_url is not None and _norm_base_url(body.base_url) != _norm_base_url(row.get("base_url")):
            raise HTTPException(
                status_code=400, detail="修改 API 地址时请重新填写 API 密钥，防止已存密钥发送到未知端点"
            )
        api_key = crypto.decrypt(row["api_key_enc"]) if row.get("api_key_enc") else ""
        base_url = row.get("base_url")
        if not headers:
            headers = json.loads(row.get("headers_json") or "{}")
        saved_caps = json.loads(row.get("caps_json") or "{}")
        if proxy_url is None:
            proxy_url = saved_caps.get("proxy_url")
        if not use_system_proxy:
            use_system_proxy = bool(saved_caps.get("use_system_proxy", False))

    try:
        items = await _call_list_models(
            body.kind,
            api_key,
            base_url,
            headers=headers,
            proxy_url=proxy_url,
            use_system_proxy=use_system_proxy,
        )
    except ModelListError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc
    return {"items": items}


@router.get("/providers/{provider_id}/models", response_model=ModelListOut)
async def get_models(provider_id: str, refresh: bool = Query(default=False)) -> Dict[str, Any]:
    """Return saved models, or fetch the upstream catalogue without saving it."""
    async with dbsession.connected() as conn:
        row = await store.get_provider(conn, provider_id)
        if row is None:
            raise HTTPException(status_code=404, detail="provider not found")

        if refresh:
            api_key = crypto.decrypt(row["api_key_enc"]) if row.get("api_key_enc") else ""
            saved_headers = json.loads(row.get("headers_json") or "{}")
            saved_caps = json.loads(row.get("caps_json") or "{}")
            try:
                items = await _call_list_models(
                    row["kind"],
                    api_key,
                    row.get("base_url"),
                    headers=saved_headers if isinstance(saved_headers, dict) else {},
                    proxy_url=saved_caps.get("proxy_url"),
                    use_system_proxy=bool(saved_caps.get("use_system_proxy", False)),
                )
            except ModelListError as exc:
                raise HTTPException(status_code=exc.status, detail=str(exc)) from exc
            return {"items": items}

        return {
            "items": [
                {"name": item["name"], "display_name": item.get("display_name")}
                for item in await store.list_models(conn, provider_id)
            ]
        }


@router.post("/providers/{provider_id}/models", response_model=ProviderOut)
async def add_provider_models(provider_id: str, body: ModelSelectionIn) -> Dict[str, Any]:
    """Add only the selected models, preserving existing models and the default."""
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        if await store.get_provider(conn, provider_id) is None:
            raise HTTPException(status_code=404, detail="provider not found")
        await store.add_models(
            conn, provider_id, [{"name": name} for name in body.models], commit=False
        )
        await conn.execute(
            "UPDATE providers SET default_model = ? WHERE id = ?"
            " AND (default_model IS NULL OR default_model = '')",
            (body.models[0], provider_id),
        )
        await conn.commit()
        row = await store.get_provider(conn, provider_id)
        return public(row, await _names(conn, provider_id))


@router.put("/providers/{provider_id}/models", response_model=ProviderOut)
async def update_provider_models(provider_id: str, body: ModelSelectionUpdateIn) -> Dict[str, Any]:
    """Save the model selection without changing existing sessions or retained model metadata."""
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        row = await store.get_provider(conn, provider_id)
        if row is None:
            raise HTTPException(status_code=404, detail="provider not found")
        selected = set(body.models)
        removed = [(provider_id, name) for name in await _names(conn, provider_id) if name not in selected]
        await conn.executemany("DELETE FROM models WHERE provider_id = ? AND name = ?", removed)
        await store.add_models(
            conn, provider_id, [{"name": name} for name in body.models], commit=False
        )
        default_model = row.get("default_model")
        if default_model not in selected:
            default_model = body.models[0] if body.models else None
        await conn.execute(
            "UPDATE providers SET default_model = ? WHERE id = ?", (default_model, provider_id)
        )
        await conn.commit()
        row = await store.get_provider(conn, provider_id)
        return public(row, await _names(conn, provider_id))


@router.post("/providers", status_code=201, response_model=ProviderOut)
async def create_provider(body: ProviderIn) -> Dict[str, Any]:
    _check_kind(body.kind)
    encrypted = crypto.encrypt(body.api_key) if body.api_key else None

    caps_payload: Dict[str, Any] = {}
    if body.proxy_url:
        caps_payload["proxy_url"] = body.proxy_url
    if body.use_system_proxy:
        caps_payload["use_system_proxy"] = True

    default_model = body.default_model or (body.models[0] if body.models else None)
    async with dbsession.connected() as conn:
        created = await store.insert_provider(
            conn,
            name=body.name,
            kind=body.kind,
            base_url=body.base_url,
            api_key_enc=encrypted,
            headers=_clean_headers(body.headers),
            caps=caps_payload,
            default_model=default_model,
        )
        if body.models:
            await store.replace_models(
                conn, created["id"], [{"name": name} for name in body.models]
            )
        row = await store.get_provider(conn, created["id"])
        return public(row, await _names(conn, created["id"]))


@router.get("/providers", response_model=ProviderList)
async def list_providers() -> Dict[str, List[Dict[str, Any]]]:
    async with dbsession.connected() as conn:
        rows = await store.list_providers(conn)
        items = [public(row, await _names(conn, row["id"])) for row in rows]
    return {"items": items}


@router.patch("/providers/{provider_id}", response_model=ProviderOut)
async def patch_provider(provider_id: str, body: ProviderPatch) -> Dict[str, Any]:
    fields: Dict[str, Any] = {}
    if body.name is not None:
        fields["name"] = body.name
    if body.base_url is not None:
        fields["base_url"] = body.base_url.strip() or None
    if body.api_key is not None:
        fields["api_key_enc"] = crypto.encrypt(body.api_key) if body.api_key else None
    if body.default_model is not None:
        fields["default_model"] = body.default_model
    if body.enabled is not None:
        fields["enabled"] = int(body.enabled)
    if body.headers is not None:
        fields["headers_json"] = json.dumps(_clean_headers(body.headers), ensure_ascii=False)

    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        await provider_idle(conn, provider_id)
        current = await store.get_provider(conn, provider_id)
        if current is None:
            raise HTTPException(status_code=404, detail="provider not found")
        if "proxy_url" in body.model_fields_set or body.use_system_proxy is not None:
            caps = json.loads(current.get("caps_json") or "{}")
            if "proxy_url" in body.model_fields_set:
                if body.proxy_url:
                    caps["proxy_url"] = body.proxy_url
                else:
                    caps.pop("proxy_url", None)
            if body.use_system_proxy is not None:
                if body.use_system_proxy:
                    caps["use_system_proxy"] = True
                else:
                    caps.pop("use_system_proxy", None)
            fields["caps_json"] = json.dumps(caps, ensure_ascii=False)
        if (
            body.base_url is not None
            and _norm_base_url(body.base_url) != _norm_base_url(current.get("base_url"))
            and current.get("api_key_enc")
            and body.api_key is None
        ):
            raise HTTPException(
                status_code=400,
                detail="修改 API 地址时需同时重新填写 API 密钥（如本地服务无需密钥，请勾选清空密钥）",
            )
        await store.update_provider(conn, provider_id, fields)
        row = await store.get_provider(conn, provider_id)
        return public(row, await _names(conn, provider_id))


@router.delete("/providers/{provider_id}", status_code=204)
async def delete_provider(provider_id: str, force: bool = Query(default=False)) -> None:
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        await provider_idle(conn, provider_id)
        row = await store.get_provider(conn, provider_id)
        if row is None:
            raise HTTPException(status_code=404, detail="provider not found")

        # The legacy force flag no longer permits destroying conversation history.
        await store.delete_provider(conn, provider_id)


async def provider_idle(conn, provider_id: str):
    cursor = await conn.execute("SELECT id FROM sessions WHERE provider_id=?", (provider_id,))
    for row in await cursor.fetchall():
        await runs.require_idle(conn, row["id"])


class MigrateIn(BaseModel):
    target_provider_id: str
    model: str = Field(min_length=1, max_length=200)


@router.post("/providers/{provider_id}/migrate")
async def migrate_provider(provider_id: str, body: MigrateIn):
    if provider_id == body.target_provider_id:
        raise HTTPException(400, "请选择不同的目标供应商")
    async with dbsession.connected() as conn:
        await conn.execute("BEGIN IMMEDIATE")
        await provider_idle(conn, provider_id)
        target = await store.get_provider(conn, body.target_provider_id)
        if not target or not target.get("enabled", 1):
            raise HTTPException(400, "目标供应商不存在或已停用")
        if not await store.get_provider(conn, provider_id):
            raise HTTPException(404, "来源供应商不存在")
        cursor = await conn.execute("SELECT id,provider_id,params_json FROM sessions WHERE provider_id=?", (provider_id,))
        sessions = await cursor.fetchall()
        for session in sessions:
            params = json.loads(session["params_json"] or "{}")
            if session["provider_id"] == provider_id and params.get("context"):
                params["context"]["context_window"] = None
            await conn.execute("UPDATE sessions SET params_json=?,updated_at=? WHERE id=?", (json.dumps(params, ensure_ascii=False), store.now(), session["id"]))
        await conn.execute("UPDATE sessions SET provider_id=?,model_name=? WHERE provider_id=?",
                           (body.target_provider_id, body.model, provider_id))
        await conn.commit()
        return {"migrated": len(sessions)}
