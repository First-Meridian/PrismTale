"""Deprecated alias for ``python -m prompt_engine.calibrate``.

Kept one release so an older command line keeps working; no logic lives here.
"""

from __future__ import annotations

from .calibrate import main, payload_bytes, payload_text

__all__ = ["main", "payload_bytes", "payload_text"]

if __name__ == "__main__":
    raise SystemExit(main())
