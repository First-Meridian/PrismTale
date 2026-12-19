"""FastAPI entrypoint.

M1 adds provider CRUD, sessions/messages, the chat SSE path, and request logs.
The preset engine is intentionally not wired in yet (M1 boundary).
"""

from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .api import (
    auth as auth_api,
    backup,
    characters,
    chat,
    health,
    importers,
    logs,
    lorebooks,
    presets,
    providers,
    regex_rules,
    sessions,
    settings,
    variables,
)
from .db import session
from .security import auth as auth_security, crypto
from .services import presets as preset_service
from .services import runs, frozen_presets

logger = logging.getLogger("app")

DEV_ORIGINS = ["http://127.0.0.1:5173", "http://localhost:5173"]
DEV_ORIGIN_REGEX = (
    r"^http://(?:localhost|127\.0\.0\.1|"
    r"10\.\d{1,3}\.\d{1,3}\.\d{1,3}|"
    r"192\.168\.\d{1,3}\.\d{1,3}|"
    r"172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}):\d+$"
)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    version = await session.migrate()

    # Prove the key against the stored canary before serving anything. A silent
    # mismatch would surface later as 401s from every provider, sending the user
    # to their API bill instead of their environment.
    async with session.connected() as conn:
        try:
            await crypto.verify_canary(conn)
        except crypto.SecretError as exc:
            logger.critical("拒绝启动：%s", exc)
            raise RuntimeError(str(exc)) from exc
        seeded = await preset_service.seed_builtin(conn)
        if seeded:
            logger.info("seeded %d builtin presets", seeded)

    app.state.schema_version = version
    await runs.recover()
    await frozen_presets.migrate_existing()
    logger.info("schema_version=%s secret=%s", version, crypto.describe_secret_location())
    try:
        yield
    finally:
        await runs.shutdown()


def create_app() -> FastAPI:
    app = FastAPI(title="PrismTale", version="0.2.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=DEV_ORIGINS,
        allow_origin_regex=DEV_ORIGIN_REGEX,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def optional_auth_middleware(request: Request, call_next):
        path = request.url.path
        if (
            request.method != "OPTIONS"
            and path.startswith("/api/")
            and path not in auth_security.PUBLIC_API_PATHS
            and auth_security.auth_enabled()
            and not auth_security.is_request_authenticated(request)
        ):
            return JSONResponse({"detail": "请先登录 PrismTale"}, status_code=401)
        return await call_next(request)

    for router in (
        health.router,
        auth_api.router,
        backup.router,
        providers.router,
        sessions.router,
        chat.router,
        logs.router,
        presets.router,
        settings.router,
        characters.router,
        lorebooks.router,
        regex_rules.router,
        variables.router,
        importers.router,
    ):
        app.include_router(router, prefix="/api")

    static_dir_env = os.environ.get("APP_STATIC_DIR", "").strip()
    if static_dir_env:
        static_root = Path(static_dir_env).resolve()
        index_html = static_root / "index.html"
        if index_html.is_file():
            assets_dir = static_root / "assets"
            if assets_dir.is_dir():
                app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="static-assets")

            @app.get("/{full_path:path}", include_in_schema=False)
            async def serve_spa(full_path: str):
                if full_path == "api" or full_path.startswith("api/"):
                    return JSONResponse({"detail": "Not Found"}, status_code=404)
                candidate = (static_root / full_path).resolve()
                if full_path and candidate.is_relative_to(static_root) and candidate.is_file():
                    return FileResponse(candidate)
                return FileResponse(index_html)

    return app


app = create_app()
