"""Pipeline / Layer / Fragment models -- stdlib dataclasses, no Pydantic.

The persisted v1 names stay compatible: Layer is a UI block (container),
Fragment is a UI layer (content). Content may override its container defaults.

The engine stays dependency-free (ARCHITECTURE §2.3), so the schema lives here as
dataclasses and the server mirrors it with Pydantic at the API edge.

Ordering decision (CALIBRATION D-10): ``Fragment.order`` carries the emission
order; ``Layer`` is a semantic bucket (injection position + collapse + a display
group). The ST importer groups 22 interleaved blocks into 6 buckets, which is only
compatible with byte-identical replay if order lives on the fragment. Dragging a
layer renumbers its fragments.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from .constants import (
    ANCHORS,
    COLLAPSES,
    COLLAPSE_AUTO,
    COLLAPSE_SYSTEM,
    FILL_FIELDS,
    INJECTION_MODES,
    MACRO_MODES,
    MACRO_MODE_LENIENT,
    MODE_ANCHOR,
    MODE_DEPTH,
    MODE_ORDERED,
    PROTOCOLS,
    PROTOCOL_TOOL_CONTEXT,
    ROLE_SYSTEM,
    ROLES,
    SCHEMA,
    UNFROZEN_FIELDS,
)


class SpecError(ValueError):
    """A pipeline that cannot be assembled deterministically."""


@dataclass
class Injection:
    mode: str = MODE_ORDERED
    anchor: str = ""
    depth: int = 0
    order: int = 100


@dataclass
class Fragment:
    id: str
    name: str
    role: str = ROLE_SYSTEM
    content: str = ""
    enabled: bool = True
    locked: bool = False
    order: int = 0
    tags: List[str] = field(default_factory=list)
    origin: Dict[str, Any] = field(default_factory=dict)
    notes: str = ""
    fill_field: str = ""
    injection: Optional[Injection] = None
    collapse: Optional[str] = None
    frozen: Optional[bool] = None

    def is_frozen(self, layer_field: str = "") -> bool:
        if self.frozen is not None:
            return self.frozen
        return (self.fill_field or layer_field) not in UNFROZEN_FIELDS


@dataclass
class Layer:
    id: str
    name: str
    enabled: bool = True
    injection: Injection = field(default_factory=Injection)
    collapse: str = COLLAPSE_SYSTEM
    fragments: List[Fragment] = field(default_factory=list)
    tags: List[str] = field(default_factory=list)
    fill_field: str = ""
    display_order: Optional[int] = None

    @property
    def group(self) -> str:
        """Semantic bucket key (CALIBRATION D-10): several anchor layers can share it."""
        return self.tags[0] if self.tags else self.id

    @property
    def order(self) -> int:
        """Display/derived order: the smallest fragment order in the bucket."""
        return min((frag.order for frag in self.fragments), default=0)


@dataclass
class Pipeline:
    id: str
    name: str
    version: int = 1
    layers: List[Layer] = field(default_factory=list)
    macros: Dict[str, str] = field(default_factory=dict)
    vars: Dict[str, str] = field(default_factory=dict)
    params: Dict[str, Any] = field(default_factory=dict)
    prefill: Dict[str, Any] = field(default_factory=dict)
    postprocess: Dict[str, Any] = field(default_factory=dict)
    tools: Dict[str, Any] = field(default_factory=dict)
    requires: List[str] = field(default_factory=list)
    export: Dict[str, Any] = field(default_factory=dict)
    #: None = unset (engine treats as "keep"; the app fills in its own default).
    #: "keep" / "merge" are explicit choices and survive serialisation.
    system_mode: Optional[str] = None
    protocol: str = PROTOCOL_TOOL_CONTEXT
    stream: bool = True
    macro_mode: str = MACRO_MODE_LENIENT
    reply_instruction_initialized: bool = False
    reply_instruction_position_version: int = 0
    turn_guidance_initialized: bool = False
    schema: str = SCHEMA

    # -- traversal ---------------------------------------------------------- #
    def fragments(self) -> List[Fragment]:
        return [frag for layer in self.layers for frag in layer.fragments]

    def groups(self) -> Dict[str, List[Layer]]:
        """Semantic groups for the Composer tree.

        A group may span two layers when ``chatHistory`` sits inside it: the
        pre/post halves need different anchors, so they cannot be one Layer while
        staying byte-identical with the source preset.
        """
        grouped: Dict[str, List[Layer]] = {}
        for layer in self.layers:
            grouped.setdefault(layer.group, []).append(layer)
        return grouped

    def layer_of(self, fragment_id: str) -> Optional[Layer]:
        for layer in self.layers:
            if any(frag.id == fragment_id for frag in layer.fragments):
                return layer
        return None

    # -- validation --------------------------------------------------------- #
    def validate(self) -> List[str]:
        """Structural problems worth showing the user (never raises)."""
        warnings: List[str] = []

        if self.protocol not in PROTOCOLS:
            raise SpecError("未知对话协议：%s" % self.protocol)
        if self.macro_mode not in MACRO_MODES:
            raise SpecError("未知宏校验模式：%s" % self.macro_mode)

        seen_ids = set()
        layer_ids = set()
        fill_fields = set()

        def check_field(value: str) -> None:
            if value not in FILL_FIELDS:
                raise SpecError("未知填充字段：%s" % value)
            if value:
                if value in fill_fields:
                    raise SpecError("填充字段重复：%s，每个字段只能绑定一个位置" % value)
                fill_fields.add(value)

        def check_injection(injection: Injection, name: str) -> None:
            if injection.mode not in INJECTION_MODES:
                raise SpecError("%s：插入方式非法" % name)
            if injection.mode == MODE_ANCHOR and injection.anchor not in ANCHORS:
                raise SpecError("%s：插入锚点非法" % name)
            if injection.mode == MODE_DEPTH and injection.depth < 0:
                raise SpecError("%s：距末尾消息数不能为负" % name)

        for layer in self.layers:
            if not layer.id or layer.id in layer_ids:
                raise SpecError("块 ID 为空或重复：%s" % layer.id)
            layer_ids.add(layer.id)
            check_field(layer.fill_field)
            if layer.fill_field and (len(layer.fragments) != 1 or layer.fragments[0].fill_field):
                raise SpecError("旧版块的填充字段只能对应一个未单独绑定字段的层")
            if layer.collapse not in COLLAPSES:
                raise SpecError("layer %s: collapse=%r 非法" % (layer.id, layer.collapse))
            mode = layer.injection.mode
            if mode not in INJECTION_MODES:
                raise SpecError("layer %s: injection.mode=%r 非法" % (layer.id, mode))
            if mode == MODE_ANCHOR and layer.injection.anchor not in ANCHORS:
                raise SpecError(
                    "layer %s: anchor=%r 不在 %s" % (layer.id, layer.injection.anchor, ANCHORS)
                )
            if mode == MODE_DEPTH and layer.injection.depth < 0:
                raise SpecError("layer %s: depth 不能为负" % layer.id)

            for frag in layer.fragments:
                check_field(frag.fill_field)
                if frag.injection is not None:
                    check_injection(frag.injection, frag.name)
                if frag.collapse is not None and frag.collapse not in COLLAPSES:
                    raise SpecError("%s：消息合并方式非法" % frag.name)
                if (frag.fill_field or layer.fill_field) == "conversation_context":
                    if frag.content.strip():
                        raise SpecError("对话上下文由后端每轮填充，正文必须留空")
                    if not frag.enabled or (not layer.enabled and not frag.locked):
                        raise SpecError("对话上下文层必须启用")
                if not frag.id:
                    raise SpecError("层 ID 不能为空")
                if frag.role not in ROLES:
                    raise SpecError("fragment %s: role=%r 非法" % (frag.id, frag.role))
                if frag.id in seen_ids:
                    warnings.append("fragment id 重复：%s" % frag.id)
                seen_ids.add(frag.id)

        orders = [frag.order for frag in self.fragments()]
        duplicates = sorted({value for value in orders if orders.count(value) > 1})
        if duplicates:
            warnings.append(
                "fragment.order 重复：%s（装配时按 fragment id 兜底）" % duplicates[:5]
            )
        return warnings

    # -- serialization ------------------------------------------------------ #
    def to_dict(self) -> Dict[str, Any]:
        return {
            "schema": self.schema,
            "id": self.id,
            "name": self.name,
            "version": self.version,
            "layers": [
                {
                    "id": layer.id,
                    "name": layer.name,
                    "enabled": layer.enabled,
                    "injection": {
                        "mode": layer.injection.mode,
                        "anchor": layer.injection.anchor,
                        "depth": layer.injection.depth,
                        **({"order": layer.injection.order} if layer.injection.order != 100 else {}),
                    },
                    "collapse": layer.collapse,
                    "tags": list(layer.tags),
                    **({"fill_field": layer.fill_field} if layer.fill_field else {}),
                    **({"display_order": layer.display_order} if layer.display_order is not None else {}),
                    "fragments": [
                        {
                            "id": frag.id,
                            "name": frag.name,
                            "role": frag.role,
                            "content": frag.content,
                            "enabled": frag.enabled,
                            "locked": frag.locked,
                            "order": frag.order,
                            "tags": list(frag.tags),
                            "origin": dict(frag.origin),
                            "notes": frag.notes,
                            **({"fill_field": frag.fill_field} if frag.fill_field else {}),
                            **({"injection": {
                                "mode": frag.injection.mode,
                                "anchor": frag.injection.anchor,
                                "depth": frag.injection.depth,
                                **({"order": frag.injection.order} if frag.injection.order != 100 else {}),
                            }} if frag.injection is not None else {}),
                            **({"collapse": frag.collapse} if frag.collapse is not None else {}),
                            **({"frozen": frag.frozen} if frag.frozen is not None else {}),
                        }
                        for frag in layer.fragments
                    ],
                }
                for layer in self.layers
            ],
            "macros": dict(self.macros),
            "vars": dict(self.vars),
            "params": dict(self.params),
            "prefill": dict(self.prefill),
            "postprocess": dict(self.postprocess),
            "tools": dict(self.tools),
            "requires": list(self.requires),
            "export": dict(self.export),
            **({"system_mode": self.system_mode} if self.system_mode else {}),
            **({"protocol": self.protocol} if self.protocol != PROTOCOL_TOOL_CONTEXT else {}),
            **({"stream": self.stream} if self.stream is False else {}),
            **({"macro_mode": self.macro_mode} if self.macro_mode != MACRO_MODE_LENIENT else {}),
            **({"reply_instruction_initialized": True} if self.reply_instruction_initialized else {}),
            **({"reply_instruction_position_version": self.reply_instruction_position_version} if self.reply_instruction_position_version else {}),
            **({"turn_guidance_initialized": True} if self.turn_guidance_initialized else {}),
        }

    def to_json(self) -> str:
        return json.dumps(self.to_dict(), ensure_ascii=False, indent=2)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "Pipeline":
        layers: List[Layer] = []
        for raw_layer in data.get("layers") or []:
            injection = raw_layer.get("injection") or {}
            fragments = [
                Fragment(
                    id=str(frag.get("id") or ""),
                    name=str(frag.get("name") or frag.get("id") or ""),
                    role=str(frag.get("role") or ROLE_SYSTEM),
                    content=str(frag.get("content") or ""),
                    enabled=bool(frag.get("enabled", True)),
                    locked=bool(frag.get("locked", False)),
                    order=int(frag.get("order", index)),
                    tags=list(frag.get("tags") or []),
                    origin=dict(frag.get("origin") or {}),
                    notes=str(frag.get("notes") or ""),
                    fill_field=str(frag.get("fill_field") or ""),
                    injection=(Injection(mode=str(frag["injection"].get("mode") or MODE_ORDERED),
                                         anchor=str(frag["injection"].get("anchor") or ""),
                                         depth=int(frag["injection"].get("depth") or 0),
                                         order=int(frag["injection"].get("order", 100)))
                               if frag.get("injection") is not None else None),
                    collapse=str(frag["collapse"]) if frag.get("collapse") is not None else None,
                    frozen=bool(frag["frozen"]) if frag.get("frozen") is not None else None,
                )
                for index, frag in enumerate(raw_layer.get("fragments") or [])
            ]
            layers.append(
                Layer(
                    id=str(raw_layer.get("id") or ""),
                    name=str(raw_layer.get("name") or raw_layer.get("id") or ""),
                    enabled=bool(raw_layer.get("enabled", True)),
                    injection=Injection(
                        mode=str(injection.get("mode") or MODE_ORDERED),
                        anchor=str(injection.get("anchor") or ""),
                        depth=int(injection.get("depth") or 0),
                        order=int(injection.get("order", 100)),
                    ),
                    collapse=str(raw_layer.get("collapse") or COLLAPSE_SYSTEM),
                    fragments=fragments,
                    tags=list(raw_layer.get("tags") or []),
                    fill_field=str(raw_layer.get("fill_field") or ""),
                    display_order=int(raw_layer["display_order"]) if raw_layer.get("display_order") is not None else None,
                )
            )

        return cls(
            id=str(data.get("id") or ""),
            name=str(data.get("name") or ""),
            version=int(data.get("version") or 1),
            layers=layers,
            macros=dict(data.get("macros") or {}),
            vars=dict(data.get("vars") or {}),
            params=dict(data.get("params") or {}),
            prefill=dict(data.get("prefill") or {}),
            postprocess=dict(data.get("postprocess") or {}),
            tools=dict(data.get("tools") or {}),
            requires=list(data.get("requires") or []),
            export=dict(data.get("export") or {}),
            system_mode=(str(data["system_mode"]) if data.get("system_mode") else None),
            protocol=str(data.get("protocol") or PROTOCOL_TOOL_CONTEXT),
            stream=bool(data.get("stream", True)),
            macro_mode=str(data.get("macro_mode") or MACRO_MODE_LENIENT),
            reply_instruction_initialized=data.get("reply_instruction_initialized") is True,
            reply_instruction_position_version=int(data.get("reply_instruction_position_version") or 0),
            turn_guidance_initialized=data.get("turn_guidance_initialized") is True,
            schema=str(data.get("schema") or SCHEMA),
        )

    @classmethod
    def from_json(cls, text: str) -> "Pipeline":
        return cls.from_dict(json.loads(text))
