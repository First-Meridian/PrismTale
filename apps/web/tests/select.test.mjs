import assert from "node:assert/strict";
import { test } from "node:test";
import { filterSelectOptions, nextEnabledOption, selectMenuPosition } from "../src/components/selectOptions.ts";

test("search finds a model by its full ID or description without changing the original options", () => {
  const options = [{ value: "vendor/model-a", label: "Model A", description: "Fast model" }];
  assert.equal(filterSelectOptions(options, " VENDOR/ ", false).length, 1);
  assert.equal(filterSelectOptions(options, "fast", false).length, 1);
  assert.equal(filterSelectOptions(options, "unknown", false).length, 0);
  assert.deepEqual(options, [{ value: "vendor/model-a", label: "Model A", description: "Fast model" }]);
});

test("custom IDs are trimmed, preserve case, and do not duplicate an existing value", () => {
  const options = [{ value: "custom/MyModel", label: "My model" }];
  assert.equal(filterSelectOptions(options, " custom/MyModel ", true).length, 1);
  assert.equal(filterSelectOptions(options, " new/MyModel ", true)[0].value, "new/MyModel");
  assert.equal(filterSelectOptions(options, " ", true).length, 1);
});

test("keyboard navigation wraps and skips disabled entries including all-disabled lists", () => {
  const options = [{ value: "a", label: "A" }, { value: "b", label: "B", disabled: true }, { value: "c", label: "C" }];
  assert.equal(nextEnabledOption(options, 0, 1), 2);
  assert.equal(nextEnabledOption(options, 0, -1), 2);
  assert.equal(nextEnabledOption(options, 2, 1), 0);
  assert.equal(nextEnabledOption([], -1, 1), -1);
  assert.equal(nextEnabledOption([{ value: "b", label: "B", disabled: true }], 0, 1), -1);
});

test("menu flips above a trigger near the bottom and stays within a phone viewport", () => {
  const result = selectMenuPosition({ left: 300, top: 700, bottom: 736, width: 300 },
    { left: 0, top: 0, width: 390, height: 844 }, 320, 500);
  assert.ok(result.top < 700);
  assert.ok(result.left >= 8);
  assert.ok(result.left + result.width <= 382);
  assert.ok(result.top + result.maxHeight <= 836);
});

test("menu fits a reduced visual viewport when the software keyboard is open", () => {
  const viewport = { left: 0, top: 150, width: 320, height: 300 };
  const result = selectMenuPosition({ left: 12, top: 210, bottom: 246, width: 400 }, viewport, 320, 500);
  assert.equal(result.width, 304);
  assert.ok(result.top >= 158);
  assert.ok(result.top + result.maxHeight <= 442);
});

test("short menus open below the trigger when there is enough space", () => {
  const result = selectMenuPosition({ left: 50, top: 100, bottom: 135, width: 100 },
    { left: 0, top: 0, width: 1000, height: 800 }, 230, 110);
  assert.equal(result.top, 140);
  assert.equal(result.left, 50);
  assert.equal(result.width, 230);
});
