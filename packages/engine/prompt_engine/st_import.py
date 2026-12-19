"""SillyTavern preset reading.

M-1 only needs enough of the importer to reproduce the reference renderer
byte-for-byte: which blocks, in which order, enabled or not. M4 grows this module
into a full ``ST JSON -> Pipeline`` converter (anchors, tags, regex rules); the
functions here stay as the ordering layer it builds on.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

from .constants import ALWAYS_ON, GUIDANCE_FIELDS, HISTORY_BLOCK_ID
from .spec import Fragment, Injection, Layer, Pipeline


def pick_order(preset: Dict[str, Any], character_id: int = 100000) -> List[Dict[str, Any]]:
    """Return ``prompt_order[character_id].order`` (falls back to the first entry)."""
    orders = preset.get("prompt_order") or []
    for entry in orders:
        if entry.get("character_id") == character_id:
            return entry.get("order") or []
    return (orders[0].get("order") or []) if orders else []


def build_sequence(
    preset: Dict[str, Any], character_id: int = 100000
) -> List[Tuple[Dict[str, Any], bool]]:
    """Return ``[(block, enabled)]`` in final assembly order.

    Blocks present in ``prompts`` but missing from ``prompt_order`` are appended
    disabled -- ST would not send them either, and silently dropping them would
    violate invariant 2 (no silent loss), so they stay visible in the report.
    """
    prompts = preset.get("prompts") or []
    by_id = {p.get("identifier"): p for p in prompts}
    order = pick_order(preset, character_id)

    seq: List[Tuple[Dict[str, Any], bool]] = []
    seen = set()
    for item in order:
        ident = item.get("identifier")
        block = by_id.get(ident)
        if block is None:
            continue
        seen.add(ident)
        seq.append((block, bool(item.get("enabled", True))))
    for block in prompts:
        if block.get("identifier") not in seen:
            seq.append((block, False))
    return seq


def split_at_history(
    preset: Dict[str, Any], character_id: int = 100000
) -> Dict[str, List[Dict[str, Any]]]:
    """Split the ordered blocks into ``pre_history`` / ``post_history`` groups.

    PRESET-SPEC §6: the position of the ``chatHistory`` block in ``prompt_order``
    is the boundary. Everything before injects before the real history, everything
    after injects after it. No marker -> everything is ``pre_history``: guessing a
    boundary would silently reorder the pipeline.
    """
    pre: List[Dict[str, Any]] = []
    post: List[Dict[str, Any]] = []
    boundary_seen = False
    for block, enabled in build_sequence(preset, character_id):
        if block.get("identifier") == HISTORY_BLOCK_ID:
            boundary_seen = True
            continue
        target = post if boundary_seen else pre
        target.append({"block": block, "enabled": enabled})
    if not boundary_seen:
        pre, post = pre + post, []
    return {"pre_history": pre, "post_history": post}


# --------------------------------------------------------------------------- #
# Pipeline conversion (M2)
# --------------------------------------------------------------------------- #
#: (key, label, tags, emoji prefixes) -- semantic grouping heuristic for imported
#: ST presets, mapping blocks into 6 semantic groups.
CLASSES: Tuple[Tuple[str, str, Tuple[str, ...], Tuple[str, ...]], ...] = (
    ("core", "核心设定", ("core",), ("👁️", "📋", "🗺️", "🧠", "☯️", "🎬")),
    ("style", "风格层", ("style",), ("🎨", "✍️", "📏", "🌐", "🤐")),
    ("transcript", "转录层", ("transcript",), ("📚", "📁")),
    ("policy", "合规层", ("policy",), ("⚖️", "🛡️", "🚫", "🔒")),
    ("tool", "工具层", ("tool",), ("🖥️", "🛠️", "🏷️", "📦", "⚡", "📥")),
    ("noise", "噪声层", ("noise", "jailbreak"), ("🎲", "🏁")),
)

_LABELS = {key: label for key, label, _tags, _emojis in CLASSES}
_TAGS = {key: tags for key, _label, tags, _emojis in CLASSES}


def classify(name: str) -> Tuple[str, str, Tuple[str, ...]]:
    """Map a block name to (class key, label, tags) by its emoji prefix."""
    text = (name or "").strip()
    for key, label, tags, emojis in CLASSES:
        for emoji in emojis:
            if text.startswith(emoji):
                return key, label, tags
    return "core", _LABELS["core"], _TAGS["core"]


def _fragment_id(identifier: str, index: int) -> str:
    safe = "".join(ch for ch in (identifier or "") if ch.isalnum())
    return "frag_%s" % (safe or "idx%d" % index)


def _params_from(preset: Dict[str, Any]) -> Dict[str, Any]:
    params: Dict[str, Any] = {}
    for key in ("temperature", "top_p", "top_k", "frequency_penalty", "presence_penalty"):
        if preset.get(key) is not None:
            params[key] = preset[key]
    if preset.get("openai_max_tokens") is not None:
        params["max_tokens"] = preset["openai_max_tokens"]
    return params


def _prefill_from(preset: Dict[str, Any]) -> Dict[str, Any]:
    text = preset.get("assistant_prefill") or ""
    return {
        "enabled": bool(str(text).strip()),
        "text": str(text),
        "require_capability": "prefill",
    }


def _postprocess_from(preset: Dict[str, Any]) -> Dict[str, Any]:
    """ST regex scripts -> rules, always disabled (CALIBRATION §5)."""
    rules: List[Dict[str, Any]] = []
    extensions = preset.get("extensions") or {}
    spreset = extensions.get("SPreset") or {}
    binding = spreset.get("RegexBinding") or {}
    for index, raw in enumerate(binding.get("regexes") or []):
        if not isinstance(raw, dict):
            continue
        prompt_only = bool(raw.get("promptOnly"))
        markdown_only = bool(raw.get("markdownOnly"))
        scope = (
            "prompt"
            if (prompt_only and not markdown_only)
            else ("display" if (markdown_only and not prompt_only) else "both")
        )
        rules.append(
            {
                "id": "rule_%02d" % index,
                "name": raw.get("scriptName") or raw.get("name") or "rule %d" % index,
                "find": raw.get("findRegex") or "",
                "replace": raw.get("replaceString") or "",
                "placement": raw.get("placement") or [],
                "scope": scope,
                "enabled": False,
                "order": index,
                "origin": {"kind": "sillytavern"},
            }
        )
    return {"rules": rules}


def build_pipeline(
    preset: Dict[str, Any],
    *,
    character_id: int = 100000,
    pipeline_id: str = "pipe_imported",
    name: Optional[str] = None,
) -> Pipeline:
    """SillyTavern preset -> Pipeline.

    Blocks keep their original sequence index in ``Fragment.order`` and are grouped
    into semantic layers (CALIBRATION D-10); the anchor is inferred from where
    ``chatHistory`` sits, so replaying the pipeline reproduces the source order.
    """
    sequence = build_sequence(preset, character_id)
    history_index = next(
        (i for i, (block, _enabled) in enumerate(sequence) if block.get("identifier") == HISTORY_BLOCK_ID),
        None,
    )

    groups: Dict[Tuple[str, str], List[Tuple[int, Dict[str, Any], bool]]] = {}
    runtime_layers: List[Layer] = []
    for index, (block, enabled) in enumerate(sequence):
        identifier = block.get("identifier") or ""
        if identifier == HISTORY_BLOCK_ID:
            continue
        extension = ((block.get("extensions") or {}).get("pipeline") or {})
        if extension.get("fill_field") == "conversation_context":
            injection = extension.get("injection") or {}
            if not injection:
                injection = ({"mode": "depth", "depth": block.get("injection_depth", 0)}
                             if block.get("injection_position") == 1 else
                             {"mode": "anchor", "anchor": "post_history" if history_index is not None and index > history_index else "pre_history"})
            runtime_layers.append(Layer(id="context_" + str(index), name=str(block.get("name") or "对话上下文"),
                injection=Injection(mode=str(injection.get("mode") or "ordered"),
                                    anchor=str(injection.get("anchor") or ""), depth=int(injection.get("depth") or 0)),
                collapse="never", fragments=[Fragment(id=_fragment_id(identifier, index), name=str(block.get("name") or "对话上下文"),
                    fill_field="conversation_context", content=str(block.get("content") or ""), enabled=enabled, order=index)]))
            continue
        side = "post" if history_index is not None and index > history_index else "pre"
        key, _label, _tags = classify(block.get("name") or identifier)
        groups.setdefault((key, side), []).append((index, block, enabled))

    layers: List[Layer] = []
    for (key, side), items in sorted(groups.items(), key=lambda pair: pair[1][0][0]):
        identifier, label, tags = key, _LABELS[key], _TAGS[key]
        layer_name = label if side == "pre" else "%s（历史后）" % label
        fragments = [
            Fragment(
                id=_fragment_id(block.get("identifier") or "", index),
                name=block.get("name") or block.get("identifier") or "block %d" % index,
                role=block.get("role") or "system",
                content=block.get("content") or "",
                enabled=enabled,
                locked=False,
                order=index,
                tags=list(tags),
                fill_field=str(((block.get("extensions") or {}).get("pipeline") or {}).get("fill_field") or ""),
                **_content_options(block),
                origin={
                    "kind": "sillytavern",
                    "identifier": block.get("identifier"),
                    "block_name": block.get("name"),
                },
            )
            for index, block, enabled in items
        ]
        layers.append(
            Layer(
                id="layer_%s_%s" % (identifier, side),
                name=layer_name,
                enabled=True,
                injection=Injection(
                    mode="anchor",
                    anchor="pre_history" if side == "pre" else "post_history",
                ),
                collapse="system",
                fragments=fragments,
                tags=[identifier],
            )
        )

    prefill = _prefill_from(preset)
    layers.extend(runtime_layers)
    return Pipeline(
        id=pipeline_id,
        name=name or str(preset.get("name") or "导入的预设"),
        version=1,
        layers=layers,
        macros={},
        vars={},
        params=_params_from(preset),
        prefill=prefill,
        postprocess=_postprocess_from(preset),
        tools={"mode": "off", "choice": "auto", "max_rounds": 4, "bindings": []},
        requires=["prefill"] if prefill["enabled"] else [],
        export={"sillytavern_compat": True},
        reply_instruction_initialized=((preset.get("extensions") or {}).get("pipeline") or {}).get("reply_instruction_initialized") is True,
        reply_instruction_position_version=int(((preset.get("extensions") or {}).get("pipeline") or {}).get("reply_instruction_position_version") or 0),
        turn_guidance_initialized=((preset.get("extensions") or {}).get("pipeline") or {}).get("turn_guidance_initialized") is True,
        # NOTE: ST's ``squash_system_messages`` is deliberately NOT mapped here.
        # The byte-identical baselines were captured with an un-squashed ST render,
        # so honouring the flag would silently change 1.2r's reference output.
    )


def _content_options(block: dict) -> dict:
    extension = ((block.get("extensions") or {}).get("pipeline") or {})
    result = {}
    if extension.get("injection") is not None:
        value = extension["injection"]
        result["injection"] = Injection(mode=str(value.get("mode") or "ordered"),
                                        anchor=str(value.get("anchor") or ""), depth=int(value.get("depth") or 0))
    if extension.get("collapse") is not None:
        result["collapse"] = str(extension["collapse"])
    if extension.get("frozen") is not None:
        result["frozen"] = bool(extension["frozen"])
    return result


def _phase_of(layer: Layer, fragment: Fragment) -> str:
    injection = fragment.injection or layer.injection
    if injection.mode == "anchor":
        return injection.anchor
    if injection.mode == "depth":
        return "depth"
    return "ordered"


def export_st(pipeline: Pipeline, *, character_id: int = 100000) -> Dict[str, Any]:
    """Pipeline -> SillyTavern preset JSON.

    Ordering is reconstructed from ``Fragment.order``: everything anchored before
    the history comes first, then the ``chatHistory`` marker, then the rest. Depth
    layers are exported with ``injection_position: 1`` and their depth preserved.
    """
    prompts: List[Dict[str, Any]] = []
    before: List[Dict[str, Any]] = []
    after: List[Dict[str, Any]] = []

    # Order is owned by the fragment, not the layer (D-10): emitting layer by layer
    # would regroup interleaved blocks and break the round-trip.
    entries: List[Tuple[int, str, Fragment, Layer, str]] = []
    for layer in pipeline.layers:
        for fragment in layer.fragments:
            phase = _phase_of(layer, fragment)
            entries.append((fragment.order, fragment.id, fragment, layer, phase))
    entries.sort(key=lambda item: (item[0], item[1]))

    for _order, _fid, fragment, layer, phase in entries:
        identifier = str(fragment.origin.get("identifier") or fragment.id)
        injection = fragment.injection or layer.injection
        depth = injection.mode == "depth"
        prompts.append(
            {
                "identifier": identifier,
                "name": fragment.name,
                "role": fragment.role,
                "content": fragment.content,
                "injection_position": 1 if depth else 0,
                "injection_depth": injection.depth if depth else 4,
                **({"extensions": {"pipeline": {
                      **({"fill_field": fragment.fill_field or layer.fill_field} if (fragment.fill_field or layer.fill_field) else {}),
                      **({"injection": {"mode": injection.mode, "anchor": injection.anchor, "depth": injection.depth}}
                         if fragment.injection is not None or (fragment.fill_field or layer.fill_field) in ("conversation_context", "reply_instruction", *GUIDANCE_FIELDS) else {}),
                      **({"collapse": fragment.collapse} if fragment.collapse is not None else {}),
                      **({"frozen": fragment.frozen} if fragment.frozen is not None else {})}}}
                   if fragment.fill_field or layer.fill_field or fragment.injection is not None or fragment.collapse is not None or fragment.frozen is not None else {}),
            }
        )
        target = after if phase in ("post_history", "end") else before
        target.append({"identifier": identifier, "enabled": fragment.enabled and (layer.enabled or fragment.locked)})

    history_id = "chatHistory"
    prompts.append(
        {
            "identifier": history_id,
            "name": "Chat History",
            "role": "system",
            "content": "",
            "injection_position": None,
            "injection_depth": None,
        }
    )
    order = before + [{"identifier": history_id, "enabled": True}] + after

    prefill_text = str((pipeline.prefill or {}).get("text") or "")
    rules = []
    for rule in (pipeline.postprocess or {}).get("rules") or []:
        rules.append(
            {
                "scriptName": rule.get("name") or "",
                "findRegex": rule.get("find") or "",
                "replaceString": rule.get("replace") or "",
                "placement": rule.get("placement") or [],
                "disabled": not bool(rule.get("enabled")),
            }
        )

    params = pipeline.params or {}
    exported: Dict[str, Any] = {
        "name": pipeline.name,
        "temperature": params.get("temperature", 1),
        "frequency_penalty": params.get("frequency_penalty", 0),
        "presence_penalty": params.get("presence_penalty", 0),
        "top_p": params.get("top_p", 1),
        "openai_max_tokens": params.get("max_tokens", 1000),
        "squash_system_messages": False,
        "assistant_prefill": prefill_text,
        "prompts": prompts,
        "prompt_order": [
            {
                "character_id": character_id,
                "order": order,
            }
        ],
        "extensions": {"SPreset": {"RegexBinding": {"regexes": rules}},
                       **({"pipeline": {
                           **({"reply_instruction_initialized": True} if pipeline.reply_instruction_initialized else {}),
                           **({"reply_instruction_position_version": pipeline.reply_instruction_position_version} if pipeline.reply_instruction_position_version else {}),
                           **({"turn_guidance_initialized": True} if pipeline.turn_guidance_initialized else {}),
                       }} if pipeline.reply_instruction_initialized or pipeline.reply_instruction_position_version or pipeline.turn_guidance_initialized else {})},
    }
    return exported
