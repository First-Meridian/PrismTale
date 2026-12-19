import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import ts from "typescript";
import * as navigation from "../src/lib/messageNavigation.ts";
import * as longNavigation from "../src/lib/longMessageNavigation.ts";

const require = createRequire(import.meta.url);
function load(path, dependencies) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)((name) => dependencies[name] ?? require(name), mod, mod.exports);
  return mod.exports;
}
function nodes(node) {
  return React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(nodes)] : [];
}
function harness() {
  let cursor = 0;
  const state = [];
  const effects = [];
  const react = { ...React,
    useMemo: (fn) => fn(), useCallback: (fn) => fn,
    useRef: (value) => { const index = cursor++; return state[index] ??= { current: value }; },
    useState: (initial) => {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => { state[index] = value; }];
    },
    useLayoutEffect: (fn) => { effects.push(fn); },
  };
  return { react, effects, render: (fn) => { cursor = 0; effects.length = 0; return fn(); } };
}
const messages = [
  { id: "u1", role: "user", seq: 1, content: "First question", excluded: true },
  { id: "a1", role: "assistant", seq: 2, content: "Do not navigate here" },
  { id: "tool", role: "tool", seq: 3, content: "Tool output" },
  { id: "u2", role: "user", seq: 4, content: `Edited ${"long message ".repeat(30)}NEEDLE`, context_revision: 2 },
  { id: "a2", role: "assistant", seq: 5, content: "Version one", selected: false },
  { id: "a3", role: "assistant", seq: 6, content: "Version two", selected: true },
  { id: "u3", role: "user", seq: 7, content: "Last question" },
];

test("navigation uses only persisted user messages, including excluded and edited entries, in send order", () => {
  const entries = navigation.userMessageEntries([...messages].reverse());
  assert.deepEqual(entries.map(({ id, number }) => [id, number]), [["u1", 1], ["u2", 2], ["u3", 3]]);
  assert.equal(entries[0].excluded, true);
  assert.equal(entries[1].edited, true);
  assert.ok(entries[1].text.endsWith("NEEDLE"));
  assert.deepEqual(navigation.userMessageEntries(messages.filter((item) => item.role !== "user")), []);
});

test("previous and next buttons follow user turns and stop at both ends", () => {
  const h = harness();
  const { MessageNavigation } = load("../src/components/MessageNavigation.tsx", { react: h.react, "../lib/messageNavigation": navigation, "./Dialog": { Dialog: () => null } });
  const jumped = [];
  let latest = 0;
  const props = { messages, currentId: "u2", atLatest: false, onJump: (id) => jumped.push(id), onLatest: () => latest++ };
  const render = (patch = {}) => nodes(h.render(() => MessageNavigation({ ...props, ...patch })));
  const button = (tree, label) => tree.find((node) => node.props["aria-label"] === label);
  const middle = render();
  button(middle, "上一条用户消息").props.onClick();
  button(middle, "下一条用户消息").props.onClick();
  button(middle, "回到最新消息").props.onClick();
  assert.deepEqual(jumped, ["u1", "u3"]);
  assert.equal(latest, 1);
  assert.equal(button(render({ currentId: "u1" }), "上一条用户消息").props.disabled, true);
  assert.equal(button(render({ currentId: "u3", atLatest: true }), "下一条用户消息").props.disabled, true);
  assert.equal(button(render({ currentId: "u3", atLatest: true }), "回到最新消息").props.disabled, true);
  assert.deepEqual(render({ messages: [] }), []);
});

test("directory searches full revised text and jumps to the matching message ID", () => {
  const h = harness();
  const { MessageNavigation } = load("../src/components/MessageNavigation.tsx", { react: h.react, "../lib/messageNavigation": navigation, "./Dialog": { Dialog: () => null } });
  const jumped = [];
  const render = () => nodes(h.render(() => MessageNavigation({ messages, currentId: "u1", atLatest: false, onJump: (id) => jumped.push(id), onLatest() {} })));
  render().find((node) => node.props["aria-label"] === "打开用户消息目录").props.onClick();
  let search = render().find((node) => node.props["aria-label"] === "搜索用户消息");
  search.props.onChange({ target: { value: "needle" } });
  const matches = render().filter((node) => node.type === "li");
  assert.equal(matches.length, 1);
  nodes(matches[0]).find((node) => node.type === "button").props.onClick();
  assert.deepEqual(jumped, ["u2"]);
  assert.equal(render().some((node) => node.props["aria-label"] === "搜索用户消息"), false);
});

test("viewport detection stays on a turn while reading its long answer and computes container-relative offsets", () => {
  const anchors = [100, 900, 2100].map((top) => ({ getBoundingClientRect: () => ({ top }) }));
  assert.equal(navigation.messageAtViewport(anchors, 0), 0);
  assert.equal(navigation.messageAtViewport(anchors, 500), 0);
  assert.equal(navigation.messageAtViewport(anchors, 890), 1);
  assert.equal(navigation.messageAtViewport(anchors, 1800), 1);
  assert.equal(navigation.messageAtViewport(anchors, 2200), 2);
  assert.equal(navigation.messageAtViewport([], 0), -1);
  assert.equal(navigation.messageScrollTop({ scrollTop: 500, getBoundingClientRect: () => ({ top: 130 }) }, anchors[1]), 1254);
});

test("jumping pins the requested message through resize and streaming, then manual scrolling or latest releases it", () => {
  const h = harness();
  const frames = new Map();
  let nextFrame = 0, resized, paused = 0;
  const originals = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame, globalThis.ResizeObserver];
  globalThis.requestAnimationFrame = (callback) => { frames.set(++nextFrame, callback); return nextFrame; };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  globalThis.ResizeObserver = class { constructor(callback) { resized = callback; } observe() {} disconnect() {} };
  const flush = () => { for (const [id, callback] of [...frames]) { frames.delete(id); callback(); } };
  const listeners = new Map();
  const container = { scrollTop: 1500, clientHeight: 600, scrollHeight: 3600, firstElementChild: {}, getBoundingClientRect: () => ({ top: 100 }),
    addEventListener: (event, callback) => listeners.set(event, callback), removeEventListener: (event) => listeners.delete(event),
    scrollTo: ({ top }) => { container.scrollTop = top; listeners.get("scroll")?.(); } };
  const anchors = [0, 800, 1600].map((top, index) => ({ dataset: { userMessageId: `u${index + 1}` },
    getBoundingClientRect: () => ({ top: 100 + top - container.scrollTop }) }));
  container.querySelectorAll = () => anchors;
  container.contains = (element) => anchors.includes(element) || element === assistant;
  const assistant = { dataset: { userTurnId: "u2" }, getBoundingClientRect: () => ({ top: 1000 - container.scrollTop, bottom: 2400 - container.scrollTop, height: 1400 }) };
  const ref = { current: container };
  let revealed = 0;
  const { useMessageNavigation } = load("../src/lib/useMessageNavigation.ts", { react: h.react, "./messageNavigation": navigation, "./longMessageNavigation": longNavigation,
    "./deferredMessageBody": { materializeMessageBody: () => { revealed++; } } });
  const render = () => h.render(() => useMessageNavigation(ref, messages, true, () => paused++));
  let cleanup;
  try {
    render(); cleanup = h.effects[0](); flush();
    assert.equal(render().currentId, "u2");
    render().jump("u1"); flush();
    assert.equal(container.scrollTop, 0);
    assert.equal(paused, 1);
    assert.equal(render().currentId, "u1");
    container.scrollTop = 1500; resized(); flush();
    assert.equal(render().currentId, "u1");
    assert.equal(render().isPinned(), true);
    listeners.get("wheel")(); flush();
    assert.equal(render().currentId, "u2");
    assert.equal(render().isPinned(), false);
    render().jump("u3"); render().resume();
    container.scrollTop = 2200; listeners.get("scroll")(); flush();
    assert.equal(render().currentId, "u3");
    assert.equal(render().highlightedId, "");
    render().jump("missing");
    assert.equal(paused, 2);
    render().jumpToEdge(assistant, "top"); flush();
    assert.equal(container.scrollTop, 884);
    assert.equal(render().currentId, "u2");
    assert.equal(render().isPinned(), true);
    container.scrollTop = 2200; resized(); flush();
    assert.equal(render().currentId, "u2");
    render().jumpToEdge(assistant, "bottom"); flush();
    assert.equal(container.scrollTop, 1716);
    assert.equal(render().isPinned(), true);
    assert.equal(paused, 4);
    render().jumpToEdge({ dataset: {} }, "top");
    assert.equal(paused, 4);
    assert.equal(revealed, 2);
  } finally {
    cleanup?.();
    [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame, globalThis.ResizeObserver] = originals;
  }
  assert.equal(listeners.size, 0);
  assert.equal(frames.size, 0);
});
