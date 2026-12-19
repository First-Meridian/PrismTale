"""Fernet key management + startup canary.

Rules (M1 security contract):

* ``APP_SECRET`` wins (docker/CI); otherwise the key lives in
  ``%LOCALAPPDATA%\\app-server\\secret`` -- not ``~/.app-server`` (HOME is unreliable on
  Windows) and not ``%APPDATA%`` (roaming would sync the key to a domain server).
* ACL: lock the **directory first**, then write the file, so the file inherits a
  locked-down parent instead of sitting in an inherited-ACL window.
* ``icacls`` failure is fatal, not cosmetic: a silently un-hardened key is worse
  than no key, because everything still "works".
* Startup must prove the key against a canary. A mismatch refuses to start;
  degrading to "provider without key" would send the user to their API bill
  instead of their environment.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken

CANARY_SETTING = "secret.canary"
CANARY_PLAINTEXT = "app-canary-v1"


class SecretError(RuntimeError):
    """Key material is missing, unreadable, or does not match the database."""


# --------------------------------------------------------------------------- #
# location + ACL
# --------------------------------------------------------------------------- #
def secret_path() -> Path:
    override = os.environ.get("APP_SECRET_FILE")
    if override:
        return Path(override).expanduser()

    local_appdata = os.environ.get("LOCALAPPDATA")
    if not local_appdata:
        raise SecretError(
            "当前环境没有 LOCALAPPDATA。请设置 APP_SECRET（密钥内容）"
            "或 APP_SECRET_FILE（密钥文件路径）。"
        )
    return Path(local_appdata) / "app-server" / "secret"


def _principal() -> str:
    user = os.environ.get("USERNAME")
    if not user:
        raise SecretError("当前环境没有 USERNAME，无法设置密钥文件权限。")
    domain = os.environ.get("USERDOMAIN")
    return "%s\\%s" % (domain, user) if domain else user


def _sid() -> str:
    """SID of the *current process token*.

    Names are ambiguous (a domain account and a local account can share a name,
    and an elevated process may be a different principal entirely); a SID is not.
    Falls back to DOMAIN\\USERNAME if ``whoami`` is unavailable.
    """
    try:
        proc = subprocess.run(
            ["whoami", "/user", "/fo", "csv", "/nh"],
            capture_output=True,
            text=True,
            timeout=10,
        )
    except (OSError, subprocess.SubprocessError):
        return _principal()
    if proc.returncode != 0:
        return _principal()
    fields = [part.strip().strip('"') for part in proc.stdout.strip().split(",")]
    sid = fields[-1] if fields else ""
    # icacls only accepts a SID when it is prefixed with "*"; a bare SID is parsed
    # as an account *name* and fails with 1332 ("no mapping").
    return "*%s" % sid if sid.startswith("S-1-") else _principal()


def _lock(target: Path, *, directory: bool = False) -> None:
    """Replace inherited ACLs with owner-only access (chmod on POSIX, icacls on Windows)."""
    if os.name != "nt":
        try:
            os.chmod(target, 0o700 if directory else 0o600)
        except OSError as exc:
            raise SecretError("无法设置密钥文件权限 %s：%s" % (target, exc)) from exc
        return
    rights = "(OI)(CI)F" if directory else "F"
    args = [
        "icacls",
        str(target),
        "/inheritance:r",
        "/grant:r",
        "%s:%s" % (_sid(), rights),
        # Administrators are dropped on purpose: they can take ownership anyway,
        # so granting them is pure surplus. Opt in for domain environments.
        "/grant:r",
        "SYSTEM:%s" % rights,
    ]
    if os.environ.get("APP_SECRET_GRANT_ADMINS") == "1":
        args += ["/grant:r", "BUILTIN\\Administrators:%s" % rights]

    proc = subprocess.run(args, capture_output=True, text=True)
    if proc.returncode != 0:
        raise SecretError(
            "icacls 无法收紧 %s 的权限（exit %d）：%s"
            % (target, proc.returncode, (proc.stderr or proc.stdout).strip()[:300])
        )

    if directory:
        return
    # Never hand back a key we cannot read ourselves.
    try:
        target.read_bytes()
    except OSError as exc:
        raise SecretError(
            "收紧权限后无法读取密钥文件 %s（%s）。删除该文件后重启即可重新生成，"
            "代价是已有 provider 的 key 需要重新录入。" % (target, exc)
        ) from exc


# --------------------------------------------------------------------------- #
# key loading
# --------------------------------------------------------------------------- #
def _validate(raw: bytes) -> bytes:
    key = raw.strip()
    try:
        Fernet(key)
    except Exception as exc:  # noqa: BLE001 - any parse failure means "not a key"
        raise SecretError(
            "密钥不是合法的 Fernet key（需要 32 字节 urlsafe base64）。生成一个："
            'python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"'
            "  <- %s" % exc
        ) from exc
    return key


def load_or_create_key() -> bytes:
    env = os.environ.get("APP_SECRET")
    if env:
        return _validate(env.encode())

    path = secret_path()
    if path.exists():
        try:
            data = path.read_bytes()
        except OSError as exc:
            raise SecretError(
                "无法读取密钥文件 %s（%s）。删除该文件后重启即可重新生成，"
                "代价是已有 provider 的 key 需要重新录入。" % (path, exc)
            ) from exc
        if not data.strip():
            raise SecretError("密钥文件为空：%s" % path)
        return _validate(data)

    path.parent.mkdir(parents=True, exist_ok=True)
    _lock(path.parent, directory=True)  # first: the file then inherits the locked-down parent

    key = Fernet.generate_key()
    try:
        # O_EXCL makes first-creation atomic: two processes starting together must
        # not overwrite each other's key (one would silently lose its data).
        fd = os.open(str(path), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        return _validate(path.read_bytes())

    with os.fdopen(fd, "wb") as handle:
        handle.write(key)
    _lock(path)
    return key


_fernet: Optional[Fernet] = None


def fernet() -> Fernet:
    global _fernet
    if _fernet is None:
        _fernet = Fernet(load_or_create_key())
    return _fernet


def reset_cache() -> None:
    """Tests swap APP_SECRET / APP_SECRET_FILE between cases."""
    global _fernet
    _fernet = None


def encrypt(plain: str) -> bytes:
    return fernet().encrypt(plain.encode("utf-8"))


def decrypt(blob: bytes) -> str:
    return fernet().decrypt(blob).decode("utf-8")


def describe_secret_location() -> str:
    """For logs: the path only, never the content."""
    if os.environ.get("APP_SECRET"):
        return "APP_SECRET (env)"
    try:
        return str(secret_path())
    except SecretError:
        return "<unavailable>"


# --------------------------------------------------------------------------- #
# startup canary
# --------------------------------------------------------------------------- #
async def verify_canary(conn) -> None:  # noqa: ANN001 - aiosqlite.Connection
    """Prove the key against a known ciphertext, or refuse to start."""
    cursor = await conn.execute("SELECT v FROM settings WHERE k = ?", (CANARY_SETTING,))
    row = await cursor.fetchone()
    await cursor.close()

    if row is not None:
        try:
            decrypt(str(row["v"]).encode())
        except (InvalidToken, ValueError) as exc:
            raise SecretError(await _mismatch_message(conn)) from exc
        return

    # No canary yet. If providers already exist, the key must decrypt one of them,
    # otherwise this is a swapped secret and we must not proceed.
    cursor = await conn.execute(
        "SELECT id, api_key_enc FROM providers WHERE api_key_enc IS NOT NULL LIMIT 1"
    )
    existing = await cursor.fetchone()
    await cursor.close()

    if existing is not None:
        try:
            decrypt(existing["api_key_enc"])
        except (InvalidToken, ValueError) as exc:
            raise SecretError(await _mismatch_message(conn)) from exc

    token = encrypt(CANARY_PLAINTEXT)
    await conn.execute(
        "INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
        (CANARY_SETTING, token.decode()),
    )
    await conn.commit()


async def _mismatch_message(conn) -> str:  # noqa: ANN001 - aiosqlite.Connection
    cursor = await conn.execute(
        "SELECT COUNT(*) AS n FROM providers WHERE api_key_enc IS NOT NULL"
    )
    row = await cursor.fetchone()
    await cursor.close()
    count = int(row["n"]) if row else 0
    return (
        "APP_SECRET 与数据库中已有的加密密钥不匹配。\n"
        "现有 %d 个 provider 的 api_key 无法解密。\n"
        "如果更换了 secret，需要重新录入这些 provider 的 key（PATCH /api/providers/{id}）。\n"
        "当前密钥来源：%s"
        % (count, describe_secret_location())
    )
