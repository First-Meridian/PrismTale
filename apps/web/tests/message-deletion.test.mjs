import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { api } from "../src/lib/api.ts";
import { EMPTY_TURN } from "../src/stores/stream.ts";

const require = createRequire(import.meta.url);
function load(path, dependencies) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)((name) => dependencies[name] ?? require(name), mod, mod.exports);
  return mod.exports;
}
const nodes = (node) => React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(nodes)] : [];

test("message deletion removes caches, restores the chosen version and clears stale generation state only after success", async () => {
  let options;
  const cache = new Map([
    ["messages", { items: [{ id: "u1", role: "user", content: "Question" },
      { id: "old", role: "assistant", content: "Old", reply_to_id: "u1", selected: false },
      { id: "new", role: "assistant", content: "New", reply_to_id: "u1", selected: true }] }],
    ["document", JSON.stringify({ summary: "Stale summary", messages: [{ id: "u1", content: "Question" }, { id: "new", content: "New" }] })],
    ["runs", { items: [{ id: "old-run" }, { id: "new-run" }] }],
    ["user-runs", { items: [{ id: "new-run" }] }],
  ]);
  const cancellations = [], invalidations = [], cleared = [], forgotten = [], requested = [];
  let turn = { ...EMPTY_TURN, requestId: "new-run", kind: "regenerate", userMessageId: "u1", committedReplyId: "new" };
  const result = { deleted_message_ids: ["new"], deleted_run_ids: ["new-run"], selected_message_id: "old" };
  const { useMessageDeletion } = load("../src/lib/useMessageDeletion.ts", {
    "@tanstack/react-query": {
      useQueryClient: () => ({
        cancelQueries: async ({ queryKey }) => cancellations.push(queryKey),
        invalidateQueries: async ({ queryKey }) => invalidations.push(queryKey),
        setQueryData: ([key, sid], update) => { assert.equal(sid, "s"); cache.set(key, update(cache.get(key))); },
        setQueriesData: ({ queryKey: [key, sid] }, update) => { assert.equal(sid, "s"); cache.set(key, update(cache.get(key))); },
      }),
      useMutation: (value) => { options = value; return {}; },
    },
    "./api": { api: { deleteMessage: async (...args) => { requested.push(args); return result; } } },
    "./chatTurn": { forgetPendingTurn: (sid) => forgotten.push(sid) },
    "./drafts": { clearDraft: (key) => cleared.push(key) },
    "../stores/stream": { EMPTY_TURN, useStreamStore: { getState: () => ({ turns: { s: turn }, patch: (_id, patch) => { turn = { ...turn, ...patch }; } }) } },
  });
  useMessageDeletion("s");
  assert.deepEqual(options.mutationKey, ["delete-message", "s"]);
  await options.onMutate();
  assert.equal(cache.get("messages").items.length, 3);
  const response = await options.mutationFn("new");
  assert.deepEqual(requested, [["s", "new"]]);
  await options.onSuccess(response);
  assert.deepEqual(cache.get("messages").items.map((item) => item.id), ["u1", "old"]);
  assert.equal(cache.get("messages").items[1].selected, true);
  assert.deepEqual(JSON.parse(cache.get("document")), { messages: [{ id: "u1", content: "Question" }] });
  assert.deepEqual(cache.get("runs"), { items: [{ id: "old-run" }] });
  assert.deepEqual(cache.get("user-runs"), { items: [] });
  assert.deepEqual(cleared, ["app-document-edit-s-new"]);
  assert.deepEqual(forgotten, ["s"]);
  assert.deepEqual(turn, EMPTY_TURN);
  for (const key of ["messages", "document", "runs", "user-runs", "context", "session", "logs", "run-trace", "run-event"]) {
    assert.ok(invalidations.some((item) => item[0] === key && item[1] === "s"));
    assert.equal(cancellations.filter((item) => item[0] === key).length, 2);
  }
  assert.ok(invalidations.some((item) => item[0] === "sessions"));
});

test("delete dialog explains whole-turn versus single-version deletion and does nothing until confirmation", () => {
  const { DeleteMessageDialog } = load("../src/components/DeleteMessageDialog.tsx", {
    "./Dialog": { Dialog: ({ children }) => React.createElement("div", null, children) },
  });
  let confirmed = 0, closed = 0;
  const props = { message: { id: "u1", role: "user", content: "Target question" }, replyCount: 3, pending: false, disabled: false,
    onConfirm: () => confirmed++, onClose: () => closed++ };
  const html = renderToStaticMarkup(React.createElement(DeleteMessageDialog, props));
  assert.match(html, /3 条回复（包含所有版本）/);
  assert.match(html, /后面的对话会保留/);
  assert.match(html, /无法撤销/);
  assert.equal(confirmed, 0);
  const tree = DeleteMessageDialog(props);
  nodes(tree).find((node) => node.type === "button" && node.props.className === "btn danger").props.onClick();
  assert.equal(confirmed, 1);
  nodes(tree).find((node) => node.type === "button" && node.props.children === "取消").props.onClick();
  assert.equal(closed, 1);
  const assistant = renderToStaticMarkup(React.createElement(DeleteMessageDialog, { ...props, message: { ...props.message, role: "assistant" } }));
  assert.match(assistant, /其他回复版本会保留/);
  assert.doesNotMatch(assistant, /包含所有版本/);
  const saving = DeleteMessageDialog({ ...props, pending: true });
  saving.props.onClose();
  assert.equal(closed, 1);
  assert.ok(nodes(saving).filter((node) => node.type === "button").every((node) => node.props.disabled));
});

test("reply actions offer deletion of the displayed version and no exclusion or restore actions", () => {
  let view;
  const { MessageVersions } = load("../src/components/MessageVersions.tsx", {
    react: { ...React, useState: (initial) => [view ?? initial, (value) => { view = value; }] },
    "./Markdown": { Markdown: () => null, CopyButton: () => null }, "./MessageStats": { MessageStats: () => null },
    "../lib/guidanceSnippets": { appendGuidanceSnippet: () => "" },
    "./GuidanceSnippetBar": { GuidanceSnippetBar: () => null },
    "./StreamingReply": { StreamingReply: () => null }, "./ReplyNormalizationNote": { ReplyNormalizationNote: () => null },
    "./DeferredMessageBody": { DeferredMessageBody: ({ children }) => children },
  });
  const targets = [];
  const variants = [{ id: "a1", selected: false, content: "Old answer", meta: {} }, { id: "a2", selected: true, content: "New answer", meta: {} }];
  const render = (busy = false) => nodes(MessageVersions.type({ variants, busy, onDelete: (message) => targets.push(message.id) }));
  const button = (tree) => tree.find((node) => node.type === "button" && React.Children.toArray(node.props.children).includes("删除回复"));
  button(render()).props.onClick();
  render().find((node) => node.props["aria-label"] === "上一版回复").props.onClick();
  button(render()).props.onClick();
  assert.deepEqual(targets, ["a2", "a1"]);
  button(render(true)).props.onClick();
  assert.deepEqual(targets, ["a2", "a1"]);
  const text = render().flatMap((node) => React.Children.toArray(node.props.children)).filter((value) => typeof value === "string").join(" ");
  assert.doesNotMatch(text, /排除上下文|恢复到上下文/);
});

test("delete client uses DELETE and reports server rejection without treating it as success", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, "/api/sessions/s/messages/m");
      assert.equal(options.method, "DELETE");
      return new Response(JSON.stringify({ deleted_message_ids: ["m"], deleted_run_ids: [], selected_message_id: null }));
    };
    assert.deepEqual((await api.deleteMessage("s", "m")).deleted_message_ids, ["m"]);
    globalThis.fetch = async () => new Response(JSON.stringify({ detail: "Still generating" }), { status: 409 });
    await assert.rejects(api.deleteMessage("s", "m"), /Still generating/);
  } finally { globalThis.fetch = original; }
});

test("message deletion keeps cached document summary when summary_invalidated is false", async () => {
  let options;
  const cache = new Map([
    ["messages", { items: [{ id: "u1", role: "user", content: "Turn 1" }, { id: "u2", role: "user", content: "Turn 2" }] }],
    ["document", JSON.stringify({ summary: "Earlier summary", messages: [{ id: "u2", content: "Turn 2" }] })],
  ]);
  const { useMessageDeletion } = load("../src/lib/useMessageDeletion.ts", {
    "@tanstack/react-query": {
      useQueryClient: () => ({
        cancelQueries: async () => {},
        invalidateQueries: async () => {},
        setQueryData: ([key], update) => { cache.set(key, update(cache.get(key))); },
        setQueriesData: () => {},
      }),
      useMutation: (value) => { options = value; return {}; },
    },
    "./api": { api: { deleteMessage: async () => ({ deleted_message_ids: ["u2"], deleted_run_ids: [], selected_message_id: null, summary_invalidated: false }) } },
    "./chatTurn": { forgetPendingTurn() {} },
    "./drafts": { clearDraft() {} },
    "../stores/stream": { EMPTY_TURN, useStreamStore: { getState: () => ({ turns: {}, patch() {} }) } },
  });
  useMessageDeletion("s");
  const resp = await options.mutationFn("u2");
  await options.onSuccess(resp);
  assert.deepEqual(JSON.parse(cache.get("document")), { summary: "Earlier summary", messages: [] });
});
