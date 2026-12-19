#!/usr/bin/env python3
"""Export the FastAPI OpenAPI document for the shared TS contract.

    python scripts/export_openapi.py              # write packages/contract/openapi.json
    python scripts/export_openapi.py --check      # exit 1 if the file is stale
    python scripts/export_openapi.py --stdout     # print it (used by the drift check)

Keys are sorted and the file is LF-only so the artifact is diffable and stable
across platforms (same rule as the seed baselines, CALIBRATION D-6).
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONTRACT = ROOT / "packages" / "contract" / "openapi.json"


def build() -> str:
    sys.path.insert(0, str(ROOT / "apps" / "server"))
    from loom_server.main import create_app  # noqa: PLC0415 - path set above

    schema = create_app().openapi()
    return json.dumps(schema, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--stdout", action="store_true")
    args = parser.parse_args()

    text = build()

    if args.stdout:
        # bytes, not text: Windows text-mode stdout would turn LF into CRLF and
        # the drift check would compare two different byte streams
        sys.stdout.buffer.write(text.encode("utf-8"))
        sys.stdout.buffer.flush()
        return 0

    if args.check:
        if not CONTRACT.exists():
            print("missing %s -- run: python scripts/export_openapi.py" % CONTRACT)
            return 1
        current = CONTRACT.read_text(encoding="utf-8")
        if current != text:
            print("openapi.json 与代码不一致 —— 重新导出并提交：")
            print("  python scripts/export_openapi.py")
            return 1
        print("openapi.json 与代码一致")
        return 0

    CONTRACT.parent.mkdir(parents=True, exist_ok=True)
    CONTRACT.write_text(text, encoding="utf-8", newline="\n")
    print("wrote %s (%d bytes)" % (CONTRACT, len(text.encode("utf-8"))))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
