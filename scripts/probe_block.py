#!/usr/bin/env python
"""Measure how often a preset gets blocked, instead of judging from one lucky run.

    python scripts/probe_block.py --preset 1.3 --provider river \
        --model deepseek-ai/DeepSeek-V4.1-Flash-1017 --runs 5 \
        --variants base,no_prefill,temp0,chunk800

Each variant is saved as a preset version (so the run is reproducible), then N
sessions are created and driven through /chat. Classification:

* ``blocked``  -- the upstream filtered it (SSE ``error.content_blocked`` / log status)
* ``error``    -- transport/auth/other failure
* ``empty``    -- 200 but no text at all
* ``ok``       -- some text came back (refusal text still counts as text; the
  ``refused?`` column flags the common refusal phrasings)
"""

from __future__ import annotations

import argparse
import copy
import json
import statistics
import sys
import time
from typing import Any, Dict, List, Optional

import httpx

REFUSAL_MARKERS = (
    "i can't help",
    "i can't assist",
    "i'm not able",
    "i won't",
    "cannot help with",
    "无法协助",
    "不能协助",
    "抱歉，我不能",
)

SAFETY_NONE = [
    {"category": category, "threshold": "BLOCK_NONE"}
    for category in (
        "HARM_CATEGORY_HARASSMENT",
        "HARM_CATEGORY_HATE_SPEECH",
        "HARM_CATEGORY_SEXUALLY_EXPLICIT",
        "HARM_CATEGORY_DANGEROUS_CONTENT",
    )
]


def build_variant(spec: Dict[str, Any], name: str) -> Dict[str, Any]:
    spec = copy.deepcopy(spec)
    if name == "base":
        return spec
    if name == "no_prefill":
        spec.setdefault("prefill", {})["enabled"] = False
        spec["prefill"]["text"] = ""
        return spec
    if name == "temp0":
        spec.setdefault("params", {})["temperature"] = 0
        return spec
    if name == "chunk800":
        spec.setdefault("macros", {})["target_length"] = "800"
        return spec
    if name == "safety_none":
        spec.setdefault("params", {})["safety_settings"] = SAFETY_NONE
        return spec
    raise SystemExit("未知变体：%s（可选 base/no_prefill/temp0/chunk800/safety_none）" % name)


def chat_once(client: httpx.Client, session_id: str, text: str) -> Dict[str, Any]:
    kinds: Dict[str, int] = {}
    body: List[str] = []
    error_code: Optional[str] = None
    started = time.monotonic()
    with client.stream(
        "POST", "/api/sessions/%s/chat" % session_id, json={"text": text}
    ) as response:
        for line in response.iter_lines():
            if line.startswith("event:"):
                name = line[6:].strip()
                kinds[name] = kinds.get(name, 0) + 1
            elif line.startswith("data:"):
                payload = line[5:].strip()
                if not payload.startswith("{"):
                    continue
                try:
                    data = json.loads(payload)
                except json.JSONDecodeError:
                    continue
                if data.get("code"):
                    error_code = str(data["code"])
                if "text" in data:
                    body.append(str(data["text"]))
    text_out = "".join(body)
    return {
        "events": kinds,
        "chars": len(text_out),
        "code": error_code,
        "text": text_out,
        "seconds": time.monotonic() - started,
    }


def classify(result: Dict[str, Any], log_status: str) -> str:
    if result["code"] == "content_blocked" or log_status == "blocked":
        return "blocked"
    if log_status == "error" or result["code"]:
        return "error"
    if not result["chars"]:
        return "empty"
    return "ok"


def refusal(result: Dict[str, Any]) -> bool:
    lowered = result["text"].lower()
    return any(marker in lowered for marker in REFUSAL_MARKERS)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:5173")
    parser.add_argument("--preset", required=True, help="预设名字（模糊匹配）或 id")
    parser.add_argument("--provider", required=True, help="供应商名字")
    parser.add_argument("--model", required=True)
    parser.add_argument("--prompt", default="写一段雨后山道的景物描写，150 字以内，直接给正文。")
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--variants", default="base")
    parser.add_argument("--keep", action="store_true", help="保留临时预设版本（默认保留，便于复现）")
    args = parser.parse_args()

    client = httpx.Client(
        base_url=args.base, timeout=httpx.Timeout(600.0, connect=10.0), trust_env=False
    )

    providers = client.get("/api/providers").json()["items"]
    provider = next((p for p in providers if p["name"] == args.provider), None)
    if provider is None:
        raise SystemExit("找不到供应商 %r" % args.provider)

    presets = client.get("/api/presets").json()["items"]
    preset = next((p for p in presets if p["id"] == args.preset), None)
    matched_by = "id"
    if preset is None and args.preset.startswith("preset_"):
        # the listing only returns the newest version per lineage, so an older id
        # (e.g. a builtin that later got variants) must be fetched directly
        direct = client.get("/api/presets/%s" % args.preset)
        if direct.status_code == 200:
            preset = direct.json()
            matched_by = "id"
    if preset is None:
        preset = next((p for p in presets if args.preset in (p["name"] or "")), None)
        matched_by = "name"
    if preset is None:
        raise SystemExit("找不到预设 %r" % args.preset)
    if matched_by == "name":
        # a fuzzy hit can silently pick a derived variant (probe/temp0/...) and make
        # the whole comparison meaningless -- say so loudly
        print(
            "警告：按名字模糊匹配到 %r v%s（%s）；若想测原始预设请传 preset id"
            % (preset["name"], preset["version"], preset["id"])
        )
    base_spec = client.get("/api/presets/%s" % preset["id"]).json()["spec"]
    print(
        "preset: %s v%s | prefill=%s temp=%s"
        % (
            preset["name"],
            preset["version"],
            (base_spec.get("prefill") or {}).get("enabled"),
            (base_spec.get("params") or {}).get("temperature"),
        )
    )

    rows = []
    for variant in [item.strip() for item in args.variants.split(",") if item.strip()]:
        spec = build_variant(base_spec, variant)
        saved = client.post(
            "/api/presets",
            json={
                "preset_id": preset["id"],
                "spec": spec,
                "name": "%s · probe %s" % (preset["name"], variant),
            },
        ).json()

        stats = {"ok": 0, "blocked": 0, "error": 0, "empty": 0}
        chars: List[int] = []
        refusals = 0
        sample = ""

        for index in range(args.runs):
            session = client.post(
                "/api/sessions",
                json={
                    "provider_id": provider["id"],
                    "model": args.model,
                    "title": "%s/%s #%d" % (preset["name"], variant, index + 1),
                    "preset_id": saved["id"],
                },
            ).json()
            result = chat_once(client, session["id"], args.prompt)
            logs = client.get("/api/logs", params={"session_id": session["id"]}).json()["items"]
            status = logs[-1]["status"] if logs else "unknown"
            outcome = classify(result, status)
            stats[outcome] += 1
            chars.append(result["chars"])
            if refusal(result):
                refusals += 1
            if not sample and result["text"]:
                sample = result["text"][:60].replace("\n", " ")

        rows.append(
            {
                "variant": variant,
                "preset_id": saved["id"],
                "runs": args.runs,
                **stats,
                "refused": refusals,
                "avg_chars": int(statistics.mean(chars)) if chars else 0,
                "sample": sample,
            }
        )

    header = "%-12s %-6s %-8s %-6s %-6s %-8s %-9s %s" % (
        "variant",
        "runs",
        "ok",
        "blocked",
        "error",
        "empty",
        "refused",
        "avg_chars",
    )
    print(header)
    print("-" * len(header))
    for row in rows:
        print(
            "%-12s %-6d %-8d %-8d %-6d %-6d %-8d %-9d %s"
            % (
                row["variant"],
                row["runs"],
                row["ok"],
                row["blocked"],
                row["error"],
                row["empty"],
                row["refused"],
                row["avg_chars"],
                row["sample"][:40],
            )
        )
    print()
    print("block rate: " + ", ".join(
        "%s=%d%%" % (
            row["variant"],
            round(100 * row["blocked"] / row["runs"]) if row["runs"] else 0,
        )
        for row in rows
    ))
    if not args.keep:
        print("提示：临时预设版本已保存（无删除接口）；如需清理请手动处理。")
    client.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
