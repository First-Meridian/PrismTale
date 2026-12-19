"""Named, validated fill destinations independent of display names and ordering."""
import re

from prompt_engine import Fragment, Injection, Layer, Pipeline, SpecError

from .tool_chat import DIRECTION_GUIDE, GUIDE, REVISION_GUIDE

FIELDS = [
    {"value": "", "label": "手动内容", "description": "由你编写正文，不自动填充", "default_frozen": True},
    {"value": "user_profile", "label": "用户身份资料", "description": "创建会话时填入用户选择的身份卡", "default_frozen": True},
    {"value": "character_profiles", "label": "参与角色资料（聚合）", "description": "创建会话时填入多张参与角色卡，不指定主角色", "default_frozen": True},
    {"value": "char_description", "label": "角色描述（ST 槽位）", "description": "从结构化角色卡的 description 自动填入", "default_frozen": True},
    {"value": "char_personality", "label": "角色性格（ST 槽位）", "description": "从结构化角色卡的 personality 自动填入", "default_frozen": True},
    {"value": "char_scenario", "label": "场景设定（ST 槽位）", "description": "从结构化角色卡的 scenario 自动填入", "default_frozen": True},
    {"value": "dialogue_examples", "label": "对话示例（ST 槽位）", "description": "从结构化角色卡的 mes_example 自动填入", "default_frozen": True},
    {"value": "world_background", "label": "世界观与背景设定", "description": "创建会话时填入所选世界观、规则与背景资料", "default_frozen": True},
    {"value": "world_info_before", "label": "世界书（角色前 · 动态槽）", "description": "供动态世界书（角色设定之前）注入的占位层", "default_frozen": False},
    {"value": "world_info_after", "label": "世界书（角色后 · 动态槽）", "description": "供动态世界书（角色设定之后）注入的占位层", "default_frozen": False},
    {"value": "writing_style", "label": "文风及示例", "description": "创建会话时填入所选文风要求与参考示例", "default_frozen": True},
    {"value": "conversation_context", "label": "对话上下文", "description": "每轮将有效历史和本轮用户输入填入此处（classic_chat 直接展开多轮，tool_context 展开工具消息）", "default_frozen": True},
    {"value": "reply_instruction", "label": "回复提交引导", "description": "工具上下文模式下的回复提交提示词；经典多轮模式下自动跳过", "default_content": GUIDE, "default_frozen": False},
    {"value": "turn_direction", "label": "本轮回复指导", "description": "发消息附带本轮指导或推翻重写时按需填入，平时不发送；可用 {{guidance}} 指定位置", "default_content": DIRECTION_GUIDE, "default_frozen": False},
    {"value": "reply_revision", "label": "改稿重写引导", "description": "参考当前回复修改重写时按需填入，平时不发送；可用 {{draft}} 与 {{guidance}} 指定位置", "default_content": REVISION_GUIDE, "default_frozen": False},
]

MATERIAL_FIELDS = {"user_profile", "character_profiles", "world_background", "writing_style"}
CHAR_DETAIL_FIELDS = {"char_description", "char_personality", "char_scenario", "dialogue_examples"}
ALL_CHAR_MATERIAL_FIELDS = {"character_profiles", *CHAR_DETAIL_FIELDS}
DYNAMIC_WORLD_FIELDS = {"world_info_before", "world_info_after"}


def ensure_chat_layers(pipeline: Pipeline, *, frozen: bool = False) -> Pipeline:
    """Materialize the former implicit guide once; respect subsequent user edits."""
    original_blocks = list(pipeline.layers)
    ensure_context_slot(pipeline)
    ensure_turn_guidance(pipeline)
    unwrap_reply_instruction(pipeline)
    if not frozen:
        migrate_reply_position(pipeline)
    if "reply_instruction" in targets(pipeline):
        pipeline.reply_instruction_initialized = True
    if pipeline.reply_instruction_initialized or pipeline.protocol == "classic_chat":
        return pipeline
    used = {block.id for block in pipeline.layers} | {fragment.id for fragment in pipeline.fragments()}
    ident = "reply_instruction"
    while ident in used:
        ident += "_"
    normalize_bindings(pipeline)
    candidates = [block for block in ordered_blocks(pipeline) if block in original_blocks] or ordered_blocks(pipeline)
    target = next((block for block in reversed(candidates) if block.enabled), candidates[-1])
    guide = Fragment(
        id=ident, name="回复提交引导", role="system", fill_field="reply_instruction", content=GUIDE,
        injection=Injection(mode="depth", depth=0) if frozen else None, collapse="never", locked=not target.enabled,
        order=max((fragment.order for fragment in pipeline.fragments()), default=-1) + 1,
    )
    target.fragments.append(guide)
    if not frozen:
        place_at_block_end(pipeline, target, guide)
    pipeline.reply_instruction_initialized = True
    return pipeline


def ensure_turn_guidance(pipeline: Pipeline) -> Pipeline:
    """Place default turn-direction and reply-revision layers right after conversation_context once."""
    found = targets(pipeline)
    if "turn_direction" in found or "reply_revision" in found:
        pipeline.turn_guidance_initialized = True
    if pipeline.turn_guidance_initialized:
        return pipeline
    normalize_bindings(pipeline)
    ctx_layer = next(
        (layer for layer in pipeline.layers if any(frag.fill_field == "conversation_context" for frag in layer.fragments)),
        None,
    )
    if ctx_layer is None:
        return pipeline
    ctx_frag = next(frag for frag in ctx_layer.fragments if frag.fill_field == "conversation_context")
    used = {block.id for block in pipeline.layers} | {fragment.id for fragment in pipeline.fragments()}

    def unique_id(base: str) -> str:
        ident = base
        while ident in used:
            ident += "_"
        used.add(ident)
        return ident

    def clone_injection() -> Injection | None:
        if ctx_frag.injection is None:
            return None
        return Injection(mode=ctx_frag.injection.mode, anchor=ctx_frag.injection.anchor, depth=ctx_frag.injection.depth)

    direction = Fragment(
        id=unique_id("turn_direction"),
        name="本轮回复指导",
        role="user",
        fill_field="turn_direction",
        content=DIRECTION_GUIDE,
        injection=clone_injection(),
        collapse="never",
        locked=not ctx_layer.enabled,
    )
    revision = Fragment(
        id=unique_id("reply_revision"),
        name="改稿重写引导",
        role="user",
        fill_field="reply_revision",
        content=REVISION_GUIDE,
        injection=clone_injection(),
        collapse="never",
        locked=not ctx_layer.enabled,
    )
    ctx_layer.fragments.extend([direction, revision])
    ordered = sorted(
        (frag for frag in pipeline.fragments() if frag not in (direction, revision)),
        key=lambda item: (item.order, item.id),
    )
    at = ordered.index(ctx_frag) + 1
    ordered[at:at] = [direction, revision]
    for index, fragment in enumerate(ordered):
        fragment.order = index
    pipeline.turn_guidance_initialized = True
    return pipeline


def ordered_blocks(pipeline: Pipeline) -> list[Layer]:
    phases = {"start": 0, "pre_history": 1, "ordered": 2, "post_history": 3, "end": 4, "depth": 5}
    return sorted(pipeline.layers, key=lambda block: (
        block.display_order if block.display_order is not None else float("inf"),
        phases.get(block.injection.anchor if block.injection.mode == "anchor" else block.injection.mode, 2),
        min((fragment.order for fragment in block.fragments), default=float("inf")),
    ))


def place_at_block_end(pipeline: Pipeline, target: Layer, guide: Fragment) -> None:
    """Insert into the global sequence without regrouping interleaved legacy content."""
    blocks = ordered_blocks(pipeline)
    preceding = [fragment for block in blocks[:blocks.index(target) + 1]
                 for fragment in sorted(block.fragments, key=lambda item: (item.order, item.id))
                 if fragment is not guide]
    ordered = sorted((fragment for fragment in pipeline.fragments() if fragment is not guide),
                     key=lambda item: (item.order, item.id))
    at = ordered.index(preceding[-1]) + 1 if preceding else 0
    ordered.insert(at, guide)
    for index, fragment in enumerate(ordered):
        fragment.order = index


def migrate_reply_position(pipeline: Pipeline) -> None:
    if pipeline.reply_instruction_position_version >= 1:
        return
    for block in pipeline.layers:
        for guide in block.fragments:
            if ((guide.fill_field or block.fill_field) != "reply_instruction"
                    or not re.fullmatch(r"(?:frag_)?reply_instruction_*", guide.id)
                    or guide.injection != Injection(mode="depth", depth=0)):
                continue
            # Only the former generated tail setting is migrated, once. Later
            # explicit depth/anchor choices must survive save, freeze and export.
            guide.injection = None
            siblings = sorted(block.fragments, key=lambda item: (item.order, item.id))
            if siblings[-1] is guide:
                place_at_block_end(pipeline, block, guide)
    pipeline.reply_instruction_position_version = 1


def unwrap_reply_instruction(pipeline: Pipeline) -> None:
    """Remove only the previously generated single-guide wrapper, keeping edits."""
    for block in list(pipeline.layers):
        if (block.name != "回复控制" or len(block.fragments) != 1 or block.fill_field or block.tags
                or block.collapse != "never" or block.injection != Injection(mode="depth", depth=0)):
            continue
        guide = block.fragments[0]
        if (guide.fill_field != "reply_instruction" or not guide.id.startswith("reply_instruction")
                or block.id != guide.id + "_block"):
            continue
        candidates = [item for item in pipeline.layers if item is not block]
        if not candidates:
            continue
        normalize_bindings(pipeline)
        target = next((item for item in reversed(candidates) if item.enabled), candidates[-1])
        active = guide.enabled and (block.enabled or guide.locked)
        guide.injection = guide.injection or block.injection
        guide.collapse = guide.collapse or block.collapse
        guide.enabled = active
        guide.locked = guide.locked or (active and not target.enabled)
        target.fragments.append(guide)
        pipeline.layers.remove(block)


def ensure_context_slot(pipeline: Pipeline) -> Pipeline:
    """Old presets inherit the former history position; saved slots keep their position."""
    pipeline.validate()
    if "conversation_context" not in targets(pipeline):
        used = {layer.id for layer in pipeline.layers} | {frag.id for frag in pipeline.fragments()}
        ident = "conversation_context"
        while ident in used or ident + "_layer" in used:
            ident += "_"
        order = max((frag.order for layer in pipeline.layers for frag in layer.fragments
                     if (frag.injection or layer.injection).mode == "ordered"
                     or (frag.injection or layer.injection).anchor in ("start", "pre_history")), default=-1) + 1
        for frag in pipeline.fragments():
            if frag.order >= order:
                frag.order += 1
        pipeline.layers.append(Layer(id=ident + "_layer", name="对话上下文", collapse="never", fragments=[
            Fragment(id=ident, name="对话上下文", fill_field="conversation_context",
                     order=order)]))
    return pipeline


def normalize_bindings(pipeline: Pipeline) -> Pipeline:
    """Expose old container bindings on their sole content layer without data loss."""
    pipeline.validate()
    for block in pipeline.layers:
        if block.fill_field:
            block.fragments[0].fill_field = block.fill_field
            block.fill_field = ""
    return pipeline


def targets(pipeline: Pipeline) -> dict[str, tuple[Fragment, bool]]:
    pipeline.validate()
    result = {}
    for layer in pipeline.layers:
        for fragment in layer.fragments:
            key = fragment.fill_field or layer.fill_field
            if key:
                result[key] = (fragment, fragment.enabled and (layer.enabled or fragment.locked))
    return result


def availability(pipeline: Pipeline) -> dict:
    found = targets(pipeline)
    result = {}
    for field in FIELDS[1:]:
        key = field["value"]
        if key not in MATERIAL_FIELDS:
            continue
        destination = found.get(key)
        if key == "character_profiles" and not destination:
            # Fine-grained ST character slots satisfy character selection too.
            st_slots = [found[f] for f in CHAR_DETAIL_FIELDS if f in found]
            active_empty = [slot for slot in st_slots if slot[1] and not slot[0].content.strip()]
            if active_empty:
                result[key] = {"available": True, "reason": ""}
                continue
            if st_slots:
                reason = "对应的角色资料槽位已停用或已有手写正文"
                result[key] = {"available": False, "reason": reason}
                continue
        if key == "world_background" and not destination:
            wi_slots = [found[f] for f in DYNAMIC_WORLD_FIELDS if f in found]
            active_empty = [slot for slot in wi_slots if slot[1] and not slot[0].content.strip()]
            if active_empty:
                result[key] = {"available": True, "reason": ""}
                continue
        reason = "请在预设的块中添加对应的资料层" if not destination else (
            "对应的资料层已停用" if not destination[1] else
            "该层已有正文，请先在预设中清空后再填入资料" if destination[0].content.strip() else "")
        result[key] = {"available": not reason, "reason": reason}
    return result


def require_empty(pipeline: Pipeline, field: str) -> Fragment:
    destination = targets(pipeline).get(field)
    status = availability(pipeline)[field]
    if not status["available"]:
        label = next(item["label"] for item in FIELDS if item["value"] == field)
        raise SpecError(label + "：" + status["reason"])
    return destination[0]
