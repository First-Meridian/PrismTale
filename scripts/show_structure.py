"""Print the message structure of a real turn: who speaks, how many chars, which preset block."""

from __future__ import annotations

import sys

import httpx

BASE = "http://127.0.0.1:5173"
HINT = sys.argv[1] if len(sys.argv) > 1 else ""

ROLE_CN = {"system": "幕后说明", "user": "用户说", "assistant": "助手说过"}

client = httpx.Client(base_url=BASE, timeout=httpx.Timeout(120.0), trust_env=False)
sessions = client.get("/api/sessions").json()["items"]
session = next((s for s in sessions if s["title"] == HINT), None) or next(
    (s for s in sessions if HINT in (s["title"] or "")), None
)
if session is None:
    raise SystemExit("没找到会话 %r" % HINT)

logs = client.get("/api/logs", params={"session_id": session["id"]}).json()["items"]
log = client.get("/api/logs/%s" % logs[-1]["id"]).json()
request = log["request"]
messages = request["messages"]

preview = client.post(
    "/api/presets/%s/preview" % session["preset_id"],
    json={"history": request["history"], "seed": request["seed"]},
).json()
sources = [", ".join(m.get("sources", [])) for m in preview.get("messages", [])]

total = sum(len(m["content"]) for m in messages)
print("会话: %s  |  模型: %s" % (session["title"], session["model"]))
print("预设: %s" % client.get("/api/presets/%s" % session["preset_id"]).json()["name"])
print("消息数: %d  |  总字数: %d" % (len(messages), total))
print()
print("%-3s %-10s %8s %8s  %s" % ("#", "谁在说", "字数", "累计%", "来自预设的哪一块"))
print("-" * 96)
running = 0
for index, message in enumerate(messages):
    running += len(message["content"])
    role = ROLE_CN.get(message["role"], message["role"])
    shape = "半句话" if message["content"] == "<content>" else role
    print(
        "%-3d %-10s %8d %7d%%  %s"
        % (index + 1, shape, len(message["content"]), round(100 * running / total), sources[index][:60])
    )
user_index = next(
    (i for i, m in enumerate(messages) if m["role"] == "user" and "<history>" in sources[i]), None
)
if user_index is not None:
    after_msgs = len(messages) - user_index - 1
    after_chars = sum(len(m["content"]) for m in messages[user_index + 1 :])
    print()
    print(
        "你的输入在第 %d 条：前面 %d 字，后面还有 %d 条 / %d 字"
        % (user_index + 1, sum(len(m["content"]) for m in messages[:user_index]), after_msgs, after_chars)
    )
client.close()
