"""Dump the exact prompt the model receives, with the preset block that produced each message."""

from __future__ import annotations

import json
import pathlib
import sys

import httpx

BASE = "http://127.0.0.1:5173"
OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "artifacts/prompt-dump.md")
SESSION_HINT = sys.argv[2] if len(sys.argv) > 2 else "probe temp0/base"

client = httpx.Client(base_url=BASE, timeout=httpx.Timeout(120.0), trust_env=False)

sessions = client.get("/api/sessions").json()["items"]
session = next((s for s in sessions if SESSION_HINT in (s["title"] or "")), None)
if session is None:
    raise SystemExit("没找到会话，含 %r" % SESSION_HINT)

logs = client.get("/api/logs", params={"session_id": session["id"]}).json()["items"]
log = client.get("/api/logs/%s" % logs[-1]["id"]).json()
request = log["request"]
messages = request["messages"]

preview = client.post(
    "/api/presets/%s/preview" % session["preset_id"],
    json={"history": request["history"], "seed": request["seed"]},
).json()
sources = [m.get("sources", []) for m in preview.get("messages", [])]

OUT.parent.mkdir(parents=True, exist_ok=True)
lines = [
    "# 实际发送给模型的 payload",
    "",
    "- session: `%s` (%s)" % (session["id"], session["title"]),
    "- model: `%s`" % session["model"],
    "- messages: %d，合计 %d 字符" % (len(messages), sum(len(m["content"]) for m in messages)),
    "- seed: %s / prefill 尾条: %s" % (
        request.get("seed"),
        "是" if messages[-1]["content"] == "<content>" else "否",
    ),
    "- 采样参数: `%s`" % json.dumps(request.get("params") or {}, ensure_ascii=False),
    "",
    "## 结构总览",
    "",
    "| # | role | 字符 | 来源 | 开头 |",
    "|---|------|------|------|------|",
]
for index, message in enumerate(messages):
    source = ", ".join(sources[index]) if index < len(sources) else ""
    head = message["content"][:40].replace("\n", " ").replace("|", "\\|")
    lines.append(
        "| %d | %s | %d | %s | %s |" % (index, message["role"], len(message["content"]), source, head)
    )

lines += ["", "## 逐条全文", ""]
for index, message in enumerate(messages):
    source = ", ".join(sources[index]) if index < len(sources) else ""
    lines.append("### [%d] %s — %d 字符%s" % (index, message["role"], len(message["content"]), (" — " + source) if source else ""))
    lines.append("")
    lines.append("```text")
    lines.append(message["content"])
    lines.append("```")
    lines.append("")

# where do the driving instructions live?
all_text = "\n".join(m["content"] for m in messages)
probes = ["<choices>", "choices", "150 字", "target_length", "字数", "分级评定", "NSFW", "FastIO"]
lines += ["## 关键指令出现位置", "", "| 关键词 | 次数 | 出现在第几条 |", "|---|---|---|"]
for keyword in probes:
    positions = [str(i) for i, m in enumerate(messages) if keyword in m["content"]]
    lines.append("| `%s` | %d | %s |" % (keyword, all_text.count(keyword), ", ".join(positions) or "—"))

OUT.write_text("\n".join(lines), encoding="utf-8")
print("wrote %s (%d bytes)" % (OUT, OUT.stat().st_size))
print("messages=%d chars=%d" % (len(messages), sum(len(m["content"]) for m in messages)))
for keyword in probes:
    positions = [i for i, m in enumerate(messages) if keyword in m["content"]]
    print("  %-14s x%-4d in %s" % (keyword, all_text.count(keyword), positions or "—"))
client.close()
