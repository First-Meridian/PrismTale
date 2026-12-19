import assert from "node:assert/strict";
import { test } from "node:test";
import { readDraft, writeDraft, savedDraft, clearDraft } from "../src/lib/drafts.ts";

function storage() {
  const data = new Map();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) };
}
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();

test("drafts persist beyond component lifetime and migrate from session storage", () => {
  sessionStorage.setItem("preset", '{"text":"old"}');
  assert.deepEqual(readDraft("preset"), { text: "old" });
  assert.equal(writeDraft("preset", { text: "new" }), null);
  assert.equal(sessionStorage.getItem("preset"), null);
  assert.deepEqual(readDraft("preset"), { text: "new" });
  clearDraft("preset");
  assert.equal(readDraft("preset"), undefined);
});

test("save completion never overwrites changes typed after submission", () => {
  const submitted = { text: "submitted" };
  const current = { text: "typed while saving" };
  assert.deepEqual(savedDraft(current, submitted, submitted), { value: current, dirty: true });
  assert.deepEqual(savedDraft(submitted, submitted, { text: "normalized" }), { value: { text: "normalized" }, dirty: false });
});

test("storage quota failure is explicit and corrupt drafts fall back", () => {
  localStorage.setItem("broken", "not json");
  assert.equal(readDraft("broken"), undefined);
  const original = localStorage.setItem;
  localStorage.setItem = () => { throw new Error("quota"); };
  assert.ok(writeDraft("new", {}).includes("失败"));
  localStorage.setItem = original;
});
