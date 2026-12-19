"""Normalize escaped and backslash-prefixed prose line breaks after JSON decoding."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass

NORMALIZATION_VERSION = 2

_TOKENS = re.compile(
    r"(?P<indent>^(?: {4}|\t)[^\r\n]*(?:\r?\n|$))"
    r"|(?P<fence>^ {0,3}(?:>[ \t]*)*(?P<marker>`{3,}|~{3,})[^\r\n]*(?:\r?\n|$))"
    r"|(?P<ticks>`+)"
    r"|(?P<path>(?<![\w])(?:[A-Za-z]:[\\/]|\\\\[\w.-]+[\\/]|(?:\.{1,2}|~)[\\/])[^\s<>]+)"
    r"|(?P<url>(?:https?|file)://[^\s<>]+)"
    r"|(?P<literal>\\?(?P<quote>['\"])(?:\\+(?:r\\+n|n))+\\?(?P=quote))"
    r"|(?P<newline>\\+(?:r\\+n|n))"
    r"|(?P<backslash_break>\\+(?:\r\n|\n))",
    re.MULTILINE,
)
_TICKS = re.compile(r"`+")


@dataclass(frozen=True)
class NormalizedReply:
    content: str
    escaped_newlines: int = 0
    backslash_linebreaks: int = 0

    @property
    def count(self) -> int:
        return self.escaped_newlines + self.backslash_linebreaks

    def metadata(self, applied_on: str = "save") -> dict | None:
        if not self.count:
            return None
        return {"kind": "escaped_newlines", "version": NORMALIZATION_VERSION, "count": self.count,
                "escaped_newlines": self.escaped_newlines, "backslash_linebreaks": self.backslash_linebreaks,
                "applied_on": applied_on}


def normalize_reply_newlines(content: str) -> NormalizedReply:
    """Keep code and literal examples intact; only normalize prose line breaks."""
    if not any(pattern in content for pattern in ("\\n", "\\\n", "\\\r\n")):
        return NormalizedReply(content)
    output, escaped, backslash_breaks, position = [], 0, 0, 0
    while match := _TOKENS.search(content, position):
        output.append(content[position:match.start()])
        end = match.end()
        if match.group("fence"):
            marker = match.group("marker")
            closing = re.compile(r"^ {0,3}(?:>[ \t]*)*" + re.escape(marker[0])
                                 + "{" + str(len(marker)) + r",}[ \t]*(?:\r?\n|$)", re.MULTILINE)
            close = closing.search(content, end)
            end = close.end() if close else len(content)
        elif match.group("ticks"):
            close = next((token for token in _TICKS.finditer(content, end)
                          if len(token[0]) == len(match[0])), None)
            # An unfinished code span is also kept verbatim.
            end = close.end() if close else len(content)
        if match.group("newline"):
            output.append("\n")
            escaped += 1
        elif match.group("backslash_break"):
            output.append("\n")
            backslash_breaks += 1
        else:
            output.append(content[match.start():end])
        position = end
    output.append(content[position:])
    return NormalizedReply("".join(output), escaped, backslash_breaks)


def apply_reply_compatibility(messages: list[dict]) -> None:
    """Expose normalized legacy replies without changing stored originals or user edits."""
    for message in messages:
        if message["role"] != "assistant" or message.get("document_revision", 0):
            continue
        try:
            meta = json.loads(message.get("meta_json") or "{}")
        except (TypeError, ValueError):
            meta = {}
        if not isinstance(meta, dict):
            meta = {}
        previous = meta.get("newline_normalization") or {}
        if not isinstance(previous, dict):
            previous = {}
        if previous.get("version") == NORMALIZATION_VERSION:
            continue
        result = normalize_reply_newlines(message["content"])
        # Keep malformed, whitespace-only historical replies untouched.
        if not result.count or not result.content.strip():
            continue
        info = result.metadata("read")
        if previous.get("kind") == "escaped_newlines":
            for key in ("escaped_newlines", "backslash_linebreaks"):
                value = previous.get(key, previous.get("count", 0) if key == "escaped_newlines" else 0)
                if isinstance(value, int) and value > 0:
                    info[key] += value
            info["count"] = info["escaped_newlines"] + info["backslash_linebreaks"]
        message["content"] = result.content
        message["meta_json"] = json.dumps({**meta, "newline_normalization": info}, ensure_ascii=False)
