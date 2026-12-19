"""One UTF-8 JSONL document per conversation, in the same transaction as its index."""
from __future__ import annotations

import json
import time

import aiosqlite

from ..services.reply_normalization import apply_reply_compatibility


def line(message_id: str, role: str, content: str, reply_to: str | None) -> bytes:
    entry = {"id": message_id, "role": role, "content": content}
    if reply_to is not None:
        entry["reply_to"] = reply_to
    return (json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


async def enable(conn: aiosqlite.Connection, session_id: str) -> None:
    """Move old bodies once, preserving IDs, order, versions and selection metadata."""
    inserted = await conn.execute(
        "INSERT OR IGNORE INTO session_documents(session_id,jsonl) VALUES (?,X'')", (session_id,)
    )
    if not inserted.rowcount:
        return
    cursor = await conn.execute(
        "SELECT id,role,content,reply_to_id FROM messages WHERE session_id=? ORDER BY seq", (session_id,)
    )
    document = bytearray()
    offsets = []
    async for row in cursor:
        entry = line(row["id"], row["role"], row["content"], row["reply_to_id"])
        offsets.append((len(document), len(entry), row["id"]))
        document.extend(entry)
    if offsets:
        await conn.execute("UPDATE session_documents SET jsonl=? WHERE session_id=?", (document, session_id))
        await conn.executemany(
            "UPDATE messages SET document_offset=?,document_length=?,content='' WHERE id=?", offsets
        )


async def append_if_enabled(conn: aiosqlite.Connection, session_id: str, message_id: str,
                            role: str, content: str, reply_to: str | None) -> tuple[int | None, int | None]:
    cursor = await conn.execute("SELECT length(jsonl) FROM session_documents WHERE session_id=?", (session_id,))
    size = await cursor.fetchone()
    if size is None:
        return None, None
    entry = line(message_id, role, content, reply_to)
    await conn.execute(
        "UPDATE session_documents SET jsonl=CAST(jsonl || ? AS BLOB) WHERE session_id=?", (entry, session_id)
    )
    return size[0], len(entry)


async def hydrate(conn: aiosqlite.Connection, rows, *, document_content: bool = False) -> list[dict]:
    """Fetch the required byte range once, whether reading a reply by ID or a whole session."""
    messages = [dict(row) for row in rows]
    indexed = [m for m in messages if m["document_offset"] is not None]
    if indexed:
        start = min(m["document_offset"] for m in indexed)
        end = max(m["document_offset"] + m["document_length"] for m in indexed)
        cursor = await conn.execute("SELECT substr(jsonl,?,?) FROM session_documents WHERE session_id=?",
                                    (start + 1, end - start, indexed[0]["session_id"]))
        data, = await cursor.fetchone()
        for message in indexed:
            offset = message["document_offset"] - start
            message["content"] = json.loads(data[offset:offset + message["document_length"]])["content"]
    for message in messages:
        del message["document_offset"], message["document_length"]
    if document_content:
        await apply_revisions(conn, messages)
        apply_reply_compatibility(messages)
    return messages


async def apply_revisions(conn: aiosqlite.Connection, messages: list[dict], revisions: dict | None = None) -> None:
    """None selects the latest document; an explicit mapping replays a read snapshot."""
    by_id = {message["id"]: message for message in messages}
    for message in messages:
        message["document_revision"] = 0
    if not by_id:
        return
    if revisions is None:
        cursor = await conn.execute(
            "SELECT r.message_id,r.revision,r.content FROM document_message_revisions r "
            "WHERE r.message_id IN (SELECT value FROM json_each(?)) "
            "AND r.revision=(SELECT MAX(v.revision) FROM document_message_revisions v WHERE v.message_id=r.message_id)",
            (json.dumps(list(by_id)),),
        )
    else:
        requested = {mid: revision for mid, revision in revisions.items() if mid in by_id and revision > 0}
        if not requested:
            return
        cursor = await conn.execute(
            "SELECT r.message_id,r.revision,r.content FROM json_each(?) j JOIN document_message_revisions r "
            "ON r.message_id=j.key AND r.revision=j.value", (json.dumps(requested),),
        )
    rows = await cursor.fetchall()
    if revisions is not None and len(rows) != len(requested):
        raise LookupError("document revision not found")
    for row in rows:
        by_id[row["message_id"]].update(content=row["content"], document_revision=row["revision"])


async def revise(conn: aiosqlite.Connection, message_id: str, content: str) -> int:
    """Caller owns the write transaction and concurrency check; originals stay immutable."""
    cursor = await conn.execute("SELECT COALESCE(MAX(revision),0)+1 FROM document_message_revisions WHERE message_id=?", (message_id,))
    revision, = await cursor.fetchone()
    await conn.execute("INSERT INTO document_message_revisions(message_id,revision,content,created_at) VALUES (?,?,?,?)",
                       (message_id, revision, content, int(time.time())))
    return revision


async def export(conn: aiosqlite.Connection, session_id: str) -> bytes:
    cursor = await conn.execute("SELECT * FROM messages WHERE session_id=? ORDER BY seq", (session_id,))
    rows = await hydrate(conn, await cursor.fetchall(), document_content=True)
    return b"".join(line(row["id"], row["role"], row["content"], row["reply_to_id"]) for row in rows)
