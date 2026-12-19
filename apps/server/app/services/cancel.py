"""In-flight cancellation registry (single process, single event loop)."""

from __future__ import annotations

import asyncio
from typing import Dict, Optional

_events: Dict[str, asyncio.Event] = {}


def get(session_id: str) -> Optional[asyncio.Event]:
    return _events.get(session_id)


def register(session_id: str) -> asyncio.Event:
    event = asyncio.Event()
    _events[session_id] = event
    return event


def request_cancel(session_id: str) -> bool:
    event = _events.get(session_id)
    if event is None:
        return False
    event.set()
    return True


def release(session_id: str) -> None:
    _events.pop(session_id, None)


def is_running(session_id: str) -> bool:
    return session_id in _events


def active() -> Optional[str]:
    return next(iter(_events), None)
