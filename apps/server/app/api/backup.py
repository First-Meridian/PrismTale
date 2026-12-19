"""Online transactional SQLite + avatar asset backup endpoints."""
from __future__ import annotations

import asyncio
import io
import json
import sqlite3
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict

from fastapi import APIRouter, Response
from pydantic import BaseModel, Field

from ..db import session as dbsession
from ..security import auth as auth_security
from ..services import character_cards

router = APIRouter(tags=["backup"])


class BackupInfoOut(BaseModel):
    db_size_bytes: int
    wal_size_bytes: int = 0
    schema_version: int
    avatar_files_count: int
    auth_enabled: bool = False
    counts: Dict[str, int] = Field(default_factory=dict)


@router.get("/backup/info", response_model=BackupInfoOut)
async def backup_info():
    db_file = dbsession.db_path()
    db_size = db_file.stat().st_size if db_file.exists() else 0
    wal_file = Path(f"{db_file}-wal")
    wal_size = wal_file.stat().st_size if wal_file.exists() else 0
    avatars_root = character_cards.avatars_dir()
    avatar_count = sum(1 for p in avatars_root.iterdir() if p.is_file()) if avatars_root.is_dir() else 0

    counts: Dict[str, int] = {}
    schema_version = 0
    async with dbsession.connected() as conn:
        schema_version = await dbsession.current_version(conn)
        for key, sql in (
            ("providers", "SELECT COUNT(*) FROM providers"),
            ("sessions", "SELECT COUNT(*) FROM sessions"),
            ("messages", "SELECT COUNT(*) FROM messages"),
            ("presets", "SELECT COUNT(*) FROM presets"),
            ("characters", "SELECT COUNT(*) FROM character_cards WHERE deleted_at IS NULL"),
            ("lorebooks", "SELECT COUNT(*) FROM lorebooks"),
            ("regex_rules", "SELECT COUNT(*) FROM regex_rules"),
            ("variables_sessions", "SELECT COUNT(DISTINCT session_id) FROM session_variables WHERE scope = 'chat'"),
        ):
            cur = await conn.execute(sql)
            counts[key] = int((await cur.fetchone())[0])
            await cur.close()
    return {
        "db_size_bytes": db_size,
        "wal_size_bytes": wal_size,
        "schema_version": schema_version,
        "avatar_files_count": avatar_count,
        "auth_enabled": auth_security.auth_enabled(),
        "counts": counts,
    }


def _create_backup_zip_bytes(db_file: Path, avatars_root: Path) -> bytes:
    with tempfile.TemporaryDirectory(prefix="prismtale-backup-") as tmp_dir:
        snapshot_db = Path(tmp_dir) / "app.db"
        src = sqlite3.connect(str(db_file), timeout=30.0)
        dst = sqlite3.connect(str(snapshot_db))
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.write(snapshot_db, arcname="app.db")
            avatar_names = []
            if avatars_root.is_dir():
                for item in sorted(avatars_root.iterdir()):
                    if item.is_file():
                        arc = f"assets/avatars/{item.name}"
                        zf.write(item, arcname=arc)
                        avatar_names.append(item.name)
            manifest = {
                "app": "PrismTale",
                "exported_at": datetime.now(timezone.utc).isoformat(),
                "db_file": "app.db",
                "avatars": avatar_names,
            }
            zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        return buf.getvalue()


@router.get("/backup/export")
async def export_backup():
    db_file = dbsession.db_path()
    avatars_root = character_cards.avatars_dir()
    zip_bytes = await asyncio.to_thread(_create_backup_zip_bytes, db_file, avatars_root)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    filename = f"prismtale-backup-{stamp}.zip"
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
