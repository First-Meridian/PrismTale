import assert from "node:assert/strict";
import { test } from "node:test";
import { addPresetNode, isFragmentFrozen, movePresetFragment, movePresetBlock, normalizePresetStructure, orderedPresetFragments, orderedPresetLayers, removePresetNode, reorderPresetFragment, transferPresetLayer } from "../src/lib/presetStructure.ts";

function base() {
  return { layers: [{ id: "a", name: "A", enabled: true, tags: [], collapse: "never", injection: { mode: "ordered", anchor: "", depth: 0 },
    fragments: [{ id: "a1", name: "a1", content: "keep", order: 0 }, { id: "a2", name: "a2", content: "keep two", order: 2 }] },
  { id: "b", name: "B", enabled: true, tags: [], collapse: "never", injection: { mode: "anchor", anchor: "end", depth: 0 },
    fragments: [{ id: "b1", name: "b1", content: "tail", order: 3 }] }] };
}

test("a block holds independent character, world and style layers and never binds a field itself", () => {
  const original = base();
  let changed = addPresetNode(original, "block", " Materials ", "", "a");
  const container = changed.layers[1];
  assert.equal(container.name, "Materials");
  assert.equal(container.fill_field, undefined);
  assert.deepEqual(container.fragments, []);
  for (const field of ["character_profiles", "world_background", "writing_style"]) {
    changed = addPresetNode(changed, "layer", field, field, container.id);
  }
  assert.deepEqual(changed.layers[1].fragments.map((layer) => layer.fill_field), ["character_profiles", "world_background", "writing_style"]);
  assert.ok(changed.layers[1].fragments.every((layer) => layer.content === "" && layer.collapse === "never"));
  assert.deepEqual(original, base());
  assert.throws(() => addPresetNode(changed, "layer", "duplicate", "character_profiles", "a"), /已绑定/);
  assert.throws(() => addPresetNode(original, "block", "invalid", "user_profile", "a"), /块只收纳层/);
});

test("manual blocks can be added, reordered and removed without changing sibling IDs or text", () => {
  const added = addPresetNode(base(), "layer", "new", "", "a");
  const id = added.layers[0].fragments.at(-1).id;
  const moved = movePresetFragment(added, id, -1);
  assert.equal(moved.layers[0].fragments.find((fragment) => fragment.id === id).order, 2);
  assert.equal(moved.layers[0].fragments.find((fragment) => fragment.id === "a2").order, 3);
  assert.equal(moved.layers[0].fragments[0].content, "keep");
  assert.equal(removePresetNode(moved, "layer", id).layers[0].fragments.length, 2);
  assert.equal(removePresetNode(moved, "block", "a").layers[0].id, "b");
});

test("empty blocks can be created, sorted and retained when their last layer is removed", () => {
  const block = addPresetNode({ layers: [] }, "block", "Identity", "", "");
  assert.equal(block.layers[0].fragments.length, 0);
  const added = addPresetNode(block, "layer", "User", "user_profile", block.layers[0].id);
  assert.equal(added.layers[0].fragments[0].order, 0);
  assert.equal(removePresetNode(added, "layer", added.layers[0].fragments[0].id).layers[0].fragments.length, 0);
  const two = addPresetNode(block, "block", "Second", "", block.layers[0].id);
  const moved = movePresetBlock(two, two.layers[1].id, two.layers[0].id);
  assert.deepEqual(orderedPresetLayers(JSON.parse(JSON.stringify(moved)).layers).map((item) => item.name), ["Second", "Identity"]);
});

test("moving a block preserves layer insertion settings and keeps the context field unique", () => {
  const original = addPresetNode(base(), "layer", "Context", "conversation_context", "a");
  const moved = movePresetBlock(original, "a", "b");
  assert.equal(moved.layers.at(-1).id, "a");
  const context = moved.layers.at(-1).fragments.find((item) => item.fill_field === "conversation_context");
  assert.equal(context.injection, null);
  assert.equal(context.content, "");
  assert.throws(() => addPresetNode(moved, "layer", "Duplicate", "conversation_context", "b"), /已绑定/);
});

test("structure shows history-position context before post-history layers even with old duplicate orders", () => {
  const spec = base();
  spec.layers[1].injection = { mode: "anchor", anchor: "post_history", depth: 0 };
  spec.layers[1].fragments[0].order = 0;
  const added = addPresetNode(spec, "block", "Context", "", "a");
  const ordered = orderedPresetLayers(added.layers);
  assert.deepEqual(ordered.map((layer) => layer.name), ["A", "Context", "B"]);
});

test("a block can move several positions while keeping interleaved layers and dynamic fields intact", () => {
  const original = base();
  original.layers[0].fragments.push({ id: "context", name: "Context", content: "", order: 5, fill_field: "conversation_context" });
  const before = structuredClone(original);
  const moved = reorderPresetFragment(original, "context", "a1");
  const restored = JSON.parse(JSON.stringify(moved));
  assert.deepEqual(orderedPresetFragments(restored.layers[0].fragments).map((fragment) => fragment.id), ["context", "a1", "a2"]);
  assert.deepEqual(orderedPresetFragments(restored.layers.flatMap((layer) => layer.fragments)).map((fragment) => fragment.id), ["context", "a1", "b1", "a2"]);
  assert.deepEqual(restored.layers[1], before.layers[1]);
  assert.equal(restored.layers[0].fragments.find((fragment) => fragment.id === "context").fill_field, "conversation_context");
  assert.deepEqual(reorderPresetFragment(moved, "context", "a2"), before);
  assert.deepEqual(original, before);
});

test("legacy duplicate orders become sortable and use the same ordering for drag and arrow controls", () => {
  const original = base();
  original.layers[0].fragments = [
    { id: "c", name: "C", content: "third", order: 0 },
    { id: "a", name: "A", content: "first", order: 0 },
    { id: "b", name: "B", content: "second", order: 0 },
  ];
  const moved = reorderPresetFragment(original, "a", "c");
  assert.deepEqual(orderedPresetFragments(moved.layers[0].fragments).map((fragment) => fragment.id), ["b", "c", "a"]);
  assert.equal(new Set(moved.layers[0].fragments.map((fragment) => fragment.order)).size, 3);
  assert.deepEqual(movePresetFragment(original, "a", 1), reorderPresetFragment(original, "a", "b"));
  assert.equal(original.layers[0].fragments.every((fragment) => fragment.order === 0), true);
});

test("a block drop outside its layer does not move it or alter layer bindings", () => {
  const spec = base();
  spec.layers[1].fill_field = "world_background";
  for (const [from, to] of [["a1", "b1"], ["a1", "missing"], ["missing", "a1"], ["a1", "a1"]]) {
    assert.equal(reorderPresetFragment(spec, from, to), spec);
  }
});

test("legacy container binding moves onto its content layer and regrouping follows the destination", () => {
  const original = base();
  original.layers[1].fill_field = "world_background";
  const normalized = normalizePresetStructure(original);
  assert.equal(normalized.layers[1].fill_field, undefined);
  assert.equal(normalized.layers[1].fragments[0].fill_field, "world_background");
  const moved = transferPresetLayer(normalized, "b1", "a");
  assert.equal(moved.layers[1].fragments.length, 0);
  const world = moved.layers[0].fragments.find((item) => item.id === "b1");
  assert.equal(world.content, "tail");
  assert.equal(world.fill_field, "world_background");
  assert.equal(world.injection, null);
  assert.equal(world.collapse, "never");
  assert.equal(world.order, 2);
  assert.equal(original.layers[1].fill_field, "world_background");
});

test("reply instructions start with editable content and deleting them preserves initialization", () => {
  const spec = addPresetNode(base(), "layer", "Reply guide", "reply_instruction", "a", "Submit once via submit_reply.");
  const guide = spec.layers[0].fragments.at(-1);
  assert.equal(guide.content, "Submit once via submit_reply.");
  assert.equal(guide.role, "system");
  assert.equal(spec.reply_instruction_initialized, true);
  const moved = transferPresetLayer(spec, guide.id, "b");
  assert.equal(moved.layers[1].fragments.find((item) => item.id === guide.id).content, guide.content);
  const removed = removePresetNode(moved, "layer", guide.id);
  assert.equal(removed.reply_instruction_initialized, true);
  assert.ok(removed.layers.flatMap((block) => block.fragments).every((item) => item.fill_field !== "reply_instruction"));
});

test("restoring an old draft exposes the new reply layer without losing edits or reviving a deliberate deletion", () => {
  const original = base();
  original.layers[0].fragments[0].content = "unsaved changes";
  const defaults = addPresetNode(base(), "layer", "Reply guide", "reply_instruction", "b", "DEFAULT_GUIDE");
  const restored = normalizePresetStructure(original, defaults);
  assert.equal(restored.layers[0].fragments[0].content, "unsaved changes");
  assert.equal(restored.reply_instruction_initialized, true);
  assert.equal(restored.layers.length, original.layers.length);
  assert.equal(restored.layers.at(-1).fragments.at(-1).content, "DEFAULT_GUIDE");
  assert.deepEqual(restored.layers.at(-1).fragments.map((layer) => layer.fill_field), [undefined, "reply_instruction"]);
  assert.equal(new Set(restored.layers.map((block) => block.id)).size, restored.layers.length);
  assert.deepEqual(normalizePresetStructure(restored, defaults), restored);
  assert.equal(original.layers.length, 2);
  const removed = removePresetNode(restored, "block", restored.layers.at(-1).id);
  assert.deepEqual(normalizePresetStructure(removed, defaults), removed);
});

test("the previous auto-generated wrapper is removed while its edited guide stays movable", () => {
  const original = base();
  original.layers.push({ id: "reply_instruction_block", name: "回复控制", enabled: false, tags: [], collapse: "never",
    injection: { mode: "depth", anchor: "", depth: 0 }, fragments: [{ id: "reply_instruction", name: "Edited guide",
      role: "user", content: "MY GUIDE", fill_field: "reply_instruction", enabled: true, locked: false, order: 5 }] });
  const normalized = normalizePresetStructure(original);
  assert.equal(normalized.layers.length, 2);
  const guide = normalized.layers[1].fragments.at(-1);
  assert.equal(guide.content, "MY GUIDE");
  assert.equal(guide.role, "user");
  assert.equal(guide.enabled, false);
  assert.equal(guide.injection, null);
  assert.equal(original.layers.length, 3);
  const moved = transferPresetLayer(normalized, guide.id, "a");
  assert.equal(moved.layers[0].fragments.at(-1).content, "MY GUIDE");
  assert.equal(moved.layers[1].fragments.length, 1);
});

test("moving a generated reply guide into core places it there in the global sequence", () => {
  const original = base();
  original.layers.push({ id: "later", name: "Later", enabled: true, tags: [], collapse: "never",
    injection: { mode: "ordered", anchor: "", depth: 0 }, fragments: [
      { id: "context", name: "Context", order: 4, content: "", fill_field: "conversation_context" },
      { id: "reply_instruction", name: "Guide", content: "EDITED GUIDE", order: 5, fill_field: "reply_instruction",
        enabled: true, role: "system", injection: { mode: "depth", anchor: "", depth: 0 } },
    ] });
  const before = structuredClone(original);
  const moved = transferPresetLayer(original, "reply_instruction", "a");
  assert.deepEqual(orderedPresetFragments(moved.layers.flatMap((block) => block.fragments)).map((item) => item.id),
    ["a1", "a2", "reply_instruction", "b1", "context"]);
  const reordered = reorderPresetFragment(moved, "reply_instruction", "a2");
  assert.deepEqual(orderedPresetFragments(reordered.layers[0].fragments).map((item) => item.id), ["a1", "reply_instruction", "a2"]);
  const guide = reordered.layers[0].fragments.find((item) => item.id === "reply_instruction");
  assert.equal(guide.injection, null);
  assert.equal(guide.content, "EDITED GUIDE");
  assert.equal(reordered.reply_instruction_position_version, 1);
  assert.deepEqual(normalizePresetStructure(JSON.parse(JSON.stringify(reordered))), reordered);
  assert.deepEqual(original, before);
});

test("old drafts with a reply guide already reordered inside core lose only the generated tail setting", () => {
  const original = base();
  original.reply_instruction_initialized = true;
  original.layers[0].fragments.push({ id: "reply_instruction", name: "Guide", content: "UNSAVED GUIDE", order: 1,
    fill_field: "reply_instruction", enabled: false, role: "user", injection: { mode: "depth", anchor: "", depth: 0 } });
  const before = structuredClone(original);
  const normalized = normalizePresetStructure(original);
  assert.deepEqual(orderedPresetFragments(normalized.layers[0].fragments).map((item) => item.id), ["a1", "reply_instruction", "a2"]);
  const guide = normalized.layers[0].fragments.find((item) => item.id === "reply_instruction");
  assert.equal(guide.injection, null);
  assert.equal(guide.content, "UNSAVED GUIDE");
  assert.equal(guide.enabled, false);
  assert.equal(guide.role, "user");
  assert.equal(guide.order, 1);
  assert.deepEqual(original, before);
  guide.injection = { mode: "depth", anchor: "", depth: 0 };
  assert.deepEqual(normalizePresetStructure(normalized), normalized);
});

test("moving into an empty block updates global order while keeping explicit positions and other content intact", () => {
  const original = base();
  original.layers[0].display_order = 0;
  original.layers[1].display_order = 2;
  original.layers.splice(1, 0, { id: "empty", name: "Empty", display_order: 1, enabled: true, tags: [], collapse: "never",
    injection: { mode: "ordered", anchor: "", depth: 0 }, fragments: [] });
  original.layers[2].fragments[0].injection = { mode: "depth", anchor: "", depth: 2 };
  const moved = transferPresetLayer(original, "b1", "empty");
  assert.equal(moved.layers[1].fragments[0].order, 2);
  assert.deepEqual(moved.layers[1].fragments[0].injection, { mode: "depth", anchor: "", depth: 2 });
  assert.deepEqual(orderedPresetFragments(moved.layers.flatMap((block) => block.fragments)).map((item) => item.id), ["a1", "a2", "b1"]);
  assert.deepEqual(moved.layers[2].fragments, []);
});

test("guidance layers default to unfrozen user role while manual layers default to frozen and accept overrides", () => {
  let spec = addPresetNode(base(), "layer", "Context", "conversation_context", "a", "");
  spec = addPresetNode(spec, "layer", "本轮回复指导", "turn_direction", "a", "DIR {{guidance}}");
  spec = addPresetNode(spec, "layer", "改稿重写引导", "reply_revision", "a", "REV {{draft}} {{guidance}}", true);
  spec = addPresetNode(spec, "layer", "可热更新规则", "", "b", "RULE", false);
  const byField = (field) => spec.layers.flatMap((b) => b.fragments).find((f) => f.fill_field === field);
  assert.equal(spec.turn_guidance_initialized, true);
  assert.equal(byField("turn_direction").role, "user");
  assert.equal(isFragmentFrozen(byField("turn_direction")), false);
  assert.equal(isFragmentFrozen(byField("reply_revision")), true);
  assert.equal(isFragmentFrozen(spec.layers[0].fragments[0]), true);
  assert.equal(isFragmentFrozen(spec.layers[1].fragments.at(-1)), false);
});
