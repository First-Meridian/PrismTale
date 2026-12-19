"""Optional password authentication endpoints (/api/auth/*)."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from ..security import auth

router = APIRouter(tags=["auth"])


class AuthStatusOut(BaseModel):
    auth_enabled: bool
    authenticated: bool


class AuthLoginIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    password: str = Field(min_length=1, max_length=500)


class AuthLoginOut(BaseModel):
    authenticated: bool
    token: Optional[str] = None
    expires_at: Optional[int] = None


@router.get("/auth/status", response_model=AuthStatusOut)
async def auth_status(request: Request):
    enabled = auth.auth_enabled()
    return {
        "auth_enabled": enabled,
        "authenticated": (not enabled) or auth.is_request_authenticated(request),
    }


@router.post("/auth/login", response_model=AuthLoginOut)
async def auth_login(body: AuthLoginIn, request: Request, response: Response):
    if not auth.auth_enabled():
        return {"authenticated": True, "token": None, "expires_at": None}
    if not auth.verify_password(body.password):
        raise HTTPException(401, "访问密码不正确")
    token, expires_at = auth.issue_token()
    is_https = (
        request.url.scheme == "https"
        or (request.headers.get("x-forwarded-proto") or "").lower() == "https"
    )
    response.set_cookie(
        key=auth.AUTH_COOKIE_NAME,
        value=token,
        max_age=auth.token_ttl_seconds(),
        httponly=True,
        samesite="lax",
        secure=is_https,
        path="/",
    )
    return {"authenticated": True, "token": token, "expires_at": expires_at}


@router.post("/auth/logout", response_model=AuthStatusOut)
async def auth_logout(response: Response):
    response.delete_cookie(key=auth.AUTH_COOKIE_NAME, path="/")
    return {"auth_enabled": auth.auth_enabled(), "authenticated": not auth.auth_enabled()}
