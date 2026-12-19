import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { indexChatMessages } from "../src/lib/chatMessages.ts";
import { estimatedBodyHeight, materializeMessageBody, observeMessageBody } from "../src/lib/deferredMessageBody.ts";
import { EMPTY_TURN } from "../src/stores/stream.ts";

const require = createRequire(import.meta.url);
function load(path, dependencies) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)((name) => dependencies[name] ?? require(name), mod, mod.exports);
  return mod.exports;
}
const messages = Array.from({ length: 200 }, (_, index) => [
  { id: `u${index}`, role: "user", seq: index * 3 + 1, content: `Question ${index}`, meta: {} },
  { id: `a${index}`, role: "assistant", seq: index * 3 + 2, reply_to_id: `u${index}`, content: "Long answer ".repeat(400), meta: {} },
  { id: `b${index}`, role: "assistant", seq: index * 3 + 3, reply_to_id: `u${index}`, content: "Alternative answer", meta: {} },
]).flat();

test("one-pass grouping retains every version and only marks three recent replies for immediate rich text rendering", () => {
  let visits = 0;
  const counted = messages.map((message) => new Proxy(message, { get(target, key) { visits++; return target[key]; } }));
  const indexed = indexChatMessages(counted);
  assert.ok(visits < messages.length * 20);
  assert.equal(indexed.visible.length, 400);
  assert.deepEqual(indexed.visible.slice(0, 4).map((message) => message.id), ["u0", "a0", "u1", "a1"]);
  assert.equal(indexed.replies.size, 200);
  assert.deepEqual(indexed.replies.get("u100").map((message) => message.id), ["a100", "b100"]);
  assert.equal(indexed.byId.get("b100").content, "Alternative answer");
  assert.equal(indexed.lastSeq, 600);
  assert.deepEqual([...indexed.eager], ["a197", "a198", "a199"]);
  assert.equal(messages.length, 600);
});

test("a large initial chat mounts only recent Markdown bodies, without discarding navigation anchors or content data", () => {
  let rendered = 0;
  const { DeferredMessageBody } = load("../src/components/DeferredMessageBody.tsx", {
    react: { ...React, useLayoutEffect() {} }, "../lib/deferredMessageBody": { estimatedBodyHeight, observeMessageBody() {} },
  });
  const indexed = indexChatMessages(messages);
  function RichBody({ text }) { rendered++; return React.createElement("pre", null, text); }
  const html = renderToStaticMarkup(React.createElement("main", null, indexed.visible.map((message) => React.createElement("article", { key: message.id, "data-message-id": message.id },
    message.role === "user" ? message.content : React.createElement(DeferredMessageBody, { text: message.content, eager: indexed.eager.has(message.id) }, React.createElement(RichBody, { text: message.content }))))));
  assert.equal(rendered, 3);
  assert.equal((html.match(/data-deferred-body="placeholder"/g) || []).length, 197);
  assert.equal((html.match(/data-message-id=/g) || []).length, 400);
  assert.equal(indexed.replies.get("u0")[0].content, messages[1].content);
});

test("all deferred bodies in a viewport share one observer and release it when the view closes", () => {
  const original = globalThis.IntersectionObserver;
  const instances = [];
  globalThis.IntersectionObserver = class {
    constructor(callback, options) { this.callback = callback; this.options = options; this.targets = new Set(); instances.push(this); }
    observe(element) { this.targets.add(element); }
    unobserve(element) { this.targets.delete(element); }
    disconnect() { this.disconnected = true; }
  };
  try {
    const chat = {}, document = {};
    const first = { closest: () => chat }, second = { closest: () => chat }, third = { closest: () => document };
    const events = [];
    const stop1 = observeMessageBody(first, (near) => events.push([1, near]));
    const stop2 = observeMessageBody(second, (near) => events.push([2, near]));
    const stop3 = observeMessageBody(third, (near) => events.push([3, near]));
    assert.equal(instances.length, 2);
    assert.deepEqual(instances[0].options, { root: chat, rootMargin: "800px 0px" });
    instances[0].callback([{ target: first, isIntersecting: true }, { target: second, isIntersecting: false }]);
    assert.deepEqual(events, [[1, true], [2, false]]);
    stop1(); assert.equal(instances[0].targets.size, 1);
    stop2(); stop3(); assert.ok(instances.every((instance) => instance.disconnected));
    const stop4 = observeMessageBody(first, () => {});
    assert.equal(instances.length, 3);
    stop4();
    globalThis.IntersectionObserver = undefined;
    let available = false;
    observeMessageBody(first, (near) => { available = near; })();
    assert.equal(available, true);
  } finally { globalThis.IntersectionObserver = original; }
});

test("head/tail navigation materializes message bodies before measurements, and placeholders adapt to mobile width", () => {
  const dispatched = [];
  materializeMessageBody({ querySelectorAll: () => [{ dispatchEvent: (event) => dispatched.push(event.type) }] });
  assert.deepEqual(dispatched, ["reveal-message-body"]);
  const text = "Large body ".repeat(600);
  assert.ok(estimatedBodyHeight(text, 280) > estimatedBodyHeight(text, 700));
  assert.ok(estimatedBodyHeight("", 0) >= 48);
});

test("offscreen unmount keeps measured height and expanded details, focus keeps text mounted, and explicit navigation reveals it", () => {
  let cursor = 0, nearCallback;
  const slots = [], pending = [], effects = new Map();
  const react = { ...React,
    useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }]; },
    useRef(value) { const index = cursor++; return slots[index] ??= { current: value }; },
    useLayoutEffect(effect, deps) { const index = cursor++; const previous = effects.get(index);
      if (!previous || deps.some((value, i) => value !== previous.deps[i])) pending.push(() => {
        previous?.cleanup?.(); effects.set(index, { deps, cleanup: effect() });
      }); },
  };
  const observers = [];
  const original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {} disconnect() { this.disconnected = true; }
  };
  const listeners = new Map();
  let detail = { open: true }, unsubscribed = false;
  const body = { getBoundingClientRect: () => ({ height: 1700 }), querySelectorAll: () => [detail] };
  const shell = { clientWidth: 300, contains: () => false, addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name) };
  const { DeferredMessageBody } = load("../src/components/DeferredMessageBody.tsx", {
    react, "react-dom": { flushSync: (fn) => fn() },
    "../lib/deferredMessageBody": { estimatedBodyHeight, observeMessageBody: (_element, callback) => { nearCallback = callback; return () => { unsubscribed = true; }; } },
  });
  const render = () => {
    cursor = 0;
    const tree = DeferredMessageBody.type({ text: "Large text ".repeat(200), children: React.createElement("p", null, "BODY") });
    tree.ref.current = shell;
    if (tree.props.children.ref) tree.props.children.ref.current = body;
    while (pending.length) pending.shift()();
    return tree;
  };
  try {
    assert.equal(render().props["data-deferred-body"], "placeholder");
    nearCallback(true);
    assert.equal(render().props["data-deferred-body"], "rendered");
    nearCallback(false);
    let tree = render();
    assert.equal(tree.props["data-deferred-body"], "placeholder");
    assert.equal(tree.props.children.props.style.height, 1700);
    detail = { open: false };
    listeners.get("reveal-message-body")();
    tree = render();
    assert.equal(tree.props["data-deferred-body"], "rendered");
    assert.equal(detail.open, true);
    tree.props.onFocusCapture(); render();
    nearCallback(false);
    assert.equal(render().props["data-deferred-body"], "rendered");
    render().props.onBlurCapture({ currentTarget: shell, relatedTarget: null });
    assert.equal(render().props["data-deferred-body"], "placeholder");
    shell.clientWidth = 600; observers[0].callback();
    assert.equal(render().props.children.props.style.height, estimatedBodyHeight("Large text ".repeat(200), 600));
  } finally {
    for (const effect of effects.values()) effect.cleanup?.();
    globalThis.ResizeObserver = original;
  }
  assert.ok(unsubscribed);
  assert.equal(listeners.size, 0);
  assert.ok(observers.every((observer) => observer.disconnected));
});

test("typing in a long chat preserves memoized historical reply props and skips repeated grouping", () => {
  let cursor = 0, grouping = 0;
  const slots = [], components = {};
  const memo = (fn, deps) => {
    const index = cursor++;
    if (!slots[index] || deps.some((value, i) => value !== slots[index].deps[i])) slots[index] = { value: fn(), deps };
    return slots[index].value;
  };
  const react = { ...React, useMemo: memo, useCallback: (fn, deps) => memo(() => fn, deps), useEffect() {}, useLayoutEffect() {},
    useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }]; },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
  };
  const client = { invalidateQueries() {} };
  const providers = { items: [{ id: "p", enabled: true, models: ["test"] }] };
  const session = { id: "s", provider_id: "p", model: "test" };
  const cachedMessages = { items: messages }, runs = { items: [] };
  const navigation = { jump() {}, resume() {}, currentId: "", highlightedId: "", isPinned: () => false };
  const mutation = { mutate() {}, reset() {}, isPending: false };
  const dependencies = {
    react,
    "react-router-dom": { useParams: () => ({ sessionId: "s" }), Link: () => null },
    "@tanstack/react-query": { useQueryClient: () => client, useIsMutating: () => 0, useMutation: () => mutation,
      useQuery: ({ queryKey }) => ({ data: queryKey[0] === "messages" ? cachedMessages : queryKey[0] === "session" ? session
        : queryKey[0] === "providers" ? providers : queryKey[0] === "runs" ? runs : undefined }),
    },
    "../stores/stream": { EMPTY_TURN, useStreamStore: (fn) => fn({ turns: {} }) },
    "../lib/api": { api: {} },
    "../lib/chatTurn": { activeRun: () => false, hasPendingRun: () => false, runChatTurn() {} },
    "../lib/drafts": { readTextDraft: () => "", writeTextDraft() {} },
    "../lib/guidanceSnippets": { appendGuidanceSnippet: (a, b) => `${a}\n${b}` },
    "../lib/regeneration": { regenerationView: () => undefined },
    "../lib/useMessageNavigation": { useMessageNavigation: () => navigation },
    "../lib/useSessionCopy": { useSessionCopy: () => mutation },
    "../lib/useMessageDeletion": { useMessageDeletion: () => mutation },
    "../lib/chatMessages": { indexChatMessages: (items) => { grouping++; return indexChatMessages(items); } },
  };
  for (const name of ["Dialog", "DeleteMessageDialog", "DocumentMessageEditor", "GuidanceSnippetBar", "SessionReplaceDialog", "Select", "MessageVersions", "MessageStats", "MessageNavigation", "LongMessageNavigation",
    "ContextPanel", "DocumentProgress", "StreamingReply", "RunTimeline", "ConversationDocument", "Inspector", "FrozenPreset", "Markdown"]) {
    const exports = {};
    for (const key of name === "RunTimeline" ? ["RunTimeline", "TurnActivity"] : name === "Markdown" ? ["CopyButton", "Markdown"] : [name]) {
      components[key] = exports[key] = function Stub() {};
    }
    dependencies[`../components/${name}`] = exports;
  }
  const { default: Chat } = load("../src/routes/Chat.tsx", dependencies);
  const nodes = (node) => React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(nodes)] : [];
  const render = () => { cursor = 0; return nodes(Chat()); };
  const before = render();
  const replies = before.filter((node) => node.type === components.MessageVersions);
  assert.equal(replies.length, 200);
  before.find((node) => node.type === "textarea").props.onChange({ target: { value: "Typing a new draft" } });
  const after = render().filter((node) => node.type === components.MessageVersions);
  assert.equal(grouping, 1);
  for (let index = 0; index < replies.length; index++) {
    for (const key of Object.keys(replies[index].props)) {
      assert.equal(after[index].props[key], replies[index].props[key], `stable reply ${index} prop ${key}`);
    }
  }
});
