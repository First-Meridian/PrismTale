import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import ts from "typescript";
import { longMessageAtViewport, messageEdgeScrollTop, observeLongMessages } from "../src/lib/longMessageNavigation.ts";

function layout() {
  const viewport = { scrollTop: 0, clientHeight: 600, scrollHeight: 4000,
    getBoundingClientRect: () => ({ top: 140, bottom: 140 + viewport.clientHeight, height: viewport.clientHeight }) };
  const message = (top, height) => ({ top, height,
    getBoundingClientRect() { return { top: 140 + this.top - viewport.scrollTop, bottom: 140 + this.top + this.height - viewport.scrollTop, height: this.height }; } });
  return { viewport, message };
}

test("only the message at the viewport midpoint gets controls, and only when strictly taller than the viewport", () => {
  const { viewport, message } = layout();
  const short = message(0, 180), long = message(230, 1300), next = message(1580, 150);
  assert.equal(longMessageAtViewport([short], viewport), null);
  assert.equal(longMessageAtViewport([message(0, 600)], viewport), null);
  assert.ok(longMessageAtViewport([message(0, 601)], viewport));
  assert.equal(longMessageAtViewport([short, long, next], viewport), long);
  viewport.scrollTop = 700;
  assert.equal(longMessageAtViewport([short, long, next], viewport), long);
  viewport.scrollTop = 1340;
  assert.equal(longMessageAtViewport([short, long, next], viewport), null);
  viewport.scrollTop = 1250;
  assert.equal(longMessageAtViewport([short, long, next], viewport), null); // Gap between messages.
  viewport.clientHeight = 0;
  assert.equal(longMessageAtViewport([long], viewport), null);
  assert.equal(longMessageAtViewport([], viewport), null);
});

test("top and bottom jumps use the current message bounds and clamp to the scrollable chat area", () => {
  const { viewport, message } = layout();
  const long = message(500, 1500);
  viewport.scrollTop = 1000;
  assert.equal(messageEdgeScrollTop(viewport, long, "top"), 484);
  assert.equal(messageEdgeScrollTop(viewport, long, "bottom"), 1416);
  assert.equal(messageEdgeScrollTop(viewport, message(0, 1000), "top"), 0);
  assert.equal(messageEdgeScrollTop(viewport, message(3000, 1000), "bottom"), 3400);
  viewport.clientHeight = 350;
  assert.equal(messageEdgeScrollTop(viewport, long, "bottom"), 1666);
  long.height += 400;
  assert.equal(messageEdgeScrollTop(viewport, long, "bottom"), 2066);
});

test("observers update after streaming growth, version changes, folds, viewport resize and message removal", () => {
  const { viewport, message } = layout();
  const listeners = new Map(), frames = new Map(), observed = new Set();
  let nextFrame = 0, resized, mutated, resizeDisconnected = false, mutationDisconnected = false;
  const original = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame, globalThis.ResizeObserver, globalThis.MutationObserver];
  globalThis.requestAnimationFrame = (callback) => { frames.set(++nextFrame, callback); return nextFrame; };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  globalThis.ResizeObserver = class {
    constructor(callback) { resized = callback; }
    observe(element) { observed.add(element); }
    unobserve(element) { observed.delete(element); }
    disconnect() { observed.clear(); resizeDisconnected = true; }
  };
  globalThis.MutationObserver = class {
    constructor(callback) { mutated = callback; }
    observe(element, config) { assert.equal(element, column); assert.deepEqual(config, { childList: true }); }
    disconnect() { mutationDisconnected = true; }
  };
  const flush = () => { for (const [id, callback] of [...frames]) { frames.delete(id); callback(); } };
  const first = message(0, 550);
  let messages = [first];
  const column = { querySelectorAll: (selector) => { assert.equal(selector, ":scope > .message"); return messages; } };
  viewport.querySelector = () => column;
  viewport.addEventListener = (event, callback) => listeners.set(event, callback);
  viewport.removeEventListener = (event) => listeners.delete(event);
  const targets = [];
  let cleanup;
  try {
    cleanup = observeLongMessages(viewport, (target) => targets.push(target));
    flush(); assert.equal(targets.at(-1), null);
    assert.ok(observed.has(first) && observed.has(viewport));
    first.height = 1500; resized(); flush();
    assert.equal(targets.at(-1), first);
    viewport.clientHeight = 1600; resized(); flush();
    assert.equal(targets.at(-1), null);
    viewport.clientHeight = 600; resized(); flush();
    assert.equal(targets.at(-1), first);
    first.height = 300; resized(); flush();
    assert.equal(targets.at(-1), null);
    const replacement = message(350, 1200);
    messages = [first, replacement]; mutated(); flush();
    assert.ok(observed.has(replacement));
    viewport.scrollTop = 350; listeners.get("scroll")(); flush();
    assert.equal(targets.at(-1), replacement);
    messages = [first]; mutated(); flush();
    assert.equal(targets.at(-1), null);
    assert.equal(observed.has(replacement), false);
    resized();
  } finally {
    cleanup?.();
    [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame, globalThis.ResizeObserver, globalThis.MutationObserver] = original;
  }
  assert.equal(listeners.size, 0);
  assert.equal(frames.size, 0);
  assert.ok(resizeDisconnected && mutationDisconnected);
});

test("controls render as two accessible buttons and always jump to the measured target", () => {
  const require = createRequire(import.meta.url);
  const source = readFileSync(new URL("../src/components/LongMessageNavigation.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  let current = null;
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)((name) => name === "react" ? {
    useLayoutEffect() {}, useState: () => [current, () => {}],
  } : name === "../lib/longMessageNavigation" ? { observeLongMessages() {} } : require(name), mod, mod.exports);
  const { LongMessageNavigation } = mod.exports;
  const { viewport, message } = layout();
  const first = message(0, 900), second = message(1000, 1400);
  const attached = new Set([first, second]);
  viewport.contains = (element) => attached.has(element);
  const jumps = [];
  const render = () => LongMessageNavigation({ viewport: { current: viewport }, onJump: (...args) => jumps.push(args) });
  assert.equal(render(), null);
  current = first;
  const buttons = React.Children.toArray(render().props.children);
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].props["aria-label"], "跳到当前消息顶部");
  assert.equal(buttons[1].props["aria-label"], "跳到当前消息底部");
  for (const button of buttons) button.props.onClick();
  current = second;
  React.Children.toArray(render().props.children)[1].props.onClick();
  assert.deepEqual(jumps, [[first, "top"], [first, "bottom"], [second, "bottom"]]);
  attached.delete(second);
  React.Children.toArray(render().props.children)[0].props.onClick();
  current = first; first.height = 300;
  React.Children.toArray(render().props.children)[0].props.onClick();
  assert.equal(jumps.length, 3);
});
