import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import ts from "typescript";
import { indexChatMessages } from "../src/lib/chatMessages.ts";
import * as messageContent from "../src/lib/messageContent.ts";
import { EMPTY_TURN } from "../src/stores/stream.ts";

const require = createRequire(import.meta.url);
function load(path, dependencies) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)((name) => dependencies[name] ?? require(name), mod, mod.exports);
  return mod.exports;
}
const nodes = (node) => React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(nodes)] : [];
const { Markdown } = load("../src/components/Markdown.tsx", { "../lib/messageContent": messageContent });
const choiceText = "1. \u3010Go\u3011 Walk forward.\nKeep the \u3010inner label\u3011 in the body.";
const choiceBody = "Walk forward.\nKeep the \u3010inner label\u3011 in the body.";

function chatHarness(t, row = choiceText) {
  let cursor = 0, running = false;
  const slots = [], sent = [], frames = [], components = {};
  const originalFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  t.after(() => { globalThis.requestAnimationFrame = originalFrame; });
  const react = { ...React, useEffect() {}, useLayoutEffect() {}, useCallback: (fn) => fn, useMemo: (fn) => fn(),
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
  };
  const data = {
    session: { id: "s", provider_id: "p", model: "test" },
    providers: { items: [{ id: "p", enabled: true, models: ["test"] }] },
    messages: { items: [
      { id: "u1", role: "user", content: "Question", seq: 1, meta: {} },
      { id: "a1", role: "assistant", content: `<choices>${row}</choices>`, reply_to_id: "u1", seq: 2, selected: true, meta: {} },
    ] },
    runs: { items: [] },
  };
  const mutation = { mutate() {}, reset() {}, isPending: false };
  const dependencies = {
    react,
    "react-router-dom": { useParams: () => ({ sessionId: "s" }), Link: () => null },
    "@tanstack/react-query": {
      useQueryClient: () => ({}), useIsMutating: () => 0, useMutation: () => mutation,
      useQuery: ({ queryKey }) => ({ data: data[queryKey[0]] }),
    },
    "../stores/stream": { EMPTY_TURN, useStreamStore: (select) => select({ turns: { s: { ...EMPTY_TURN, running } } }) },
    "../lib/api": { api: {} },
    "../lib/chatTurn": { activeRun: () => false, hasPendingRun: () => false, runChatTurn: (_client, sid, args) => sent.push({ sid, ...args }) },
    "../lib/drafts": { readTextDraft: () => "Existing draft", writeTextDraft() {} },
    "../lib/guidanceSnippets": { appendGuidanceSnippet: (a, b) => `${a}\n${b}` },
    "../lib/regeneration": { regenerationView: () => undefined },
    "../lib/useMessageNavigation": { useMessageNavigation: () => ({ jump() {}, resume() {}, isPinned: () => false }) },
    "../lib/useSessionCopy": { useSessionCopy: () => mutation },
    "../lib/useMessageDeletion": { useMessageDeletion: () => mutation },
    "../lib/chatMessages": { indexChatMessages },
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
  const input = { value: "", focused: false, selection: [], focus() { this.focused = true; }, setSelectionRange(...range) { this.selection = range; } };
  const render = () => {
    cursor = 0;
    const tree = nodes(Chat());
    const textarea = tree.find((node) => node.type === "textarea");
    input.value = textarea.props.value;
    textarea.ref.current = input;
    return tree;
  };
  const dialog = (tree) => tree.find((node) => node.type === components.Dialog && node.props.title === "选择回复方式");
  const button = (tree, label) => tree.find((node) => node.type === "button" && node.props.children === label);
  const open = () => {
    const reply = render().find((node) => node.type === components.MessageVersions);
    const choices = nodes(Markdown.type({ text: reply.props.variants[0].content, onChoice: reply.props.onChoice, choicesDisabled: reply.props.choicesDisabled }));
    choices.find((node) => node.props.className === "message-choice").props.onClick();
    return render();
  };
  return { render, open, dialog, button, input, sent, frames, components, setRunning(value) { running = value; } };
}

test("clicking a choice opens a cancellable dialog without sending or changing the draft", (t) => {
  const chat = chatHarness(t);
  assert.equal(chat.dialog(chat.render()), undefined);
  let tree = chat.open();
  assert.ok(chat.dialog(tree));
  assert.deepEqual(chat.sent, []);
  assert.equal(chat.input.value, "Existing draft");
  chat.button(tree, "取消").props.onClick();
  assert.equal(chat.dialog(chat.render()), undefined);
  tree = chat.open();
  chat.dialog(tree).props.onClose();
  assert.equal(chat.dialog(chat.render()), undefined);
  assert.equal(chat.input.value, "Existing draft");
  assert.deepEqual(chat.sent, []);
});

test("copy puts only the body into the composer, preserves inner brackets and newlines, and focuses its end", (t) => {
  const chat = chatHarness(t);
  chat.button(chat.open(), "复制到输入框").props.onClick();
  assert.equal(chat.dialog(chat.render()), undefined);
  assert.equal(chat.input.value, choiceBody);
  for (const frame of chat.frames) frame();
  assert.equal(chat.input.focused, true);
  assert.deepEqual(chat.input.selection, [choiceBody.length, choiceBody.length]);
  assert.deepEqual(chat.sent, []);
});

test("direct send submits the original choice only after confirmation and preserves the composer draft", (t) => {
  const chat = chatHarness(t);
  chat.button(chat.open(), "直接发送").props.onClick();
  assert.equal(chat.dialog(chat.render()), undefined);
  assert.equal(chat.input.value, "Existing draft");
  assert.equal(chat.sent.length, 1);
  assert.equal(chat.sent[0].sid, "s");
  assert.equal(chat.sent[0].text, choiceText);
});

test("a run starting while the dialog is open disables sending but still allows preparing the draft", (t) => {
  const chat = chatHarness(t);
  chat.open();
  chat.setRunning(true);
  const tree = chat.render();
  const send = chat.button(tree, "直接发送");
  assert.equal(send.props.disabled, true);
  send.props.onClick();
  assert.deepEqual(chat.sent, []);
  assert.ok(chat.dialog(chat.render()));
  chat.button(tree, "复制到输入框").props.onClick();
  chat.render();
  assert.equal(chat.input.value, choiceBody);
});

test("a label-only option cannot replace an existing draft with empty text", (t) => {
  const chat = chatHarness(t, "1. \u3010Go\u3011");
  const copy = chat.button(chat.open(), "复制到输入框");
  assert.equal(copy.props.disabled, true);
  copy.props.onClick();
  assert.ok(chat.dialog(chat.render()));
  assert.equal(chat.input.value, "Existing draft");
  assert.deepEqual(chat.sent, []);
});

test("the context panel uses the same choice dialog as the chat messages", (t) => {
  const chat = chatHarness(t);
  chat.render().find((node) => node.props["aria-label"] === "查看上下文消息").props.onClick();
  const tree = chat.render();
  const panel = tree.find((node) => node.type === chat.components.ConversationDocument);
  assert.equal(panel.props.onChoice, tree.find((node) => node.type === chat.components.MessageVersions).props.onChoice);
  panel.props.onChoice(choiceText, choiceBody);
  assert.ok(chat.dialog(chat.render()));
  assert.deepEqual(chat.sent, []);
});
