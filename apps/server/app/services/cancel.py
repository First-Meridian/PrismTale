"""In-flight cancellation registry (single process, single event loop)."""

from __future__ import annotations

import asyncio
from typing import Dict, Optional

_events: Dict[str, asyncio.Event] = {}


def _key(session_id: str, scope: str = "chat") -> str:
    return session_id if scope == "chat" else f"{scope}:{session_id}"


def get(session_id: str, *, scope: str = "chat") -> Optional[asyncio.Event]:
    return _events.get(_key(session_id, scope))


def register(session_id: str, *, scope: str = "chat") -> asyncio.Event:
    event = asyncio.Event()
    _events[_key(session_id, scope)] = event
    return event


def request_cancel(session_id: str, *, scope: str = "chat") -> bool:
    event = _events.get(_key(session_id, scope))
    if event is None:
        return False
    event.set()
    return True


def release(session_id: str, *, scope: str = "chat") -> None:
    _events.pop(_key(session_id, scope), None)


def is_running(session_id: str, *, scope: str = "chat") -> bool:
    return _key(session_id, scope) in _events


def active() -> Optional[str]:
    return next(iter(_events), None)
