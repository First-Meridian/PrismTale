"""Liveness probe. Kept dependency-free: it must answer even if the DB is busy."""

from fastapi import APIRouter

router = APIRouter(tags=["health"])


@router.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}
