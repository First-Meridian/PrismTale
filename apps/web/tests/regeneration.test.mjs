import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import ts from "typescript";
import { regenerationView } from "../src/lib/regeneration.ts";
import * as guidanceSnippets from "../src/lib/guidanceSnippets.ts";
import { EMPTY_TURN } from "../src/stores/stream.ts";
import { indexChatMessages } from "../src/lib/chatMessages.ts";

const require = createRequire(import.meta.url);
function load(path, dependencies, fallback = require) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)((name) => dependencies[name] ?? fallback(name), mod, mod.exports);
  return mod.exports;
}
function nodes(node) {
  return React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(nodes)] : [];
}
function harness() {
  let cursor = 0;
  const state = [], effects = [];
  return { effects, render(fn) { cursor = 0; effects.length = 0; return fn(); }, react: { ...React,
    useState(initial) { const index = cursor++; if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
      return [state[index], (value) => { state[index] = typeof value === "function" ? value(state[index]) : value; }]; },
    useRef(value) { const index = cursor++; return state[index] ??= { current: value }; },
    useCallback: (fn) => fn, useMemo: (fn) => fn(), useEffect() {}, useLayoutEffect: (fn) => effects.push(fn),
  } };
}
const message = (id, role, content, seq, more = {}) => ({ id, role, content, seq, meta: {}, selected: true, excluded: false, created_at: 1, ...more });
const messages = [message("u1", "user", "Earlier question", 1), message("a1", "assistant", "Old first answer", 2, { reply_to_id: "u1" }),
  message("u2", "user", "Later question", 3), message("a2", "assistant", "Later answer", 4, { reply_to_id: "u2" })];
const activeTurn = { ...EMPTY_TURN, running: true, kind: "regenerate", userMessageId: "u1", regenerating: "a1", requestId: "regen", phase: "preparing" };
const run = { id: "regen", user_message_id: "u1", kind: "regenerate", status: "running", created_at: 1 };

test("regeneration resolves to the original user before run creation, on resume, failure and commit races", () => {
  assert.equal(regenerationView(messages, activeTurn, []).userMessageId, "u1");
  const resumed = regenerationView(messages, EMPTY_TURN, [run]);
  assert.equal(resumed.userMessageId, "u1");
  assert.equal(resumed.busy, true);
  assert.equal(resumed.turn.previewText, "");
  const stopped = regenerationView(messages, { ...activeTurn, running: false, phase: "cancelled", previewText: "UNSAVED" }, [{ ...run, status: "cancelled" }]);
  assert.equal(stopped.userMessageId, "u1");
  assert.equal(stopped.busy, false);
  assert.equal(stopped.turn.previewText, "UNSAVED");
  const completed = message("a3", "assistant", "New answer", 5, { reply_to_id: "u1", meta: { run_id: "regen" } });
  assert.equal(regenerationView([...messages, completed], activeTurn, []).committedReplyId, "a3");
  assert.equal(regenerationView(messages, { ...activeTurn, committedReplyId: "a3" }, []).committedReplyId, "a3");
  assert.equal(regenerationView(messages, { ...EMPTY_TURN, running: true, kind: "chat", requestId: "next" }, [run]), undefined);
  assert.equal(regenerationView(messages, EMPTY_TURN, [{ ...run, kind: "summary" }]), undefined);
});

test("new version is selected immediately, supports browsing old replies, and is replaced exactly once after commit", () => {
  const h = harness();
  function StreamingReply() {}
  function Markdown() {}
  const { MessageVersions } = load("../src/components/MessageVersions.tsx", {
    react: h.react, "./StreamingReply": { StreamingReply }, "./Markdown": { Markdown, CopyButton: () => null },
    "../lib/guidanceSnippets": guidanceSnippets,
    "./GuidanceSnippetBar": { GuidanceSnippetBar: () => null },
    "./MessageStats": { MessageStats: () => null }, "./ReplyNormalizationNote": { ReplyNormalizationNote: () => null },
    "./DeferredMessageBody": { DeferredMessageBody: ({ children }) => children },
  });
  let variants = [messages[1]];
  let regeneration;
  const render = () => h.render(() => MessageVersions.type({ variants, regeneration, busy: true, choicesDisabled: true,
    onChoice() {}, onBranch() {}, onDelete() {}, onRegenerate() {}, onSelect() {} }));
  const button = (tree, label) => nodes(tree).find((node) => node.props["aria-label"] === label);
  const counter = (tree) => nodes(tree).find((node) => node.props.className === "version-controls").props.children[1].props.children.join("");
  assert.equal(nodes(render()).find((node) => node.type === Markdown).props.text, "Old first answer");
  regeneration = regenerationView(messages, activeTurn, []);
  let tree = render();
  assert.equal(tree.type, StreamingReply);
  assert.equal(tree.props.turn.previewText, "");
  assert.equal(counter(tree), "2 / 2");
  button(tree, "上一版回复").props.onClick();
  tree = render();
  assert.equal(nodes(tree).find((node) => node.type === Markdown).props.text, "Old first answer");
  button(tree, "下一版回复").props.onClick();
  regeneration = { ...regeneration, turn: { ...activeTurn, phase: "streaming_reply", previewText: "New partial" } };
  tree = render();
  assert.equal(tree.type, StreamingReply);
  assert.equal(tree.props.turn.previewText, "New partial");
  regeneration = { ...regeneration, committedReplyId: "a3" };
  assert.equal(render().type, StreamingReply); // Cache has not caught up yet.
  variants = [{ ...messages[1], selected: false }, message("a3", "assistant", "New final answer", 5, { reply_to_id: "u1" })];
  tree = render();
  assert.equal(tree.type, "article");
  assert.equal(nodes(tree).find((node) => node.type === Markdown).props.text, "New final answer");
  assert.equal(counter(tree), "2 / 2");
  regeneration = { ...regeneration, key: "regen-2", committedReplyId: undefined, turn: { ...activeTurn, requestId: "regen-2" } };
  assert.equal(render().type, StreamingReply);
  assert.equal(counter(render()), "3 / 3");
  regeneration = { ...regeneration, busy: false, turn: { ...regeneration.turn, running: false, phase: "error", error: "Failed" } };
  assert.equal(render().props.turn.error, "Failed");
  button(render(), "上一版回复").props.onClick();
  assert.equal(nodes(render()).find((node) => node.type === Markdown).props.text, "New final answer");
});

test("chat renders the pending version and process under the correct earlier user, with no preview at the bottom", () => {
  const h = harness();
  let state = EMPTY_TURN;
  const actions = [], components = {};
  const queryClient = { invalidateQueries() {} };
  const { default: Chat } = load("../src/routes/Chat.tsx", {
    react: h.react,
    "react-router-dom": { useParams: () => ({ sessionId: "s" }), Link: () => null },
    "@tanstack/react-query": { useQueryClient: () => queryClient, useIsMutating: () => 0,
      useMutation: () => ({ reset() {}, mutate() {}, isPending: false }),
      useQuery: ({ queryKey }) => ({ data: queryKey[0] === "session" ? { id: "s", model: "test", provider_id: "p" }
        : queryKey[0] === "messages" ? { items: messages } : queryKey[0] === "providers" ? { items: [{ id: "p", enabled: true }] }
        : queryKey[0] === "runs" ? { items: [] } : undefined }),
    },
    "../stores/stream": { EMPTY_TURN, useStreamStore: (selector) => selector({ turns: { s: state } }) },
    "../lib/api": { api: {} },
    "../lib/chatTurn": { activeRun: () => false, hasPendingRun: () => false, runChatTurn: (...args) => actions.push(["run", args[2]]) },
    "../lib/drafts": { readTextDraft: () => "", writeTextDraft() {} },
    "../lib/guidanceSnippets": guidanceSnippets,
    "../lib/regeneration": { regenerationView },
    "../lib/chatMessages": { indexChatMessages },
    "../lib/useMessageNavigation": { useMessageNavigation: (_viewport, _messages, _ready, pause) => ({
      currentId: "", highlightedId: "", jump: (id) => { pause(); actions.push(["jump", id]); }, resume: () => actions.push(["resume"]), isPinned: () => true,
    }) },
    "../lib/useSessionCopy": { useSessionCopy: () => ({ isPending: false }) },
    "../lib/useMessageDeletion": { useMessageDeletion: () => ({ isPending: false, reset() {}, mutate() {} }) },
  }, (name) => {
    if (name.startsWith("../components/")) {
      const file = name.split("/").at(-1);
      for (const key of file === "RunTimeline" ? ["RunTimeline", "TurnActivity"] : file === "Markdown" ? ["Markdown", "CopyButton"] : [file]) components[key] ??= function Stub() {};
      return components;
    }
    return require(name);
  });
  const render = () => nodes(h.render(() => Chat()));
  let tree = render();
  tree.find((node) => node.type === components.MessageVersions && node.props.variants[0].id === "a1").props.onRegenerate("a1");
  assert.deepEqual(actions, [["jump", "u1"], ["run", { text: undefined, messageId: "a1", baselineSeq: 4 }]]);
  state = activeTurn;
  tree = render();
  for (const effect of h.effects) effect();
  assert.deepEqual(actions.at(-1), ["jump", "u1"]);
  const replies = tree.filter((node) => node.type === components.MessageVersions);
  assert.equal(replies[0].props.regeneration.userMessageId, "u1");
  assert.equal(replies[1].props.regeneration, undefined);
  assert.equal(tree.filter((node) => node.type === components.StreamingReply).length, 0);
  assert.equal(tree.filter((node) => node.type === components.DocumentProgress).length, 0);
  const activities = tree.filter((node) => node.type === components.TurnActivity);
  assert.equal(activities[0].props.pendingRunId, "regen");
  assert.equal(activities[0].props.pending.type, components.DocumentProgress);
  assert.equal(activities[1].props.pending, undefined);
  const user = tree.findIndex((node) => node.props["data-user-message-id"] === "u1");
  assert.ok(user < tree.indexOf(activities[0]) && tree.indexOf(activities[0]) < tree.indexOf(replies[0]));
  state = { ...activeTurn, phase: "streaming_reply", previewText: "Partial reply" };
  render(); for (const effect of h.effects) effect();
  assert.equal(actions.filter(([kind]) => kind === "jump").length, 2); // No repeated scroll per chunk.
});

test("MessageVersions renders guidance badges and supports dual regenerate and guided rewrite actions", () => {
  const h = harness();
  const calls = [];
  const savedSnippets = [];
  const { MessageVersions } = load("../src/components/MessageVersions.tsx", {
    react: h.react, "./StreamingReply": { StreamingReply: () => null }, "./Markdown": { Markdown: () => null, CopyButton: () => null },
    "../lib/guidanceSnippets": guidanceSnippets,
    "./GuidanceSnippetBar": {
      GuidanceSnippetBar: ({ snippets, onSelect }) => React.createElement(
        "div",
        null,
        snippets.map((s) => React.createElement("button", { key: s.id, type: "button", onClick: () => onSelect(s.content) }, s.name)),
      ),
    },
    "./MessageStats": { MessageStats: () => null }, "./ReplyNormalizationNote": { ReplyNormalizationNote: () => null },
    "./DeferredMessageBody": { DeferredMessageBody: ({ children }) => children },
  });
  const variants = [
    message("a1", "assistant", "First draft", 2, {
      selected: false,
      reply_to_id: "u1",
      meta: { guidance: { kind: "user_direction", text: "多写夜景" } },
    }),
    message("a2", "assistant", "Second revised", 5, {
      selected: true,
      reply_to_id: "u1",
      meta: { guidance: { kind: "revision", text: "精简第二段", include_draft: true, based_on_message_id: "a1" } },
    }),
  ];
  const snippets = [
    { id: "g1", name: "放慢节奏", content: "把对话节奏放慢" },
    { id: "g2", name: "增加悬念", content: "结尾留下未解悬念" },
  ];
  const render = () => nodes(h.render(() => MessageVersions.type({
    variants,
    busy: false,
    choicesDisabled: false,
    guidanceSnippets: snippets,
    onSaveSnippet: (text) => savedSnippets.push(text),
    onChoice() {},
    onBranch() {},
    onDelete() {},
    onSelect() {},
    onRegenerate: (...args) => calls.push(args),
  })));
  let tree = render();
  const badges = (list) => list.filter((n) => n.props.className === "badge").map((n) => React.Children.toArray(n.props.children).join(""));
  assert.ok(badges(tree).includes("基于第 1 版修改"));

  // Switch to version 1 and verify its user_direction badge:
  tree.find((n) => n.props["aria-label"] === "上一版回复").props.onClick();
  tree = render();
  assert.ok(badges(tree).includes("按本轮指导生成"));

  // Blind regenerate button passes single argument:
  tree.find((n) => n.type === "button" && React.Children.toArray(n.props.children).includes("重新生成")).props.onClick();
  assert.deepEqual(calls.at(-1), ["a1"]);

  // Guided rewrite button opens panel, mounts GuidanceSnippetBar, supports snippet insertion + deduplication + save-as-snippet + includeDraft toggle:
  tree.find((n) => n.type === "button" && React.Children.toArray(n.props.children).includes("修改重写")).props.onClick();
  tree = render();
  const barOf = (list) => {
    const bar = list.find((n) => n.props.ariaLabel === "常用指导词快捷选择");
    return nodes(bar.type(bar.props));
  };
  barOf(tree).find((n) => n.type === "button" && n.props.children === "放慢节奏").props.onClick();
  tree = render();
  barOf(tree).find((n) => n.type === "button" && n.props.children === "增加悬念").props.onClick();
  tree = render();
  barOf(tree).find((n) => n.type === "button" && n.props.children === "放慢节奏").props.onClick(); // Duplicate click is ignored
  tree = render();
  assert.equal(tree.find((n) => n.props["aria-label"] === "修改建议").props.value, "把对话节奏放慢\n结尾留下未解悬念");
  tree.find((n) => n.type === "button" && n.props.children === "存为常用").props.onClick();
  assert.deepEqual(savedSnippets, ["把对话节奏放慢\n结尾留下未解悬念"]);

  tree.find((n) => n.type === "input" && n.props.type === "checkbox").props.onChange({ target: { checked: false } });
  tree = render();
  tree.find((n) => n.type === "button" && n.props.children === "按建议重新生成").props.onClick();
  assert.deepEqual(calls.at(-1), ["a1", { instruction: "把对话节奏放慢\n结尾留下未解悬念", includeDraft: false }]);
});

test("chat window opens a wide modal dialog for editing user messages and assistant reply versions", () => {
  const h = harness();
  const components = {};
  const multiMessages = [
    ...messages,
    message("a3", "assistant", "Second version of first answer", 5, { reply_to_id: "u1", selected: false }),
  ];
  const { default: Chat } = load("../src/routes/Chat.tsx", {
    react: h.react,
    "react-router-dom": { useParams: () => ({ sessionId: "s" }), Link: () => null },
    "@tanstack/react-query": {
      useQueryClient: () => ({ invalidateQueries() {} }),
      useIsMutating: () => 0,
      useMutation: () => ({ reset() {}, mutate() {}, isPending: false }),
      useQuery: ({ queryKey }) => ({
        data: queryKey[0] === "session" ? { id: "s", model: "test", provider_id: "p" }
          : queryKey[0] === "messages" ? { items: multiMessages }
          : queryKey[0] === "providers" ? { items: [{ id: "p", enabled: true }] }
          : queryKey[0] === "runs" ? { items: [] }
          : undefined,
      }),
    },
    "../stores/stream": { EMPTY_TURN, useStreamStore: (selector) => selector({ turns: { s: EMPTY_TURN } }) },
    "../lib/api": { api: {} },
    "../lib/chatTurn": { activeRun: () => false, hasPendingRun: () => false, runChatTurn() {} },
    "../lib/drafts": { readTextDraft: () => "", writeTextDraft() {} },
    "../lib/guidanceSnippets": guidanceSnippets,
    "../lib/regeneration": { regenerationView },
    "../lib/chatMessages": { indexChatMessages },
    "../lib/useMessageNavigation": { useMessageNavigation: () => ({ currentId: "", highlightedId: "", jump() {}, resume() {}, isPinned: () => false }) },
    "../lib/useSessionCopy": { useSessionCopy: () => ({ isPending: false }) },
    "../lib/useMessageDeletion": { useMessageDeletion: () => ({ isPending: false, reset() {}, mutate() {} }) },
  }, (name) => {
    if (name.startsWith("../components/")) {
      const file = name.split("/").at(-1);
      for (const key of file === "RunTimeline" ? ["RunTimeline", "TurnActivity"] : file === "Markdown" ? ["Markdown", "CopyButton"] : [file]) {
        components[key] ??= function Stub({ children }) { return children ?? null; };
      }
      return components;
    }
    return require(name);
  });

  const render = () => nodes(h.render(() => Chat()));
  let tree = render();
  assert.equal(tree.filter((n) => n.type === components.DocumentMessageEditor).length, 0);

  // Click "编辑" on user message u1 -> wide modal Dialog opens with DocumentMessageEditor:
  const userArticle = tree.find((n) => n.props["data-user-message-id"] === "u1");
  nodes(userArticle).find((n) => n.type === "button" && React.Children.toArray(n.props.children).includes("编辑")).props.onClick();
  tree = render();
  const userDialog = tree.find((n) => n.type === components.Dialog && n.props.className === "dialog-editor");
  assert.ok(userDialog);
  assert.equal(userDialog.props.wide, true);
  assert.equal(userDialog.props.title, "编辑用户消息");
  const userEditor = tree.find((n) => n.type === components.DocumentMessageEditor);
  assert.equal(userEditor.props.messageId, "u1");
  assert.equal(userEditor.props.content, "Earlier question");

  // Trigger assistant reply edit via MessageVersions.onEdit -> switches modal Dialog to assistant version 2/2:
  const firstReply = tree.find((n) => n.type === components.MessageVersions && n.props.variants[0].id === "a1");
  firstReply.props.onEdit(multiMessages[4]);
  tree = render();
  const assistantDialog = tree.find((n) => n.type === components.Dialog && n.props.className === "dialog-editor");
  assert.ok(assistantDialog);
  assert.equal(assistantDialog.props.wide, true);
  assert.equal(assistantDialog.props.title, "编辑助手回复（第 2 / 2 版）");
  const assistantEditor = tree.find((n) => n.type === components.DocumentMessageEditor);
  assert.equal(assistantEditor.props.messageId, "a3");
  assert.equal(assistantEditor.props.content, "Second version of first answer");

  assistantEditor.props.onClose();
  tree = render();
  assert.equal(tree.find((n) => n.type === components.Dialog && n.props.className === "dialog-editor"), undefined);

  // Clicking "清空历史" in chat header opens the confirmation Dialog:
  tree.find((n) => n.type === "button" && n.props["aria-label"] === "清空历史").props.onClick();
  tree = render();
  const clearDialog = tree.find((n) => n.type === components.Dialog && n.props.title === "清空对话历史");
  assert.ok(clearDialog);
});

test("guided rewrite switches in-place to version 2/2 with live streaming and never spawns a second reply block below", () => {
  const h = harness();
  let turnState = EMPTY_TURN;
  let items = [
    message("u1", "user", "Question", 1),
    message("a1", "assistant", "Original reply v1", 2, { reply_to_id: "u1" }),
  ];
  const components = {};
  function MarkdownStub({ text }) {
    return React.createElement("div", { "data-markdown": text }, text);
  }
  function StreamingReplyStub(props) {
    const text = props.turn.previewText || props.turn.text;
    return React.createElement(
      "article",
      { "data-streaming-reply": "true" },
      text ? React.createElement(MarkdownStub, { text }) : "waiting",
      props.children,
    );
  }
  const { MessageVersions } = load("../src/components/MessageVersions.tsx", {
    react: h.react,
    "./StreamingReply": { StreamingReply: StreamingReplyStub },
    "./Markdown": { Markdown: MarkdownStub, CopyButton: () => null },
    "../lib/guidanceSnippets": guidanceSnippets,
    "./GuidanceSnippetBar": { GuidanceSnippetBar: () => null },
    "./MessageStats": { MessageStats: () => null },
    "./ReplyNormalizationNote": { ReplyNormalizationNote: () => null },
    "./DeferredMessageBody": { DeferredMessageBody: ({ children }) => children },
  });
  const { default: Chat } = load("../src/routes/Chat.tsx", {
    react: h.react,
    "react-router-dom": { useParams: () => ({ sessionId: "s" }), Link: () => null },
    "@tanstack/react-query": {
      useQueryClient: () => ({ invalidateQueries() {} }),
      useIsMutating: () => 0,
      useMutation: () => ({ reset() {}, mutate() {}, isPending: false }),
      useQuery: ({ queryKey }) => ({
        data: queryKey[0] === "session" ? { id: "s", model: "test", provider_id: "p" }
          : queryKey[0] === "messages" ? { items }
          : queryKey[0] === "providers" ? { items: [{ id: "p", enabled: true }] }
          : queryKey[0] === "runs" ? { items: [] }
          : undefined,
      }),
    },
    "../stores/stream": { EMPTY_TURN, useStreamStore: (selector) => selector({ turns: { s: turnState } }) },
    "../lib/api": { api: {} },
    "../lib/chatTurn": {
      activeRun: () => false,
      hasPendingRun: () => false,
      runChatTurn: (_qc, _sid, opts) => {
        turnState = {
          ...EMPTY_TURN,
          running: true,
          regenerating: opts.messageId ?? null,
          requestId: "req_rewrite_1",
          kind: "regenerate",
          userMessageId: "u1",
          phase: "preparing",
        };
      },
    },
    "../lib/drafts": { readTextDraft: () => "", writeTextDraft() {} },
    "../lib/guidanceSnippets": guidanceSnippets,
    "../lib/regeneration": { regenerationView },
    "../lib/chatMessages": { indexChatMessages },
    "../lib/useMessageNavigation": { useMessageNavigation: () => ({ currentId: "", highlightedId: "", jump() {}, resume() {}, isPinned: () => true }) },
    "../lib/useSessionCopy": { useSessionCopy: () => ({ isPending: false }) },
    "../lib/useMessageDeletion": { useMessageDeletion: () => ({ isPending: false, reset() {}, mutate() {} }) },
  }, (name) => {
    if (name === "../components/MessageVersions") return { MessageVersions };
    if (name === "../components/StreamingReply") return { StreamingReply: StreamingReplyStub };
    if (name === "../components/Markdown") return { Markdown: MarkdownStub, CopyButton: () => null };
    if (name.startsWith("../components/")) {
      const file = name.split("/").at(-1);
      for (const key of file === "RunTimeline" ? ["RunTimeline", "TurnActivity"] : [file]) {
        components[key] ??= function Stub({ children }) { return children ?? null; };
      }
      return components;
    }
    return require(name);
  });

  const renderChat = () => {
    const root = h.render(() => Chat());
    const expand = (el) => {
      if (!React.isValidElement(el)) return [];
      const rendered = typeof el.type === "function" ? el.type(el.props) : el.type?.type ? el.type.type(el.props) : null;
      if (rendered) return [el, ...expand(rendered)];
      return [el, ...React.Children.toArray(el.props.children).flatMap(expand)];
    };
    return expand(root);
  };

  let tree = renderChat();
  assert.equal(tree.filter((n) => n.props?.["data-markdown"] === "Original reply v1").length, 1);

  // Open 修改重写, enter instruction, click 按建议重新生成:
  tree.find((n) => n.type === "button" && React.Children.toArray(n.props.children).includes("修改重写")).props.onClick();
  tree = renderChat();
  tree.find((n) => n.props?.["aria-label"] === "修改建议").props.onChange({ target: { value: "放慢节奏" } });
  tree = renderChat();
  tree.find((n) => n.type === "button" && n.props.children === "按建议重新生成").props.onClick();

  // Stream chunks arrive -> ONLY ONE streaming reply in place (2 / 2), zero old reply, zero duplicate bottom StreamingReply:
  turnState = { ...turnState, phase: "streaming_reply", previewText: "Rewritten streaming text..." };
  tree = renderChat();
  assert.equal(tree.filter((n) => n.props?.["data-markdown"] === "Original reply v1").length, 0);
  assert.equal(tree.filter((n) => n.props?.["data-streaming-reply"] === "true").length, 1);
  assert.equal(tree.filter((n) => n.props?.["data-markdown"] === "Rewritten streaming text...").length, 1);

  // Commit completes -> displays version 2 / 2 directly in place:
  items = [
    message("u1", "user", "Question", 1),
    message("a1", "assistant", "Original reply v1", 2, { reply_to_id: "u1", selected: false }),
    message("a2", "assistant", "Completed rewritten v2", 3, { reply_to_id: "u1", selected: true, meta: { run_id: "req_rewrite_1" } }),
  ];
  turnState = { ...turnState, running: false, phase: "done", previewText: "", committedReplyId: "a2" };
  tree = renderChat();
  assert.equal(tree.filter((n) => n.props?.["data-streaming-reply"] === "true").length, 0);
  assert.equal(tree.filter((n) => n.props?.["data-markdown"] === "Completed rewritten v2").length, 1);
  assert.equal(tree.filter((n) => n.props?.["data-markdown"] === "Original reply v1").length, 0);
});

test("composer character bar renders active/inactive character chips and toggles active_ids in one click", () => {
  const h = harness();
  const characterMutations = [];
  const components = {};
  let sessionData = {
    id: "s",
    model: "test",
    provider_id: "p",
    characters: [
      { id: "c1", name: "黛莉拉", tags: ["同伴"], active: true },
      { id: "c2", name: "女皇", tags: ["皇室"], active: false },
    ],
  };
  const { default: Chat } = load("../src/routes/Chat.tsx", {
    react: h.react,
    "react-router-dom": { useParams: () => ({ sessionId: "s" }), Link: () => null },
    "@tanstack/react-query": {
      useQueryClient: () => ({ invalidateQueries() {}, setQueryData() {} }),
      useIsMutating: () => 0,
      useMutation: (opts) => ({
        reset() {},
        isPending: false,
        mutate: (payload) => {
          if (payload && typeof payload === "object" && "active_ids" in payload) {
            characterMutations.push(payload);
            const activeSet = new Set(payload.active_ids);
            sessionData = {
              ...sessionData,
              characters: sessionData.characters.map((c) => ({ ...c, active: activeSet.has(c.id) })),
            };
          } else {
            opts?.mutationFn?.(payload);
          }
        },
      }),
      useQuery: ({ queryKey }) => ({
        data: queryKey[0] === "session" ? sessionData
          : queryKey[0] === "messages" ? { items: messages }
          : queryKey[0] === "providers" ? { items: [{ id: "p", enabled: true }] }
          : queryKey[0] === "runs" ? { items: [] }
          : queryKey[0] === "characters" ? { items: [{ id: "c3", name: "新角色", tags: [], content: "新人物设定" }] }
          : undefined,
      }),
    },
    "../stores/stream": { EMPTY_TURN, useStreamStore: (selector) => selector({ turns: { s: EMPTY_TURN } }) },
    "../lib/api": { api: {} },
    "../lib/chatTurn": { activeRun: () => false, hasPendingRun: () => false, runChatTurn() {} },
    "../lib/drafts": { readTextDraft: () => "", writeTextDraft() {} },
    "../lib/guidanceSnippets": guidanceSnippets,
    "../lib/regeneration": { regenerationView },
    "../lib/chatMessages": { indexChatMessages },
    "../lib/useMessageNavigation": { useMessageNavigation: () => ({ currentId: "", highlightedId: "", jump() {}, resume() {}, isPinned: () => true }) },
    "../lib/useSessionCopy": { useSessionCopy: () => ({ isPending: false }) },
    "../lib/useMessageDeletion": { useMessageDeletion: () => ({ isPending: false, reset() {}, mutate() {} }) },
  }, (name) => {
    if (name.startsWith("../components/")) {
      const file = name.split("/").at(-1);
      for (const key of file === "RunTimeline" ? ["RunTimeline", "TurnActivity"] : file === "Markdown" ? ["CopyButton", "Markdown"] : [file]) {
        components[key] ??= function Stub({ children }) { return children ?? null; };
      }
      return components;
    }
    return require(name);
  });

  let tree = nodes(h.render(() => Chat()));
  const bar = tree.find((n) => n.props?.className === "composer-character-bar");
  assert.ok(bar, "expected composer-character-bar to render when session has characters");

  const chips = tree.filter((n) => typeof n.props?.className === "string" && n.props.className.startsWith("character-toggle-chip"));
  assert.equal(chips.length, 2);
  assert.equal(chips[0].props["aria-pressed"], true);
  assert.equal(chips[1].props["aria-pressed"], false);

  // Click 女皇 chip -> activates 女皇 while keeping 黛莉拉 active:
  chips[1].props.onClick();
  assert.deepEqual(characterMutations.at(-1), { active_ids: ["c1", "c2"] });

  // Re-render and click 黛莉拉 chip -> deactivates 黛莉拉 while keeping 女皇 active:
  tree = nodes(h.render(() => Chat()));
  const updatedChips = tree.filter((n) => typeof n.props?.className === "string" && n.props.className.startsWith("character-toggle-chip"));
  assert.equal(updatedChips[0].props["aria-pressed"], true);
  assert.equal(updatedChips[1].props["aria-pressed"], true);
  updatedChips[0].props.onClick();
  assert.deepEqual(characterMutations.at(-1), { active_ids: ["c2"] });
});
