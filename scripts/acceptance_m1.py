#!/usr/bin/env python3
"""M1 acceptance harness -- seven checks against a live myChat server.

    $env:LOOM_PROVIDER_KEY = "..."      # the only way in; no CLI argument, no file
    $env:LOOM_MODEL = "gpt-4o-mini"
    python scripts/acceptance_m1.py

    # offline run against scripts/mock_openai.py (no spend, no real key)
    python scripts/acceptance_m1.py --provider-base-url http://127.0.0.1:8100/v1

Exit codes: 0 all passed | 1 at least one failed | 2 preflight/usage | 3 nothing
failed but something was skipped (incomplete run).

Safety: the key never leaves this process except as ``sk-***``. Every printed line
goes through :func:`redact` (idempotent by contract -- ARCHITECTURE §11), including
tracebacks via a custom ``sys.excepthook``. ``--selftest`` proves it without a key.

API contract:
  POST /api/providers                 201 {id, name, kind, base_url, api_key_set, created_at}
  GET  /api/providers                 200 {"items": [...]}
  POST /api/sessions                  201 {id, title, provider_id, model, created_at}
  GET  /api/sessions/{id}/messages    200 {"items": [{id, seq, role, content, meta, created_at}]}
  POST /api/sessions/{id}/chat        SSE: meta / delta / usage / done{cancelled} / error
  POST /api/sessions/{id}/stop        202 {"cancelling": true}
  POST /api/sessions/{id}/regenerate  SSE (same as chat), marks the old message superseded
  GET  /api/logs?session_id=          200 {"items": [{status, completion_tokens, ...}]}
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import threading
import time
import traceback
from typing import Any, Callable, Iterable, Iterator, List, Optional, Tuple

import httpx

SECRET_ENV = "LOOM_PROVIDER_KEY"
BASE_ENV = "LOOM_BASE_URL"
MODEL_ENV = "LOOM_MODEL"
DEFAULT_BASE = "http://127.0.0.1:8000"
DEFAULT_MODEL = "gpt-4o-mini"

# --------------------------------------------------------------------------- #
# redaction -- must be idempotent: redact(redact(x)) == redact(x)
# --------------------------------------------------------------------------- #
_known_secrets: List[str] = []

_PATTERNS: Tuple[Tuple[re.Pattern, Any], ...] = (
    (re.compile(r"sk-[A-Za-z0-9_\-]{16,}"), "sk-***"),
    # Require a token shape (>=20 chars, or >=8 with a digit) so prose like
    # "bearer  Authorization" is not eaten when a line is redacted twice.
    (
        re.compile(r"(?i)(\bbearer[ \t]+)([A-Za-z0-9._\-]{20,}|[A-Za-z0-9._\-]*\d[A-Za-z0-9._\-]{7,})"),
        r"\1***",
    ),
    (re.compile(r'(?i)("?(?:api[_-]?key|x-api-key)"?\s*[:=]\s*"?)[^"\',}\s]{8,}'), r"\1***"),
)


def redact(value: object) -> str:
    """Mask anything that could be a credential. Idempotent, never raises."""
    text = value if isinstance(value, str) else str(value)
    for secret in _known_secrets:
        if secret:
            text = text.replace(secret, "<redacted:key>")
    for pattern, repl in _PATTERNS:
        text = pattern.sub(repl, text)
    return text


def emit(line: object = "") -> None:
    print(redact(line), flush=True)


def _install_redacting_excepthook() -> None:
    def hook(exc_type, exc, tb) -> None:  # noqa: ANN001 - stdlib signature
        emit("".join(traceback.format_exception(exc_type, exc, tb)))

    sys.excepthook = hook


# --------------------------------------------------------------------------- #
# SSE parsing
# --------------------------------------------------------------------------- #
def iter_sse(lines: Iterable[Any]) -> Iterator[Tuple[str, str]]:
    """Parse ``event:``/``data:`` frames. Multi-line data is joined with newlines."""
    event: Optional[str] = None
    data: List[str] = []

    for raw in lines:
        line = raw.decode("utf-8", "replace") if isinstance(raw, (bytes, bytearray)) else raw
        if not line.strip():
            if data:
                yield (event or "message", "\n".join(data))
            event, data = None, []
            continue
        if line.startswith(":"):
            continue
        field, _, value = line.partition(":")
        if value.startswith(" "):
            value = value[1:]
        if field == "event":
            event = value
        elif field == "data":
            data.append(value)

    if data:
        yield (event or "message", "\n".join(data))


def _loads(data: str) -> dict:
    try:
        parsed = json.loads(data)
    except json.JSONDecodeError:
        return {"raw": data}
    return parsed if isinstance(parsed, dict) else {"raw": parsed}


# --------------------------------------------------------------------------- #
# context + registry
# --------------------------------------------------------------------------- #
class AcceptanceError(RuntimeError):
    """A check could not run to a verdict (transport/contract problem)."""


class Ctx:
    def __init__(
        self, base_url: str, key: str, model: str, provider_base_url: Optional[str], trust_env: bool
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.key = key
        self.model = model
        self.provider_base_url = provider_base_url
        # trust_env=False: a dev/corporate proxy otherwise reports "server down"
        # as an opaque 502 (ARCHITECTURE §9 #13).
        self.client = httpx.Client(
            base_url=self.base_url,
            timeout=httpx.Timeout(30.0, read=120.0),
            headers={"accept": "application/json"},
            trust_env=trust_env,
        )
        self._provider_id: Optional[str] = None

    # -- plumbing ---------------------------------------------------------- #
    def json(self, method: str, path: str, **kw: Any) -> Any:
        resp = self.client.request(method, path, **kw)
        if resp.status_code >= 400:
            raise AcceptanceError("%s %s -> %d %s" % (method, path, resp.status_code, resp.text[:300]))
        if not resp.content:
            return {}
        return resp.json()

    def items(self, path: str, **kw: Any) -> List[dict]:
        data = self.json("GET", path, **kw)
        if isinstance(data, dict) and isinstance(data.get("items"), list):
            return data["items"]
        raise AcceptanceError("GET %s 没有返回 {\"items\": [...]}：%r" % (path, str(data)[:200]))

    def messages(self, session_id: str) -> List[dict]:
        return self.items("/api/sessions/%s/messages" % session_id)

    def logs(self, session_id: str) -> List[dict]:
        return self.items("/api/logs", params={"session_id": session_id})

    # -- fixtures ---------------------------------------------------------- #
    def provider(self) -> str:
        if self._provider_id:
            return self._provider_id
        body = self.json(
            "POST",
            "/api/providers",
            json={
                "name": "acceptance",
                "kind": "openai",
                "api_key": self.key,
                "base_url": self.provider_base_url,
            },
        )
        if body.get("api_key") or body.get("api_key_enc"):
            raise AcceptanceError("POST /api/providers 回传了密钥材料")
        if body.get("api_key_set") is not True:
            raise AcceptanceError("POST /api/providers 没有 api_key_set: true")
        self._provider_id = body["id"]
        return self._provider_id

    def session(self, title: str) -> str:
        body = self.json(
            "POST",
            "/api/sessions",
            json={"provider_id": self.provider(), "model": self.model, "title": title},
        )
        return body["id"]

    # -- chat -------------------------------------------------------------- #
    def chat(self, session_id: str, text: str, max_seconds: float = 120.0) -> dict:
        """Consume the whole SSE stream and bucket the events."""
        got = {"text": "", "events": [], "error": None, "done": None, "usage": None, "deltas": 0}
        chunks: List[str] = []
        deadline = time.monotonic() + max_seconds

        with self.client.stream("POST", "/api/sessions/%s/chat" % session_id, json={"text": text}) as resp:
            if resp.status_code >= 400:
                raise AcceptanceError("chat -> %d %s" % (resp.status_code, resp.read()[:300]))
            for event, data in iter_sse(resp.iter_lines()):
                got["events"].append(event)
                payload = _loads(data)
                if event == "delta":
                    got["deltas"] += 1
                    chunks.append(str(payload.get("text", "")))
                elif event == "error":
                    got["error"] = payload
                elif event == "usage":
                    got["usage"] = payload
                elif event == "done":
                    got["done"] = payload
                if time.monotonic() > deadline:
                    raise AcceptanceError("chat stream exceeded %.0fs" % max_seconds)

        got["text"] = "".join(chunks)
        return got


CHECKS: List[Tuple[str, Callable[[Ctx], Tuple[Optional[bool], str]]]] = []


def check(title: str) -> Callable[[Callable], Callable]:
    def register(fn: Callable[[Ctx], Tuple[Optional[bool], str]]) -> Callable:
        CHECKS.append((title, fn))
        return fn

    return register


# --------------------------------------------------------------------------- #
# the seven checks
# --------------------------------------------------------------------------- #
@check("1. 连续 20 轮不崩")
def check_twenty_rounds(ctx: Ctx) -> Tuple[Optional[bool], str]:
    sid = ctx.session("m1-20rounds")
    for turn in range(1, 21):
        got = ctx.chat(sid, "第%d轮：只回复 ok。" % turn)
        if got["error"]:
            return False, "第%d轮 error 事件: %s" % (turn, got["error"])
        if got["done"] is None:
            return False, "第%d轮没有 done 事件（事件序列 %s）" % (turn, got["events"][:8])
        if not got["text"].strip():
            return False, "第%d轮正文为空" % turn
    rows = ctx.messages(sid)
    if len(rows) < 40:  # 20 turns = 20 user + 20 assistant
        return False, "20 轮后只有 %d 条消息（应有 40 条问答）" % len(rows)
    return True, "20 轮均有 done 与非空正文；DB 记下 %d 条消息" % len(rows)


@check("2. 流式中途 stop 真断上游")
def check_stop(ctx: Ctx) -> Tuple[Optional[bool], str]:
    sid = ctx.session("m1-stop")
    stopped_at: Optional[float] = None
    last_delta_at: Optional[float] = None
    deltas = 0
    done_payload: Optional[dict] = None

    request = {"text": "逐行输出 1 到 200 的整数，每行一个，不要省略。"}
    with ctx.client.stream("POST", "/api/sessions/%s/chat" % sid, json=request) as resp:
        if resp.status_code >= 400:
            return False, "chat -> %d %s" % (resp.status_code, resp.read()[:200])
        for event, data in iter_sse(resp.iter_lines()):
            now = time.monotonic()
            if event == "delta":
                deltas += 1
                last_delta_at = now
                if stopped_at is None and deltas >= 3:
                    stop = ctx.client.post("/api/sessions/%s/stop" % sid)
                    if stop.status_code != 202:
                        return False, "POST /stop -> %d（应 202）" % stop.status_code
                    if stop.json().get("cancelling") is not True:
                        return False, "POST /stop 没有返回 cancelling: true"
                    stopped_at = now
            elif event == "done":
                done_payload = _loads(data)
                break
            if stopped_at is not None and now - stopped_at > 6.0:
                break

    if stopped_at is None:
        return False, "流在第 3 个 delta 之前就结束，无法验证中断"
    silence = max((last_delta_at or stopped_at) - stopped_at, 0.0)
    if silence > 5.0:
        return False, "stop 后仍有 token 到达，最后一个 delta 晚 %.2fs" % silence
    if done_payload is not None and done_payload.get("cancelled") is not True:
        return False, "done 事件没有 cancelled: true"

    time.sleep(0.5)
    logs = ctx.logs(sid)
    if not logs:
        return False, "没有 request_logs 记录"
    status = logs[-1].get("status")
    if status != "cancelled":
        return False, "request_logs.status=%r（应为 cancelled）" % status
    return True, "stop 于第 %d 个 delta；%.2fs 内无新 token；log=cancelled" % (deltas, silence)


@check("3. regenerate 标记 superseded 而非追加/删除")
def check_regenerate(ctx: Ctx) -> Tuple[Optional[bool], str]:
    sid = ctx.session("m1-regenerate")
    ctx.chat(sid, "记住：蓝色。只回复 ok。")
    ctx.chat(sid, "我刚才让你记住什么颜色？一句话回答。")

    before = ctx.messages(sid)
    if not before:
        return False, "会话里没有消息，无法 regenerate"
    target = before[-1].get("id")
    if not target:
        return False, "消息没有 id 字段"
    if before[-1].get("role") != "assistant":
        return False, "最后一条不是 assistant"

    got = ctx.chat
    # regenerate 也是 SSE，按同样方式消费
    regen = {"events": [], "error": None, "done": None, "text": ""}
    chunks: List[str] = []
    with ctx.client.stream(
        "POST", "/api/sessions/%s/regenerate" % sid, json={"message_id": target}
    ) as resp:
        if resp.status_code >= 400:
            return False, "regenerate -> %d %s" % (resp.status_code, resp.read()[:200])
        for event, data in iter_sse(resp.iter_lines()):
            regen["events"].append(event)
            payload = _loads(data)
            if event == "delta":
                chunks.append(str(payload.get("text", "")))
            elif event == "error":
                regen["error"] = payload
            elif event == "done":
                regen["done"] = payload
    _ = got

    if regen["error"]:
        return False, "regenerate error: %s" % regen["error"]
    if regen["done"] is None:
        return False, "regenerate 没有 done 事件"

    after = ctx.messages(sid)
    if any(row.get("id") == target for row in after):
        return False, "旧消息仍出现在 messages 列表里（应被 superseded 过滤）"
    if len(after) != len(before):
        return False, "消息数 %d -> %d（应为不变：旧的过滤、新的追加）" % (len(before), len(after))
    if after[-1].get("id") == target:
        return False, "末条仍是旧消息"
    if after[-1].get("role") != "assistant":
        return False, "regenerate 后末条不是 assistant"
    return True, "旧消息被 superseded（列表不可见），新 assistant 追加；%d -> %d 条" % (
        len(before),
        len(after),
    )


@check("4. 错误 key 给出明确错误而非堆栈")
def check_bad_key(ctx: Ctx) -> Tuple[Optional[bool], str]:
    bogus = "sk-" + "invalid" * 6
    provider = ctx.json(
        "POST",
        "/api/providers",
        json={
            "name": "bad-key",
            "kind": "openai",
            "api_key": bogus,
            "base_url": ctx.provider_base_url,
        },
    )
    sid = ctx.json(
        "POST",
        "/api/sessions",
        json={"provider_id": provider["id"], "model": ctx.model, "title": "m1-badkey"},
    )["id"]

    got = ctx.chat(sid, "hello")
    raw = json.dumps(got, ensure_ascii=False)
    if "Traceback" in raw or 'File "' in raw:
        return False, "错误内容里带堆栈"
    if not got["error"]:
        return False, "没有 error 事件（事件序列 %s）" % got["events"][:8]
    code = got["error"].get("code")
    if code not in {"provider_error", "auth_error", "rate_limit", "cancelled", "internal"}:
        return False, "error.code=%r 不在枚举内" % code
    if not str(got["error"].get("message") or "").strip():
        return False, "error 事件没有可读信息"
    return True, "error.code=%s，有 message，无堆栈" % code


@check("5. 2000 字符长输入不截断")
def check_long_input(ctx: Ctx) -> Tuple[Optional[bool], str]:
    sid = ctx.session("m1-long")
    text = "长" * 1990 + "ENDOFINPUT"          # exactly 2000 chars, marker at the tail
    assert len(text) == 2000

    ctx.chat(sid, text)
    users = [row for row in ctx.messages(sid) if row.get("role") == "user"]
    if not users:
        return False, "DB 里找不到 user 消息"
    stored = users[-1].get("content") or ""
    if stored != text:
        return False, "存下来的长度 %d，尾部标记保留: %s" % (len(stored), stored.endswith("ENDOFINPUT"))
    return True, "2000 字符原样入库，尾部标记完整"


@check("6. 两个 session 并发不串")
def check_concurrent(ctx: Ctx) -> Tuple[Optional[bool], str]:
    sessions = {"S1": ctx.session("m1-conc-1"), "S2": ctx.session("m1-conc-2")}
    errors: List[str] = []

    def worker(tag: str, sid: str) -> None:
        try:
            for turn in range(1, 4):
                ctx.chat(sid, "标记 %s-T%d，只回复 ok。" % (tag, turn))
        except Exception as exc:  # noqa: BLE001 - collected and reported
            errors.append("%s: %s" % (tag, exc))

    threads = [threading.Thread(target=worker, args=(tag, sid)) for tag, sid in sessions.items()]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    if errors:
        return False, "并发请求失败: %s" % "; ".join(errors)

    for tag, sid in sessions.items():
        other = "S2" if tag == "S1" else "S1"
        blob = "\n".join((row.get("content") or "") for row in ctx.messages(sid))
        if "标记 %s-" % other in blob:
            return False, "%s 的会话里出现了 %s 的标记，串了" % (tag, other)
        for turn in range(1, 4):
            if "标记 %s-T%d" % (tag, turn) not in blob:
                return False, "%s 缺少自己的第 %d 轮" % (tag, turn)
    return True, "两个会话各 3 轮，各自消息只含自己的标记"


@check("7. 客户端断开后服务端不留孤儿任务")
def check_disconnect(ctx: Ctx) -> Tuple[Optional[bool], str]:
    sid = ctx.session("m1-disconnect")
    before = {row.get("id") for row in ctx.logs(sid)}

    request = {"text": "逐行输出 1 到 300 的整数，每行一个。"}
    seen = 0
    with ctx.client.stream("POST", "/api/sessions/%s/chat" % sid, json=request) as resp:
        if resp.status_code >= 400:
            return False, "chat -> %d" % resp.status_code
        for event, _data in iter_sse(resp.iter_lines()):
            if event == "delta":
                seen += 1
                if seen >= 2:
                    break  # leaving the `with` closes the connection mid-stream

    if seen < 2:
        return False, "流在 2 个 delta 之前结束，断开场景没构造出来"

    deadline = time.monotonic() + 10.0
    row: Optional[dict] = None
    while time.monotonic() < deadline:
        fresh = [item for item in ctx.logs(sid) if item.get("id") not in before]
        if fresh:
            row = fresh[-1]
            if row.get("status") in {"cancelled", "error", "done"}:
                break
        time.sleep(0.5)

    if row is None:
        return False, "断开后没有新增 request_logs 记录"
    if row.get("status") != "cancelled":
        return False, "10s 内 status=%r（应为 cancelled，说明服务端还在写）" % row.get("status")

    tokens = row.get("completion_tokens")
    time.sleep(3.0)
    again = [item for item in ctx.logs(sid) if item.get("id") == row.get("id")]
    if again and again[-1].get("completion_tokens") != tokens:
        return False, "cancelled 后 completion_tokens 仍在增长：%r -> %r" % (
            tokens,
            again[-1].get("completion_tokens"),
        )
    return True, "断开后 10s 内 log=cancelled，completion_tokens 冻结在 %r" % (tokens,)


# --------------------------------------------------------------------------- #
# preflight / runner
# --------------------------------------------------------------------------- #
def preflight() -> Optional[str]:
    key = os.environ.get(SECRET_ENV, "").strip()
    if not key:
        emit("[preflight] 缺少环境变量 %s，无法开始。" % SECRET_ENV)
        emit("")
        emit("  PowerShell:  $env:%s = \"<你的key>\"" % SECRET_ENV)
        emit("  bash:        export %s='<你的key>'" % SECRET_ENV)
        emit("")
        emit("  key 只从环境变量读取：不接受命令行参数、不读文件、不落盘。")
        emit("  输出（含报错与 traceback）统一过 redact()，形如 sk-*** 。")
        return None

    _known_secrets.append(key)
    emit("[preflight] key 已读入（%d 字符，内容不回显）" % len(key))
    return key


def run(ctx: Ctx, only: Optional[str]) -> int:
    failed = skipped = passed = 0
    emit("")
    for title, fn in CHECKS:
        if only and only not in title:
            continue
        started = time.monotonic()
        try:
            ok, detail = fn(ctx)
        except AcceptanceError as exc:
            ok, detail = False, "HTTP/契约问题: %s" % exc
        except httpx.HTTPError as exc:
            ok, detail = False, "连接失败: %s（服务端起了吗？%s；若确实走代理请加 --trust-env）" % (
                exc,
                ctx.base_url,
            )
        except Exception as exc:  # noqa: BLE001 - a check must never kill the run
            ok, detail = False, "异常: %s: %s" % (type(exc).__name__, exc)

        elapsed = time.monotonic() - started
        if ok is True:
            passed += 1
            emit("[PASS] %s  (%.1fs)  %s" % (title, elapsed, detail))
        elif ok is False:
            failed += 1
            emit("[FAIL] %s  (%.1fs)  %s" % (title, elapsed, detail))
        else:
            skipped += 1
            emit("[SKIP] %s  (%.1fs)  %s" % (title, elapsed, detail))

    emit("")
    emit("===== 汇总：pass=%d fail=%d skip=%d =====" % (passed, failed, skipped))
    if failed:
        emit("退出码 1（有失败项）")
        return 1
    if skipped:
        emit("退出码 3（无失败，但不完整）")
        return 3
    emit("退出码 0（全过）")
    return 0


def selftest() -> int:
    fake = "sk-" + "Zx9" * 12
    _known_secrets.append(fake)
    samples = [
        ("裸 key", "key=%s" % fake, fake),
        ("bearer", "Authorization: Bearer abcdefghijklmnop12345", "abcdefghijklmnop12345"),
        ("请求头", 'headers={"X-Api-Key": "abcdefgh12345678"}', "abcdefgh12345678"),
        ("JSON 体", '{"api_key": "abcdefgh12345678"}', "abcdefgh12345678"),
        (
            "traceback",
            'File "x.py", line 1, in <module>\n  post(url, headers={"Authorization": "Bearer %s"})' % fake,
            fake,
        ),
    ]

    ok = True
    for label, text, secret in samples:
        once = redact(text)
        twice = redact(once)                       # emit() re-redacts every line
        leaked = secret in twice
        idempotent = once == twice
        ok = ok and not leaked and idempotent
        emit("[%s] %-10s %s" % ("ok" if (not leaked and idempotent) else "FAIL", label, twice))

    stream = [
        "event: meta",
        'data: {"turn":1}',
        "",
        ": 心跳注释",
        "event: delta",
        'data: {"text":"hi"}',
        "",
        "data: [DONE]",
        "",
    ]
    parsed = list(iter_sse(stream))
    expected = [("meta", '{"turn":1}'), ("delta", '{"text":"hi"}'), ("message", "[DONE]")]
    if parsed == expected:
        emit("[ok] SSE 解析 %r" % (parsed,))
    else:
        ok = False
        emit("[FAIL] SSE 解析不符：%r" % (parsed,))

    emit("")
    emit("selftest: %s" % ("PASS" if ok else "FAIL"))
    return 0 if ok else 1


def main(argv: Optional[List[str]] = None) -> int:
    _install_redacting_excepthook()

    parser = argparse.ArgumentParser(
        prog="acceptance_m1.py", description="myChat M1 acceptance (7 checks)"
    )
    parser.add_argument("--base-url", default=os.environ.get(BASE_ENV, DEFAULT_BASE))
    parser.add_argument("--model", default=os.environ.get(MODEL_ENV, DEFAULT_MODEL))
    parser.add_argument(
        "--provider-base-url",
        default=None,
        help="写进 provider.base_url；指向 scripts/mock_openai.py 可离线跑",
    )
    parser.add_argument("--only", default=None, help="只跑标题里含该子串的检查")
    parser.add_argument(
        "--trust-env",
        action="store_true",
        help="允许 HTTP_PROXY/HTTPS_PROXY 生效（默认关闭，否则本机代理会把连接失败伪装成 502）",
    )
    parser.add_argument("--list", action="store_true", help="列出检查项后退出")
    parser.add_argument("--selftest", action="store_true", help="不需要 key：验证 redact 与 SSE 解析")
    args = parser.parse_args(argv)

    if args.selftest:
        return selftest()

    if args.list:
        for title, _fn in CHECKS:
            emit(title)
        return 0

    key = preflight()
    if key is None:
        emit("")
        emit("退出码 2（预检未通过，未执行任何检查）")
        return 2

    emit(
        "[preflight] base_url=%s model=%s provider_base_url=%s 检查项=%d"
        % (args.base_url, args.model, args.provider_base_url or "<默认>", len(CHECKS))
    )
    ctx = Ctx(args.base_url, key, args.model, args.provider_base_url, args.trust_env)
    try:
        return run(ctx, args.only)
    finally:
        ctx.client.close()


if __name__ == "__main__":
    raise SystemExit(main())
