import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import * as messageContent from "../src/lib/messageContent.ts";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/components/Markdown.tsx", import.meta.url), "utf8");
const code = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const mod = { exports: {} };
new Function("require", "module", "exports", code)(
  (name) => name === "../lib/messageContent" ? messageContent : require(name), mod, mod.exports,
);
const { Markdown } = mod.exports;
function nodes(node) {
  if (!React.isValidElement(node)) return [];
  return [node, ...React.Children.toArray(node.props.children).flatMap(nodes)];
}
const first = "1. \u3010Go\u3011 Walk forward.";
const second = "2. \u3010Wait\u3011 Stay here.\nWatch the door.";
const text = `Before **bold**.<pose>Hidden *state*.</pose><choices>\n${first}\n${second}\n</choices>After.`;

test("rendered pose is collapsed, choices are separate buttons and markdown still renders", () => {
  const html = renderToStaticMarkup(React.createElement(Markdown, { text, onChoice() {} }));
  assert.match(html, /<details class="message-pose"><summary>/);
  assert.doesNotMatch(html, /<details[^>]*\bopen\b/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /Hidden <em>state<\/em>/);
  assert.equal((html.match(/class="message-choice"/g) || []).length, 2);
  assert.doesNotMatch(html, /&lt;\/?(?:pose|choices)&gt;/);
  assert.match(html, /After\./);
});

test("each click offers its complete row and only the body after the label for the choice dialog", () => {
  const choices = [];
  const buttons = nodes(Markdown.type({ text, onChoice: (...value) => choices.push(value) })).filter((node) => node.type === "button");
  for (const button of buttons) {
    assert.equal(button.props.type, "button");
    assert.equal(button.props["aria-haspopup"], "dialog");
    assert.equal(button.props.disabled, false);
    button.props.onClick();
  }
  assert.deepEqual(choices, [[first, "Walk forward."], [second, "Stay here.\nWatch the door."]]);
});

test("busy, streaming, incomplete and read-only choices cannot submit", () => {
  for (const overrides of [{ choicesDisabled: true }, { streaming: true }, { text: `<choices>${first}` }, { onChoice: undefined }]) {
    let count = 0;
    const tree = Markdown.type({ text, onChoice: () => count++, ...overrides });
    const buttons = nodes(tree).filter((node) => node.type === "button");
    assert.ok(buttons.length > 0);
    for (const button of buttons) {
      assert.equal(button.props.disabled, true);
      button.props.onClick();
    }
    assert.equal(count, 0);
  }
});
