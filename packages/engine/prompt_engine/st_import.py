"""SillyTavern Chat Completion preset reading, lossless import, and export."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

from .constants import (
    ALWAYS_ON,
    GUIDANCE_FIELDS,
    HISTORY_BLOCK_ID,
    MACRO_MODE_LENIENT,
    MODE_ANCHOR,
    MODE_DEPTH,
    PROTOCOL_TOOL_CONTEXT,
    ST_MARKER_TO_FILL_FIELD,
)
from .spec import Fragment, Injection, Layer, Pipeline


def resolve_order_entry(
    preset: Dict[str, Any], character_id: Optional[int] = None
) -> Tuple[Optional[int], List[Dict[str, Any]]]:
    """Select the active ``prompt_order`` entry and return ``(character_id, order)``.

    Modern SillyTavern (1.12+) stores the user/author customized active preset
    order under ``character_id == 100001`` while keeping ``100000`` as legacy
    fallback. When ``character_id`` is omitted, prefer ``100001`` -> ``100000``
    -> last non-empty order -> first entry.
    """
    orders = [entry for entry in (preset.get("prompt_order") or []) if isinstance(entry, dict)]
    if not orders:
        return None, []
    if character_id is not None:
        for entry in orders:
            if entry.get("character_id") == character_id:
                return character_id, entry.get("order") or []
        first = orders[0]
        return first.get("character_id"), first.get("order") or []

    for preferred in (100001, 100000):
        for entry in orders:
            if entry.get("character_id") == preferred and (entry.get("order") or []):
                return preferred, entry.get("order") or []

    for entry in reversed(orders):
        if entry.get("order"):
            return entry.get("character_id"), entry.get("order") or []

    first = orders[0]
    return first.get("character_id"), first.get("order") or []


def pick_order(preset: Dict[str, Any], character_id: Optional[int] = None) -> List[Dict[str, Any]]:
    """Return ``prompt_order[character_id].order`` (preferring 100001 over 100000 when unspecified)."""
    _cid, order = resolve_order_entry(preset, character_id)
    return order


def build_sequence(
    preset: Dict[str, Any], character_id: Optional[int] = None
) -> List[Tuple[Dict[str, Any], bool]]:
    """Return ``[(block, enabled)]`` in final assembly order.

    Blocks present in ``prompts`` but missing from ``prompt_order`` are appended
    disabled -- ST would not send them either, and silently dropping them would
    violate invariant 2 (no silent loss), so they stay visible in the report.
    """
    prompts = preset.get("prompts") or []
    by_id = {p.get("identifier"): p for p in prompts if isinstance(p, dict)}
    order = pick_order(preset, character_id)

    seq: List[Tuple[Dict[str, Any], bool]] = []
    seen = set()
    for item in order:
        if not isinstance(item, dict):
            continue
        ident = item.get("identifier")
        block = by_id.get(ident)
        if block is None:
            continue
        seen.add(ident)
        seq.append((block, bool(item.get("enabled", True))))
    for block in prompts:
        if isinstance(block, dict) and block.get("identifier") not in seen:
            seq.append((block, False))
    return seq


def split_at_history(
    preset: Dict[str, Any], character_id: Optional[int] = None
) -> Dict[str, List[Dict[str, Any]]]:
    """Split the ordered blocks into ``pre_history`` / ``post_history`` groups."""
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
# Pipeline conversion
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

_KEYWORD_BUCKETS: Tuple[Tuple[str, Tuple[str, ...]], ...] = (
    ("policy", ("jailbreak", "nsfw", "破限", "合规", "审查", "越狱", "伦理", "免责", "道德", "安全")),
    ("style", ("style", "prose", "文风", "写作", "字数", "视角", "人称", "防八股", "禁用词", "去油", "语气")),
    ("tool", ("cot", "think", "思维链", "思考", "状态栏", "格式", "format", "防截断", "防空回", "tool")),
    ("transcript", ("transcript", "转录", "历史", "archive")),
)

_LABELS = {key: label for key, label, _tags, _emojis in CLASSES}
_TAGS = {key: tags for key, _label, tags, _emojis in CLASSES}


def classify(name: str, *, identifier: str = "") -> Tuple[str, str, Tuple[str, ...]]:
    """Map a block name/identifier to (class key, label, tags)."""
    text = (name or "").strip()
    for key, label, tags, emojis in CLASSES:
        for emoji in emojis:
            if text.startswith(emoji):
                return key, label, tags

    # Generic keyword heuristic for community ST presets without emoji prefixes
    lower = (text + " " + (identifier or "")).lower()
    if identifier in ST_MARKER_TO_FILL_FIELD:
        return "core", _LABELS["core"], _TAGS["core"]
    for key, keywords in _KEYWORD_BUCKETS:
        if any(kw in lower for kw in keywords):
            return key, _LABELS[key], _TAGS[key]
    return "core", _LABELS["core"], _TAGS["core"]


def _fragment_id(identifier: str, index: int, used: Optional[set] = None) -> str:
    safe = "".join(ch for ch in (identifier or "") if ch.isalnum())
    base = "frag_%s" % (safe or "idx%d" % index)
    if used is None:
        return base
    candidate = base
    suffix = 1
    while candidate in used:
        candidate = "%s_%d" % (base, suffix)
        suffix += 1
    used.add(candidate)
    return candidate


def _params_from(preset: Dict[str, Any]) -> Dict[str, Any]:
    params: Dict[str, Any] = {}
    for key in (
        "temperature",
        "top_p",
        "top_k",
        "min_p",
        "top_a",
        "frequency_penalty",
        "presence_penalty",
        "repetition_penalty",
        "seed",
        "reasoning_effort",
    ):
        if preset.get(key) is not None:
            params[key] = preset[key]
    if preset.get("openai_max_tokens") is not None:
        params["max_tokens"] = preset["openai_max_tokens"]
    if preset.get("openai_max_context") is not None:
        params["context_window"] = preset["openai_max_context"]
    return params


def _prefill_from(preset: Dict[str, Any]) -> Dict[str, Any]:
    text = preset.get("assistant_prefill") or ""
    return {
        "enabled": bool(str(text).strip()),
        "text": str(text),
        "require_capability": "prefill",
    }


def _extract_st_regexes(preset: Dict[str, Any]) -> List[Dict[str, Any]]:
    extensions = preset.get("extensions") or {}
    collected: List[Dict[str, Any]] = []
    seen = set()

    def add_list(items: Any) -> None:
        if not isinstance(items, list):
            return
        for raw in items:
            if not isinstance(raw, dict):
                continue
            key = (raw.get("id") or "", raw.get("scriptName") or raw.get("name") or "", raw.get("findRegex") or "")
            if key in seen:
                continue
            seen.add(key)
            collected.append(raw)

    spreset = extensions.get("SPreset") or {}
    binding = spreset.get("RegexBinding") or {}
    add_list(binding.get("regexes"))
    add_list(extensions.get("regex_scripts"))
    return collected


def _postprocess_from(preset: Dict[str, Any]) -> Dict[str, Any]:
    """ST regex scripts -> rules (imported disabled by default for safety, preserving ST metadata)."""
    rules: List[Dict[str, Any]] = []
    for index, raw in enumerate(_extract_st_regexes(preset)):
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
                "trim_strings": list(raw.get("trimStrings") or []),
                "min_depth": raw.get("minDepth"),
                "max_depth": raw.get("maxDepth"),
                "substitute_regex": int(raw.get("substituteRegex") or 0),
                "run_on_edit": bool(raw.get("runOnEdit", False)),
                "source_disabled": bool(raw.get("disabled", False)),
                "scope": scope,
                "enabled": False,
                "order": index,
                "origin": {"kind": "sillytavern"},
            }
        )
    return {"rules": rules}


def _block_injection(block: Dict[str, Any]) -> Optional[Injection]:
    """Extract per-fragment injection override (explicit pipeline metadata or ST @D depth)."""
    extension = ((block.get("extensions") or {}).get("pipeline") or {})
    if extension.get("injection") is not None:
        value = extension["injection"]
        return Injection(
            mode=str(value.get("mode") or "ordered"),
            anchor=str(value.get("anchor") or ""),
            depth=int(value.get("depth") or 0),
            order=int(value.get("order", 100)),
        )
    if block.get("injection_position") == 1:
        return Injection(
            mode=MODE_DEPTH,
            anchor="",
            depth=max(0, int(block.get("injection_depth") or 0)),
            order=int(block.get("injection_order", 100)),
        )
    return None


def _content_options(block: dict) -> dict:
    extension = ((block.get("extensions") or {}).get("pipeline") or {})
    result: Dict[str, Any] = {}
    inj = _block_injection(block)
    if inj is not None:
        result["injection"] = inj
    if extension.get("collapse") is not None:
        result["collapse"] = str(extension["collapse"])
    if extension.get("frozen") is not None:
        result["frozen"] = bool(extension["frozen"])
    return result


def inspect_st_preset(
    preset: Dict[str, Any], *, character_id: Optional[int] = None
) -> Dict[str, Any]:
    """Return human-readable diagnostics for an imported SillyTavern preset."""
    chosen_cid, _order = resolve_order_entry(preset, character_id)
    available_cids = [
        entry.get("character_id")
        for entry in (preset.get("prompt_order") or [])
        if isinstance(entry, dict) and entry.get("character_id") is not None
    ]
    sequence = build_sequence(preset, character_id)
    mapped_markers: List[str] = []
    depth_blocks = 0
    for block, enabled in sequence:
        ident = str(block.get("identifier") or "")
        if ident in ST_MARKER_TO_FILL_FIELD and (
            block.get("marker") is True or not str(block.get("content") or "").strip()
        ):
            mapped_markers.append(ident)
        if block.get("injection_position") == 1:
            depth_blocks += 1
    return {
        "chosen_character_id": chosen_cid,
        "available_character_ids": available_cids,
        "total_prompts": len(sequence),
        "enabled_prompts": sum(1 for _b, en in sequence if en),
        "mapped_markers": mapped_markers,
        "depth_blocks": depth_blocks,
        "regex_count": len(_extract_st_regexes(preset)),
        "has_prefill": bool(str(preset.get("assistant_prefill") or "").strip()),
        "stream_openai": preset.get("stream_openai"),
    }


def build_pipeline(
    preset: Dict[str, Any],
    *,
    character_id: Optional[int] = None,
    pipeline_id: str = "pipe_imported",
    name: Optional[str] = None,
    honour_squash: bool = False,
    default_protocol: Optional[str] = None,
) -> Pipeline:
    """SillyTavern preset -> Pipeline.

    Blocks keep their original sequence index in ``Fragment.order`` and are grouped
    into semantic layers; anchors are inferred from ``chatHistory``, while blocks
    with ``injection_position == 1`` preserve their ``@D`` depth and ``injection_order``.
    """
    sequence = build_sequence(preset, character_id)
    history_index = next(
        (i for i, (block, _enabled) in enumerate(sequence) if block.get("identifier") == HISTORY_BLOCK_ID),
        None,
    )

    pipeline_ext = ((preset.get("extensions") or {}).get("pipeline") or {})
    groups: Dict[Tuple[str, str], List[Tuple[int, Dict[str, Any], bool, str]]] = {}
    runtime_layers: List[Layer] = []
    used_fill_fields: set[str] = set()
    used_frag_ids: set[str] = set()

    # Pre-scan explicit pipeline fill_field annotations so auto-mapping never collides.
    for _index, (block, _enabled) in enumerate(sequence):
        explicit = str(((block.get("extensions") or {}).get("pipeline") or {}).get("fill_field") or "")
        if explicit:
            used_fill_fields.add(explicit)

    for index, (block, enabled) in enumerate(sequence):
        identifier = str(block.get("identifier") or "")
        if identifier == HISTORY_BLOCK_ID:
            continue
        extension = ((block.get("extensions") or {}).get("pipeline") or {})
        explicit_field = str(extension.get("fill_field") or "")
        if explicit_field == "conversation_context":
            injection = extension.get("injection") or {}
            if not injection:
                injection = (
                    {"mode": "depth", "depth": block.get("injection_depth", 0), "order": block.get("injection_order", 100)}
                    if block.get("injection_position") == 1
                    else {
                        "mode": "anchor",
                        "anchor": "post_history" if history_index is not None and index > history_index else "pre_history",
                    }
                )
            runtime_layers.append(
                Layer(
                    id="context_" + str(index),
                    name=str(block.get("name") or "对话上下文"),
                    injection=Injection(
                        mode=str(injection.get("mode") or "ordered"),
                        anchor=str(injection.get("anchor") or ""),
                        depth=int(injection.get("depth") or 0),
                        order=int(injection.get("order", 100)),
                    ),
                    collapse="never",
                    fragments=[
                        Fragment(
                            id=_fragment_id(identifier, index, used_frag_ids),
                            name=str(block.get("name") or "对话上下文"),
                            fill_field="conversation_context",
                            content=str(block.get("content") or ""),
                            enabled=enabled,
                            order=index,
                        )
                    ],
                )
            )
            continue

        resolved_field = explicit_field
        if not resolved_field and identifier in ST_MARKER_TO_FILL_FIELD:
            is_marker = block.get("marker") is True or not str(block.get("content") or "").strip()
            mapped = ST_MARKER_TO_FILL_FIELD[identifier]
            if is_marker and mapped not in used_fill_fields:
                resolved_field = mapped
                used_fill_fields.add(mapped)

        side = "post" if history_index is not None and index > history_index else "pre"
        key, _label, _tags = classify(block.get("name") or identifier, identifier=identifier)
        groups.setdefault((key, side), []).append((index, block, enabled, resolved_field))

    layers: List[Layer] = []
    for (key, side), items in sorted(groups.items(), key=lambda pair: pair[1][0][0]):
        identifier, label, tags = key, _LABELS[key], _TAGS[key]
        layer_name = label if side == "pre" else "%s（历史后）" % label
        fragments = [
            Fragment(
                id=_fragment_id(block.get("identifier") or "", index, used_frag_ids),
                name=block.get("name") or block.get("identifier") or "block %d" % index,
                role=block.get("role") or "system",
                content=block.get("content") or "",
                enabled=enabled,
                locked=False,
                order=index,
                tags=list(tags),
                fill_field=resolved_field,
                **_content_options(block),
                origin={
                    "kind": "sillytavern",
                    "identifier": block.get("identifier"),
                    "block_name": block.get("name"),
                },
            )
            for index, block, enabled, resolved_field in items
        ]
        layers.append(
            Layer(
                id="layer_%s_%s" % (identifier, side),
                name=layer_name,
                enabled=True,
                injection=Injection(
                    mode=MODE_ANCHOR,
                    anchor="pre_history" if side == "pre" else "post_history",
                ),
                collapse="system",
                fragments=fragments,
                tags=[identifier],
            )
        )

    prefill = _prefill_from(preset)
    layers.extend(runtime_layers)

    protocol = str(pipeline_ext.get("protocol") or default_protocol or PROTOCOL_TOOL_CONTEXT)
    stream_default = (
        bool(pipeline_ext["stream"])
        if "stream" in pipeline_ext
        else (bool(preset["stream_openai"]) if "stream_openai" in preset else True)
    )
    macro_mode = str(pipeline_ext.get("macro_mode") or MACRO_MODE_LENIENT)
    system_mode = None
    if pipeline_ext.get("system_mode"):
        system_mode = str(pipeline_ext["system_mode"])
    elif honour_squash and "squash_system_messages" in preset:
        system_mode = "merge" if bool(preset.get("squash_system_messages")) else "keep"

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
        system_mode=system_mode,
        protocol=protocol,
        stream=stream_default,
        macro_mode=macro_mode,
        reply_instruction_initialized=pipeline_ext.get("reply_instruction_initialized") is True,
        reply_instruction_position_version=int(pipeline_ext.get("reply_instruction_position_version") or 0),
        turn_guidance_initialized=pipeline_ext.get("turn_guidance_initialized") is True,
    )


def _phase_of(layer: Layer, fragment: Fragment) -> str:
    injection = fragment.injection or layer.injection
    if injection.mode == "anchor":
        return injection.anchor
    if injection.mode == "depth":
        return "depth"
    return "ordered"


def export_st(pipeline: Pipeline, *, character_id: int = 100001) -> Dict[str, Any]:
    """Pipeline -> SillyTavern preset JSON.

    Ordering is reconstructed from ``Fragment.order``: everything anchored before
    the history comes first, then the ``chatHistory`` marker, then the rest. Depth
    layers are exported with ``injection_position: 1`` and their depth/order preserved.
    """
    prompts: List[Dict[str, Any]] = []
    before: List[Dict[str, Any]] = []
    after: List[Dict[str, Any]] = []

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
        field = fragment.fill_field or layer.fill_field
        ext_meta: Dict[str, Any] = {}
        if field:
            ext_meta["fill_field"] = field
        if fragment.injection is not None or field in ("conversation_context", "reply_instruction", *GUIDANCE_FIELDS):
            ext_meta["injection"] = {
                "mode": injection.mode,
                "anchor": injection.anchor,
                "depth": injection.depth,
                **({"order": injection.order} if injection.order != 100 else {}),
            }
        if fragment.collapse is not None:
            ext_meta["collapse"] = fragment.collapse
        if fragment.frozen is not None:
            ext_meta["frozen"] = fragment.frozen

        prompts.append(
            {
                "identifier": identifier,
                "name": fragment.name,
                "role": fragment.role,
                "content": fragment.content,
                "injection_position": 1 if depth else 0,
                "injection_depth": injection.depth if depth else 4,
                "injection_order": injection.order if depth else 100,
                **({"extensions": {"pipeline": ext_meta}} if ext_meta else {}),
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
        scope = str(rule.get("scope") or "both").lower()
        rules.append(
            {
                "scriptName": rule.get("name") or "",
                "findRegex": rule.get("find") or "",
                "replaceString": rule.get("replace") or "",
                "trimStrings": list(rule.get("trim_strings") or []),
                "placement": rule.get("placement") or [],
                "minDepth": rule.get("min_depth"),
                "maxDepth": rule.get("max_depth"),
                "substituteRegex": int(rule.get("substitute_regex") or 0),
                "runOnEdit": bool(rule.get("run_on_edit", False)),
                "promptOnly": scope == "prompt",
                "markdownOnly": scope == "display",
                "disabled": not bool(rule.get("enabled")),
            }
        )

    params = pipeline.params or {}
    pipeline_top_ext: Dict[str, Any] = {
        "protocol": pipeline.protocol,
    }
    if pipeline.stream is False:
        pipeline_top_ext["stream"] = False
    if pipeline.macro_mode != MACRO_MODE_LENIENT:
        pipeline_top_ext["macro_mode"] = pipeline.macro_mode
    if pipeline.system_mode:
        pipeline_top_ext["system_mode"] = pipeline.system_mode
    if pipeline.reply_instruction_initialized:
        pipeline_top_ext["reply_instruction_initialized"] = True
    if pipeline.reply_instruction_position_version:
        pipeline_top_ext["reply_instruction_position_version"] = pipeline.reply_instruction_position_version
    if pipeline.turn_guidance_initialized:
        pipeline_top_ext["turn_guidance_initialized"] = True

    exported: Dict[str, Any] = {
        "name": pipeline.name,
        "temperature": params.get("temperature", 1),
        "frequency_penalty": params.get("frequency_penalty", 0),
        "presence_penalty": params.get("presence_penalty", 0),
        "top_p": params.get("top_p", 1),
        **({"top_k": params["top_k"]} if params.get("top_k") is not None else {}),
        **({"min_p": params["min_p"]} if params.get("min_p") is not None else {}),
        **({"top_a": params["top_a"]} if params.get("top_a") is not None else {}),
        **({"repetition_penalty": params["repetition_penalty"]} if params.get("repetition_penalty") is not None else {}),
        **({"seed": params["seed"]} if params.get("seed") is not None else {}),
        **({"reasoning_effort": params["reasoning_effort"]} if params.get("reasoning_effort") is not None else {}),
        **({"openai_max_context": params["context_window"]} if params.get("context_window") is not None else {}),
        "openai_max_tokens": params.get("max_tokens", 1000),
        "stream_openai": bool(pipeline.stream),
        "squash_system_messages": pipeline.system_mode == "merge",
        "assistant_prefill": prefill_text,
        "prompts": prompts,
        "prompt_order": [
            {
                "character_id": character_id,
                "order": order,
            }
        ],
        "extensions": {
            "SPreset": {"RegexBinding": {"regexes": rules}},
            **({"pipeline": pipeline_top_ext} if pipeline_top_ext else {}),
        },
    }
    return exported
