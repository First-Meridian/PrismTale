"""Optional single-password authentication for public / LAN / Docker deployments.

Disabled by default (zero friction on localhost). Set ``APP_AUTH_PASSWORD`` to
enable HMAC-SHA256 signed HttpOnly cookie + Bearer token protection for ``/api/*``.
"""
from __future__ import annotations

import hashlib
import hmac
import os
import time
from typing import Optional, Tuple

from fastapi import Request

AUTH_COOKIE_NAME = "prismtale_auth"
DEFAULT_TTL_HOURS = 168  # 7 days

PUBLIC_API_PATHS = {
    "/api/health",
    "/api/auth/status",
    "/api/auth/login",
    "/api/auth/logout",
}


def configured_password() -> str:
    return os.environ.get("APP_AUTH_PASSWORD", "").strip()


def auth_enabled() -> bool:
    return bool(configured_password())


def token_ttl_seconds() -> int:
    raw = os.environ.get("APP_AUTH_TTL_HOURS", "").strip()
    try:
        hours = max(1, min(24 * 365, int(raw))) if raw else DEFAULT_TTL_HOURS
    except ValueError:
        hours = DEFAULT_TTL_HOURS
    return hours * 3600


def _signing_key() -> bytes:
    pwd = configured_password()
    secret_salt = os.environ.get("APP_SECRET", "") or os.environ.get("APP_SECRET_FILE", "") or "prismtale-local"
    return hashlib.sha256(f"prismtale-auth-v1:{pwd}:{secret_salt}".encode("utf-8")).digest()


def verify_password(candidate: str) -> bool:
    expected = configured_password()
    if not expected:
        return True
    return hmac.compare_digest(candidate.encode("utf-8"), expected.encode("utf-8"))


def issue_token(*, now: Optional[int] = None) -> Tuple[str, int]:
    exp = int(now if now is not None else time.time()) + token_ttl_seconds()
    payload = f"v1.{exp}".encode("ascii")
    sig = hmac.new(_signing_key(), payload, hashlib.sha256).hexdigest()
    return f"v1.{exp}.{sig}", exp


def verify_token(token: Optional[str], *, now: Optional[int] = None) -> bool:
    if not auth_enabled():
        return True
    if not token or not isinstance(token, str):
        return False
    parts = token.strip().split(".")
    if len(parts) != 3 or parts[0] != "v1":
        return False
    try:
        exp = int(parts[1])
    except ValueError:
        return False
    cur = int(now if now is not None else time.time())
    if exp < cur:
        return False
    expected_sig = hmac.new(_signing_key(), f"v1.{exp}".encode("ascii"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(parts[2], expected_sig)


def extract_request_token(request: Request) -> Optional[str]:
    auth_header = request.headers.get("authorization") or ""
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip()
    cookie_val = request.cookies.get(AUTH_COOKIE_NAME)
    if cookie_val:
        return cookie_val.strip()
    return None


def is_request_authenticated(request: Request) -> bool:
    if not auth_enabled():
        return True
    return verify_token(extract_request_token(request))
