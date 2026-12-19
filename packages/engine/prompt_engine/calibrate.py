"""Calibration harness: prove the engine reproduces a pinned baseline *on its own*.

    python -m prompt_engine.calibrate presets/example.json --seed 42 \
        --baseline baseline.messages.seed42.json

Prints the four summary numbers, then the payload sha256 and
an optional byte-for-byte comparison against a baseline file.

This module deliberately knows *no* golden values: expected numbers live in
tests, never in the engine.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from typing import List, Optional

from .assembly import assemble_from_st
from .constants import DEFAULT_CHAR_NAME, DEFAULT_SEED_VARS, DEFAULT_USER_NAME


def payload_text(result, preset_name: str) -> str:
    """The exact JSON text the seed=42 baselines were hashed from."""
    return json.dumps(result.payload(preset_name), ensure_ascii=False, indent=2)


def payload_bytes(result, preset_name: str) -> bytes:
    """UTF-8 with LF on every platform.

    The first baseline generation ran in text mode, so on Windows the files came
    out CRLF and the pinned hash was platform-bound. Forcing LF in code (not via
    .gitattributes) is the fix: the artifact is now identical on every machine.
    """
    return payload_text(result, preset_name).encode("utf-8")


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(
        prog="prompt_engine.calibrate", description="Assemble an ST preset and report the numbers"
    )
    ap.add_argument("preset")
    ap.add_argument("--seed", type=int, default=None)
    ap.add_argument("--char-name", default=DEFAULT_CHAR_NAME)
    ap.add_argument("--user-name", default=DEFAULT_USER_NAME)
    ap.add_argument("--model", default="")
    ap.add_argument("--character-id", type=int, default=100000)
    ap.add_argument("--var", action="append", default=[], metavar="KEY=VALUE")
    ap.add_argument("--out", default=None, help="write the payload bytes here")
    ap.add_argument("--baseline", default=None, help="compare byte-for-byte with this file")
    ap.add_argument("--messages", action="store_true", help="dump every assembled message")
    args = ap.parse_args(argv)

    with open(args.preset, "r", encoding="utf-8-sig") as f:
        preset = json.load(f)

    extra = dict(DEFAULT_SEED_VARS)
    for pair in args.var:
        key, _, value = pair.partition("=")
        if key:
            extra[key.strip()] = value

    result = assemble_from_st(
        preset,
        [],
        args.seed,
        character_id=args.character_id,
        user_name=args.user_name,
        char_name=args.char_name,
        model=args.model,
        extra_vars=extra,
    )

    preset_name = os.path.basename(args.preset)
    blob = payload_bytes(result, preset_name)
    counts = result.counts()

    print("blocks emitted : %d" % counts["emitted"])
    print("system chars   : %d" % len(result.flat_text()))
    print("macro stats    : %s" % json.dumps(result.stats, ensure_ascii=False))
    print("unknown macros : %d kinds" % len(result.unknown))
    for raw, n in result.unknown.items():
        print("                 %s x%d" % (raw, n))
    print("payload sha256 : %s" % hashlib.sha256(blob).hexdigest().upper())

    status = 0
    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "wb") as f:
            f.write(blob)
        print("written        : %s" % args.out)

    if args.baseline:
        with open(args.baseline, "rb") as f:
            disk = f.read()
        if disk == blob:
            print("baseline match : YES (%s)" % args.baseline)
        else:
            status = 1
            where = next((i for i, (a, b) in enumerate(zip(disk, blob)) if a != b), min(len(disk), len(blob)))
            print("baseline match : NO  (%s)" % args.baseline)
            print("  first diff at byte %d: disk=%r engine=%r"
                  % (where, disk[max(0, where - 40):where + 40], blob[max(0, where - 40):where + 40]))

    if args.messages:
        print("messages (%d):" % len(result.messages))
        for i, msg in enumerate(result.messages):
            print("[%d] %s (%d chars, sources=%s)" % (i, msg.role, len(msg.content), ",".join(msg.sources)))
            print(msg.content)

    return status


if __name__ == "__main__":
    raise SystemExit(main())
