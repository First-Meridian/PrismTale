import { randomUuid } from "./ids.ts";
import type { Spec, SpecFragment, SpecLayer } from "./presetTypes";

export type PresetNodeKind = "block" | "layer";

export const UNFROZEN_FIELDS = new Set(["reply_instruction", "turn_direction", "reply_revision", "world_info_before", "world_info_after"]);

export function isFragmentFrozen(fragment: SpecFragment, layerField = ""): boolean {
  if (typeof fragment.frozen === "boolean") return fragment.frozen;
  return !UNFROZEN_FIELDS.has(fragment.fill_field || layerField);
}

export function normalizePresetStructure(spec: Spec, defaults?: Spec): Spec {
  let normalized = { ...spec, layers: spec.layers.map((block) => {
    if (!block.fill_field || block.fragments.length !== 1 || block.fragments[0].fill_field) return block;
    const { fill_field, ...container } = block;
    return { ...container, fragments: [{ ...block.fragments[0], fill_field }] };
  }) };
  for (const block of [...normalized.layers]) {
    const guide = block.fragments[0];
    if (block.name !== "回复控制" || block.fragments.length !== 1 || block.fill_field || block.tags?.length
      || block.collapse !== "never" || block.injection.mode !== "depth" || block.injection.depth !== 0
      || guide.fill_field !== "reply_instruction" || !guide.id.startsWith("reply_instruction") || block.id !== `${guide.id}_block`) continue;
    const candidates = normalized.layers.filter((item) => item.id !== block.id);
    const target = [...candidates].reverse().find((item) => item.enabled) ?? candidates.at(-1);
    if (!target) continue;
    const active = guide.enabled && (block.enabled || guide.locked);
    const moved = { ...guide, injection: guide.injection ?? { ...block.injection }, collapse: guide.collapse ?? block.collapse,
      enabled: active, locked: guide.locked || (active && !target.enabled) };
    normalized.layers = candidates.map((item) => item.id === target.id ? { ...item, fragments: [...item.fragments, moved] } : item);
  }
  if ((normalized.reply_instruction_position_version ?? 0) < 1) {
    for (const block of normalized.layers) {
      const guide = block.fragments.find((layer) => layer.fill_field === "reply_instruction"
        && /^(?:frag_)?reply_instruction_*$/.test(layer.id) && layer.injection?.mode === "depth"
        && layer.injection.depth === 0 && !layer.injection.anchor);
      if (!guide) continue;
      const moved = { ...guide, injection: null };
      normalized = { ...normalized, layers: normalized.layers.map((item) => ({ ...item,
        fragments: item.fragments.map((layer) => layer.id === guide.id ? moved : layer) })) };
      if (orderedPresetFragments(block.fragments).at(-1)?.id === guide.id) {
        normalized = appendToPresetBlock(normalized, block.id, moved);
      }
    }
    normalized.reply_instruction_position_version = 1;
  }
  if (normalized.layers.some((block) => block.fragments.some((layer) => layer.fill_field === "reply_instruction"))) {
    normalized.reply_instruction_initialized = true;
  }
  if (normalized.layers.some((block) => block.fragments.some((layer) => layer.fill_field === "turn_direction" || layer.fill_field === "reply_revision"))) {
    normalized.turn_guidance_initialized = true;
  }
  if (!normalized.turn_guidance_initialized && defaults) {
    const defaultFragments = defaults.layers.flatMap((block) =>
      block.fragments.filter((layer) => layer.fill_field === "turn_direction" || layer.fill_field === "reply_revision"),
    );
    const ctxBlock = normalized.layers.find((block) => block.fragments.some((layer) => layer.fill_field === "conversation_context"));
    if (defaultFragments.length && ctxBlock) {
      const used = new Set(normalized.layers.flatMap((block) => [block.id, ...block.fragments.map((layer) => layer.id)]));
      const unique = (candidate: string) => { while (used.has(candidate)) candidate += "_"; used.add(candidate); return candidate; };
      const ctxFrag = ctxBlock.fragments.find((layer) => layer.fill_field === "conversation_context")!;
      const clones = defaultFragments.map((item) => ({
        ...structuredClone(item),
        id: unique(item.id),
        injection: ctxFrag.injection ? { ...ctxFrag.injection } : null,
        locked: item.locked || !ctxBlock.enabled,
      }));
      const ordered = orderedPresetFragments(normalized.layers.flatMap((block) => block.fragments));
      const at = ordered.findIndex((item) => item.id === ctxFrag.id) + 1;
      ordered.splice(at, 0, ...clones);
      const positions = new Map(ordered.map((item, index) => [item.id, index]));
      normalized = {
        ...normalized,
        turn_guidance_initialized: true,
        layers: normalized.layers.map((block) => {
          const fragments = block.id === ctxBlock.id ? [...block.fragments, ...clones] : block.fragments;
          return { ...block, fragments: fragments.map((item) => ({ ...item, order: positions.get(item.id)! })) };
        }),
      };
    }
  }
  if (normalized.reply_instruction_initialized || !defaults) return normalized;
  const template = defaults.layers.find((block) => block.fragments.some((layer) => layer.fill_field === "reply_instruction"));
  if (!template) return normalized;
  // Upgrade a restored pre-feature draft without discarding its unsaved edits.
  const guide = structuredClone(template.fragments.find((layer) => layer.fill_field === "reply_instruction")!);
  const used = new Set(normalized.layers.flatMap((block) => [block.id, ...block.fragments.map((layer) => layer.id)]));
  const unique = (candidate: string) => { while (used.has(candidate)) candidate += "_"; used.add(candidate); return candidate; };
  guide.id = unique(guide.id);
  const target = normalized.layers.find((block) => block.id === template.id)
    ?? [...normalized.layers].reverse().find((block) => block.enabled) ?? normalized.layers.at(-1);
  if (!target) return normalized;
  guide.collapse ??= template.collapse;
  guide.locked ||= !target.enabled;
  normalized = appendToPresetBlock(normalized, target.id, guide);
  normalized.reply_instruction_initialized = true;
  return normalized;
}

export function orderedPresetFragments(fragments: SpecFragment[]): SpecFragment[] {
  return [...fragments].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function orderedPresetLayers(layers: SpecLayer[]): SpecLayer[] {
  const phases: Record<string, number> = { start: 0, pre_history: 1, ordered: 2, post_history: 3, end: 4, depth: 5 };
  const phase = (layer: SpecLayer) => phases[layer.injection.mode === "anchor" ? layer.injection.anchor : layer.injection.mode] ?? 2;
  const order = (layer: SpecLayer) => Math.min(...layer.fragments.map((fragment) => fragment.order));
  return [...layers].sort((a, b) => (a.display_order ?? Infinity) - (b.display_order ?? Infinity)
    || phase(a) - phase(b) || order(a) - order(b));
}

function appendToPresetBlock(spec: Spec, targetId: string, fragment: SpecFragment): Spec {
  const blocks = orderedPresetLayers(spec.layers);
  const preceding = blocks.slice(0, blocks.findIndex((block) => block.id === targetId) + 1)
    .flatMap((block) => orderedPresetFragments(block.fragments)).filter((item) => item.id !== fragment.id);
  const ordered = orderedPresetFragments(spec.layers.flatMap((block) => block.fragments).filter((item) => item.id !== fragment.id));
  const previous = preceding.at(-1);
  ordered.splice(previous ? ordered.findIndex((item) => item.id === previous.id) + 1 : 0, 0, fragment);
  const positions = new Map(ordered.map((item, index) => [item.id, index]));
  return { ...spec, layers: spec.layers.map((block) => {
    const fragments = block.fragments.filter((item) => item.id !== fragment.id);
    if (block.id === targetId) fragments.push(fragment);
    return { ...block, fragments: fragments.map((item) => ({ ...item, order: positions.get(item.id)! })) };
  }) };
}

export function movePresetBlock(spec: Spec, fromId: string, toId: string): Spec {
  const layers = orderedPresetLayers(structuredClone(spec.layers));
  const from = layers.findIndex((layer) => layer.id === fromId);
  const to = layers.findIndex((layer) => layer.id === toId);
  if (from < 0 || to < 0 || from === to) return spec;
  const [moved] = layers.splice(from, 1);
  layers.splice(to, 0, moved);
  let order = 0;
  for (const [index, layer] of layers.entries()) {
    layer.display_order = index;
    layer.fragments.sort((a, b) => a.order - b.order);
    for (const fragment of layer.fragments) fragment.order = order++;
  }
  return { ...spec, layers };
}

export function addPresetNode(
  spec: Spec,
  kind: PresetNodeKind,
  name: string,
  field: string,
  targetId: string,
  defaultContent = "",
  frozen?: boolean | null,
): Spec {
  spec = normalizePresetStructure(spec);
  const used = spec.layers.flatMap((layer) => [layer.fill_field, ...layer.fragments.map((fragment) => fragment.fill_field)]);
  if (!name.trim()) throw new Error("请填写名称");
  if (field && used.includes(field)) throw new Error("此填充字段已绑定其他位置");
  if (kind === "block" && field) throw new Error("块只收纳层，请在层上选择填充字段");
  const layers = orderedPresetLayers(structuredClone(spec.layers));
  const ordered = layers.flatMap((layer) => layer.fragments).sort((a, b) => a.order - b.order);
  const target = layers.find((layer) => layer.id === targetId);
  if (kind === "layer" && !target) throw new Error("请先创建并选择所属块");
  const preceding = target ? layers.slice(0, layers.indexOf(target) + 1).flatMap((block) => block.fragments) : ordered;
  const order = preceding.length ? Math.max(...preceding.map((fragment) => fragment.order)) + 1 : 0;
  if (kind === "layer") for (const fragment of ordered) if (fragment.order >= order) fragment.order++;
  const defaultFrozen = !UNFROZEN_FIELDS.has(field);
  const fragment: SpecFragment = { id: `frag_${randomUuid()}`, name: name.trim(), role: field === "turn_direction" || field === "reply_revision" ? "user" : "system", content: defaultContent,
    enabled: true, locked: false, order, tags: [], fill_field: field,
    injection: null, collapse: "never",
    ...(typeof frozen === "boolean" && frozen !== defaultFrozen ? { frozen } : {}) };
  if (kind === "layer") target!.fragments.push(fragment);
  else {
    const layer: SpecLayer = { id: `layer_${randomUuid()}`, name: name.trim(), enabled: true,
      injection: target ? { ...target.injection } : { mode: "ordered", anchor: "", depth: 0 }, collapse: "never", tags: [], fragments: [] };
    layers.splice(target ? layers.indexOf(target) + 1 : layers.length, 0, layer);
  }
  layers.forEach((block, index) => { block.display_order = index; });
  return {
    ...spec,
    layers,
    ...(field === "reply_instruction" ? { reply_instruction_initialized: true } : {}),
    ...(field === "turn_direction" || field === "reply_revision" ? { turn_guidance_initialized: true } : {}),
  };
}

export function removePresetNode(spec: Spec, kind: PresetNodeKind, id: string): Spec {
  spec = normalizePresetStructure(spec);
  return { ...spec, layers: kind === "block" ? spec.layers.filter((layer) => layer.id !== id)
    : spec.layers.map((layer) => ({ ...layer, fragments: layer.fragments.filter((fragment) => fragment.id !== id) })) };
}

export function transferPresetLayer(spec: Spec, id: string, targetId: string): Spec {
  spec = normalizePresetStructure(spec);
  const source = spec.layers.find((block) => block.fragments.some((layer) => layer.id === id));
  const target = spec.layers.find((block) => block.id === targetId);
  if (!source || !target || source.id === target.id) return spec;
  const layer = source.fragments.find((item) => item.id === id)!;
  const moved = { ...layer, injection: layer.injection ? { ...layer.injection } : null, collapse: layer.collapse ?? source.collapse };
  return appendToPresetBlock({ ...spec, layers: orderedPresetLayers(spec.layers).map((block, display_order) => ({ ...block, display_order })) }, targetId, moved);
}

export function movePresetFragment(spec: Spec, id: string, direction: -1 | 1): Spec {
  const layer = spec.layers.find((item) => item.fragments.some((fragment) => fragment.id === id));
  if (!layer) return spec;
  const ordered = orderedPresetFragments(layer.fragments);
  const index = ordered.findIndex((fragment) => fragment.id === id);
  const other = ordered[index + direction];
  return other ? reorderPresetFragment(spec, id, other.id) : spec;
}

export function reorderPresetFragment(spec: Spec, fromId: string, toId: string): Spec {
  if (fromId === toId) return spec;
  const layer = spec.layers.find((item) => item.fragments.some((fragment) => fragment.id === fromId));
  if (!layer) return spec;
  const ordered = orderedPresetFragments(layer.fragments);
  const from = ordered.findIndex((fragment) => fragment.id === fromId);
  const to = ordered.findIndex((fragment) => fragment.id === toId);
  if (to < 0) return spec;

  // Legacy duplicate orders cannot express a move. Normalize without changing
  // other content's relative order, including content interleaved across containers.
  const duplicateOrders = new Set(ordered.map((fragment) => fragment.order)).size !== ordered.length;
  const normalized = new Map(duplicateOrders
    ? orderedPresetFragments(spec.layers.flatMap((item) => item.fragments)).map((fragment, index) => [fragment.id, index])
    : []);
  const slots = ordered.map((fragment) => normalized.get(fragment.id) ?? fragment.order);
  const [moved] = ordered.splice(from, 1);
  ordered.splice(to, 0, moved);
  const positions = new Map(ordered.map((fragment, index) => [fragment.id, slots[index]]));
  return { ...spec, layers: spec.layers.map((item) => ({ ...item, fragments: item.fragments.map((fragment) => ({
    ...fragment, order: positions.get(fragment.id) ?? normalized.get(fragment.id) ?? fragment.order,
  })) })) };
}
