"""Decode only the reply string while tool arguments are still incomplete.

This is a display preview, never a validator. Unexpected JSON layouts fall back
to the final validated reply; a reply is only saved after full parsing.
"""
from __future__ import annotations

import re

_NATIVE_PREFIX = re.compile(r'\s*\{\s*"content"\s*:\s*"')
_SIMULATED_PREFIX = re.compile(
    r'\s*```tool\s*\{\s*"name"\s*:\s*"submit_reply"\s*,\s*"args"\s*:\s*\{\s*"content"\s*:\s*"'
)
_PLAIN = re.compile(r'[^"\\\x00-\x1f\ud800-\udfff]+')
_HEX = re.compile(r'[0-9a-fA-F]{4}')
_ESCAPES = {'"': '"', '\\': '\\', '/': '/', 'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t'}


class ReplyPreview:
    def __init__(self, simulated: bool = False):
        self.prefix = _SIMULATED_PREFIX if simulated else _NATIVE_PREFIX
        self.pending = ""
        self.started = False
        self.finished = False

    def feed(self, fragment: str) -> str:
        if self.finished:
            return ""
        text = self.pending + fragment
        self.pending = ""
        if not self.started:
            match = self.prefix.match(text)
            if not match:
                # Bound speculative buffering when the model uses a different layout.
                self.finished = len(text) > 4096
                self.pending = "" if self.finished else text
                return ""
            self.started = True
            text = text[match.end():]

        output = []
        index = 0
        while index < len(text):
            plain = _PLAIN.match(text, index)
            if plain:
                output.append(plain[0])
                index = plain.end()
                continue
            if text[index] == '"':
                self.finished = True
                break
            if text[index] != '\\':
                self.finished = True
                break
            if len(text) - index < 2:
                break
            escaped = text[index + 1]
            if escaped in _ESCAPES:
                output.append(_ESCAPES[escaped])
                index += 2
                continue
            if escaped != 'u':
                self.finished = True
                break
            if len(text) - index < 6:
                break
            digits = text[index + 2:index + 6]
            if not _HEX.fullmatch(digits):
                self.finished = True
                break
            code = int(digits, 16)
            length = 6
            if 0xD800 <= code <= 0xDBFF:
                if len(text) - index < 12:
                    break
                low = text[index + 8:index + 12]
                if text[index + 6:index + 8] != '\\u' or not _HEX.fullmatch(low) or not 0xDC00 <= int(low, 16) <= 0xDFFF:
                    self.finished = True
                    break
                code = 0x10000 + ((code - 0xD800) << 10) + int(low, 16) - 0xDC00
                length = 12
            elif 0xDC00 <= code <= 0xDFFF:
                self.finished = True
                break
            output.append(chr(code))
            index += length
        if not self.finished:
            self.pending = text[index:]
        return "".join(output)
