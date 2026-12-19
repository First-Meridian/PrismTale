"""Canary semantics: a swapped secret must refuse to start, never degrade."""

import asyncio

import pytest
from cryptography.fernet import Fernet

from loom_server.db import session as dbsession
from loom_server.db import store
from loom_server.security import crypto


def _use(tmp_path, monkeypatch, key: str) -> None:
    monkeypatch.setenv("LOOM_DB", str(tmp_path / "loom.db"))
    monkeypatch.setenv("LOOM_SECRET", key)
    monkeypatch.delenv("LOOM_SECRET_FILE", raising=False)
    crypto.reset_cache()


def test_roundtrip_and_ciphertext_is_not_plaintext(tmp_path, monkeypatch):
    _use(tmp_path, monkeypatch, Fernet.generate_key().decode())
    blob = crypto.encrypt("sk-super-secret")
    assert crypto.decrypt(blob) == "sk-super-secret"
    assert b"sk-super-secret" not in blob


def test_canary_is_written_once(tmp_path, monkeypatch):
    _use(tmp_path, monkeypatch, Fernet.generate_key().decode())

    async def scenario() -> str:
        await dbsession.migrate()
        async with dbsession.connected() as conn:
            await crypto.verify_canary(conn)
            await crypto.verify_canary(conn)  # idempotent
            cursor = await conn.execute("SELECT COUNT(*) AS n FROM settings WHERE k = ?", (crypto.CANARY_SETTING,))
            row = await cursor.fetchone()
            await cursor.close()
            return str(row["n"])

    assert asyncio.run(scenario()) == "1"


def test_swapped_secret_refuses_with_provider_count(tmp_path, monkeypatch):
    _use(tmp_path, monkeypatch, Fernet.generate_key().decode())

    async def bootstrap() -> None:
        await dbsession.migrate()
        async with dbsession.connected() as conn:
            await crypto.verify_canary(conn)
            await store.insert_provider(
                conn, name="p", kind="openai", base_url=None, api_key_enc=crypto.encrypt("sk-original")
            )

    asyncio.run(bootstrap())

    # same database, different key
    monkeypatch.setenv("LOOM_SECRET", Fernet.generate_key().decode())
    crypto.reset_cache()

    async def verify() -> None:
        async with dbsession.connected() as conn:
            await crypto.verify_canary(conn)

    with pytest.raises(crypto.SecretError) as info:
        asyncio.run(verify())

    message = str(info.value)
    assert "不匹配" in message
    assert "现有 1 个 provider" in message


def test_garbage_secret_is_rejected_with_a_hint(tmp_path, monkeypatch):
    _use(tmp_path, monkeypatch, "not-a-fernet-key")

    with pytest.raises(crypto.SecretError) as info:
        crypto.load_or_create_key()

    message = str(info.value)
    assert "Fernet" in message
    assert "generate_key" in message


def test_missing_localappdata_is_explained(monkeypatch, tmp_path):
    monkeypatch.delenv("LOOM_SECRET", raising=False)
    monkeypatch.delenv("LOOM_SECRET_FILE", raising=False)
    monkeypatch.delenv("LOCALAPPDATA", raising=False)
    crypto.reset_cache()

    with pytest.raises(crypto.SecretError) as info:
        crypto.load_or_create_key()

    assert "LOCALAPPDATA" in str(info.value)
