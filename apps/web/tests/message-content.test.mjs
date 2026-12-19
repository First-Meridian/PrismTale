import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPostprocessRules, parseChoices, splitMessageContent, stripAssistantUiTags } from "../src/lib/messageContent.ts";

test("tagged sections preserve surrounding markdown and repeated section order", () => {
  const text = "Before **bold**.<pose>Hidden pose</pose>Between<choices>1. \u3010Go\u3011 Walk.</choices>After<pose>Second pose</pose>";
  const parts = splitMessageContent(text);
  assert.deepEqual(parts.map(({ kind, text, closed }) => ({ kind, text, closed })), [
    { kind: "markdown", text: "Before **bold**.", closed: true },
    { kind: "pose", text: "Hidden pose", closed: true },
    { kind: "markdown", text: "Between", closed: true },
    { kind: "choices", text: "1. \u3010Go\u3011 Walk.", closed: true },
    { kind: "markdown", text: "After", closed: true },
    { kind: "pose", text: "Second pose", closed: true },
  ]);
});

test("choice rows retain their complete text, numbering, brackets and continuation lines", () => {
  const result = parseChoices("Pick one:\r\n  1. \u3010Go\u3011 Walk.\r\nContinue walking.\r\n\r\n10. \u3010Wait\u3011 Stay here.");
  assert.equal(result.leadingText, "Pick one:");
  assert.deepEqual(result.choices, [
    { number: "1", label: "Go", description: "Walk.\r\nContinue walking.", text: "1. \u3010Go\u3011 Walk.\r\nContinue walking." },
    { number: "10", label: "Wait", description: "Stay here.", text: "10. \u3010Wait\u3011 Stay here." },
  ]);
  assert.deepEqual(parseChoices("1. Missing brackets\n2. [Wrong brackets] Text"), {
    leadingText: "1. Missing brackets\n2. [Wrong brackets] Text", choices: [],
  });
});

test("pose stays separate at every stream boundary and choices close only when complete", () => {
  const text = "Intro<pose>private state</pose><choices>1. \u3010Go\u3011 Walk.</choices>";
  for (let end = 1; end <= text.length; end++) {
    const parts = splitMessageContent(text.slice(0, end), true);
    assert.equal(parts.filter((part) => part.kind === "markdown").map((part) => part.text).join(""), "Intro".slice(0, end));
    const choices = parts.find((part) => part.kind === "choices");
    if (choices) assert.equal(choices.closed, end === text.length);
  }
  assert.equal(splitMessageContent("<pose>unfinished")[0].closed, false);
  assert.equal(splitMessageContent("<choices>1. \u3010Go\u3011 Walk.")[0].closed, false);
});

test("inline code, fenced code and escaped tag examples remain ordinary markdown", () => {
  const examples = [
    "`<pose>example</pose>` and ``<choices>example</choices>``",
    "```xml\n<pose>example</pose>\n```",
    "~~~xml\n<choices>example</choices>\n~~~",
    "````xml\n```\n<pose>example</pose>\n````",
    "\\<pose>example\\</pose>",
    "```xml\n<pose>unfinished",
  ];
  for (const text of examples) assert.deepEqual(splitMessageContent(text, true).map((part) => [part.kind, part.text]), [["markdown", text]]);
  const parts = splitMessageContent("```xml\n<pose>example</pose>\n```\n<pose>actual</pose>");
  assert.equal(parts.length, 2);
  assert.equal(parts[1].kind, "pose");
  assert.equal(parts[1].text, "actual");
});

test("stripAssistantUiTags removes pose and choices outside code while preserving markdown spacing and code blocks", () => {
  assert.equal(stripAssistantUiTags("  keep plain text\n"), "  keep plain text\n");
  assert.equal(
    stripAssistantUiTags("<pose>\nOpening pose\n</pose>\n\nFirst paragraph.\n\n<POSE>Mid pose</POSE>\n\nSecond paragraph.\n\n<choices>\n1. \u3010Go\u3011 Walk.\n</choices>"),
    "First paragraph.\n\nSecond paragraph.",
  );
  assert.equal(
    stripAssistantUiTags("Inline `<pose>code</pose>` and \\<choices>escaped\\</choices>\n```xml\n<pose>fenced</pose>\n```\n<pose>hidden</pose>"),
    "Inline `<pose>code</pose>` and \\<choices>escaped\\</choices>\n```xml\n<pose>fenced</pose>\n```",
  );
  assert.equal(stripAssistantUiTags("<pose>only</pose>\n<choices>1. \u3010Go\u3011</choices>"), "");
  assert.equal(stripAssistantUiTags("Body text\n<pose>unfinished"), "Body text");
  assert.equal(
    applyPostprocessRules(
      "Price: 100",
      { rules: [{ id: "r", name: "Price", find: "/(\\d+)/g", replace: "$$$& ($1)", scope: "both", enabled: true }] },
      "display",
    ),
    "Price: $100 (100)",
  );
});
