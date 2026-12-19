"""Message-array shaping.

Three providers, three shapes (ARCHITECTURE §4.3). These stay pure functions in
the engine -- not methods on provider classes -- so each one can be unit-tested
against a fixed message list, and so the server never grows a second copy of the
conversion rules.

``to_*`` outputs are the *wire* shape. The assembled message list is the
*logical* payload; Preview and Inspector must agree on the logical one
(CALIBRATION-M-1 D-3).
"""

from __future__ import annotations

from typing import Any, Dict, Iterable, List

from .constants import ROLE_ASSISTANT, ROLE_SYSTEM


def _pair(msg: Any) -> Dict[str, str]:
    if isinstance(msg, dict):
        return {"role": msg.get("role", ""), "content": msg.get("content") or ""}
    return {"role": msg.role, "content": msg.content}


def to_openai(messages: Iterable[Any]) -> List[Dict[str, str]]:
    """``[{role, content}]``; multiple system messages are legal here."""
    return [_pair(m) for m in messages]


def to_gemini(messages: Iterable[Any]) -> Dict[str, Any]:
    """Single ``systemInstruction`` + a ``contents`` array.

    Gemini rejects consecutive same-role turns, so adjacent blocks are squeezed
    into one entry with their parts joined (ARCHITECTURE §9 #4). Without this the
    API returns 400 on any preset that ships two user blocks in a row.
    """
    pairs = [_pair(m) for m in messages]
    sys_parts = [p["content"] for p in pairs if p["role"] == ROLE_SYSTEM]

    contents: List[Dict[str, Any]] = []
    for pair in pairs:
        if pair["role"] == ROLE_SYSTEM:
            continue
        role = "model" if pair["role"] == ROLE_ASSISTANT else "user"
        if contents and contents[-1]["role"] == role:
            contents[-1]["parts"][0]["text"] += "\n\n" + pair["content"]
        else:
            contents.append({"role": role, "parts": [{"text": pair["content"]}]})

    return {
        "systemInstruction": {"parts": [{"text": "\n\n".join(sys_parts)}]},
        "contents": contents,
    }


def to_anthropic(messages: Iterable[Any]) -> Dict[str, Any]:
    """Top-level ``system`` string + ``messages`` with no system role at all.

    Consequence of the shape, not a choice: ``collapse=never`` on a layer of
    system fragments is unrepresentable here, so folding must raise a
    ``capability:system_multiple unsupported`` warning upstream.
    """
    pairs = [_pair(m) for m in messages]
    sys_parts = [p["content"] for p in pairs if p["role"] == ROLE_SYSTEM]
    body = [
        {"role": p["role"], "content": [{"type": "text", "text": p["content"]}]}
        for p in pairs
        if p["role"] != ROLE_SYSTEM
    ]
    return {"system": "\n\n".join(sys_parts), "messages": body}
