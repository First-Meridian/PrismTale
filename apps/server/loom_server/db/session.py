"""SQLite access + migrations.

One rule: the schema is created in full or not at all. The migration runner tracks
its position in ``PRAGMA user_version`` so ``.tables`` keeps matching the schema
documented in ARCHITECTURE §5.1 (no bookkeeping table).
"""

from __future__ import annotations

import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator, Optional

import aiosqlite

#: Project root (apps/server/loom_server/db/session.py -> up 4).
REPO_ROOT = Path(__file__).resolve().parents[4]
MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"


def db_path() -> Path:
    """``LOOM_DB`` wins, otherwise <project root>/data/loom.db (git-ignored)."""
    override: Optional[str] = os.environ.get("LOOM_DB")
    if override:
        return Path(override).expanduser().resolve()
    return REPO_ROOT / "data" / "loom.db"


async def connect() -> aiosqlite.Connection:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = await aiosqlite.connect(path)
    conn.row_factory = aiosqlite.Row
    # per-connection, so it must be set on every connect (WAL is persistent)
    await conn.execute("PRAGMA foreign_keys = ON")
    await conn.execute("PRAGMA journal_mode = WAL")
    return conn


async def current_version(conn: aiosqlite.Connection) -> int:
    cursor = await conn.execute("PRAGMA user_version")
    row = await cursor.fetchone()
    await cursor.close()
    return int(row[0]) if row else 0


@asynccontextmanager
async def connected() -> AsyncIterator[aiosqlite.Connection]:
    conn = await connect()
    try:
        yield conn
    finally:
        await conn.close()


async def migrate() -> int:
    """Apply every pending ``NNN_*.sql`` in order; return the resulting version."""
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)

    conn = await aiosqlite.connect(path)
    try:
        await conn.execute("PRAGMA journal_mode = WAL")
        applied = await current_version(conn)

        for sql_file in sorted(MIGRATIONS_DIR.glob("*.sql")):
            version = int(sql_file.name.split("_", 1)[0])
            if version <= applied:
                continue
            await conn.executescript(sql_file.read_text(encoding="utf-8"))
            await conn.execute(f"PRAGMA user_version = {version}")
            await conn.commit()
            applied = version

        return applied
    finally:
        await conn.close()
