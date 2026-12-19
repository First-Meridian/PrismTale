import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeEach, test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import * as drafts from "../src/lib/drafts.ts";
import * as messageContent from "../src/lib/messageContent.ts";

const data = new Map();
const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) };
globalThis.localStorage = storage;
globalThis.sessionStorage = { getItem: () => null, removeItem() {} };
const key = "loom-document-edit-s-a1";
let mutation;
let failure;
let savedDocument;
let savedMessages;
let cancelled;
let invalidated;
let requested;
let closed;
const query = {
  useQueryClient: () => ({
    cancelQueries: async ({ queryKey }) => { cancelled.push(queryKey); },
    setQueryData: (queryKey, update) => {
      assert.equal(queryKey[1], "s");
      if (queryKey[0] === "document") savedDocument = update(savedDocument);
      else { assert.equal(queryKey[0], "messages"); savedMessages = update(savedMessages); }
    },
    invalidateQueries: ({ queryKey }) => { invalidated.push(queryKey); },
  }),
  useMutation: (options) => { mutation = options; return { isPending: false, error: failure, reset() {}, mutate() {} }; },
};
const api = { editDocumentMessage: async (sessionId, messageId, body) => {
  requested = { sessionId, messageId, body };
  if (failure) throw failure;
  return { id: messageId, content: body.content, role: "assistant", revision: 1 };
} };
const source = readFileSync(new URL("../src/components/DocumentMessageEditor.tsx", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const mod = { exports: {} };
const require = createRequire(import.meta.url);
new Function("require", "module", "exports", code)((name) => name === "@tanstack/react-query" ? query
  : name === "../lib/api" ? { api } : name === "../lib/drafts" ? drafts : name === "../lib/messageContent" ? messageContent
  : name === "./MessageStats" ? { MessageStats: () => null } : require(name), mod, mod.exports);
const { DocumentMessageEditor } = mod.exports;
const render = (overrides = {}) => renderToStaticMarkup(React.createElement(DocumentMessageEditor, {
  sessionId: "s", messageId: "a1", content: "original", disabled: false, onClose: () => { closed = true; }, ...overrides,
}));
beforeEach(() => {
  data.clear(); failure = null; invalidated = []; requested = null; closed = false;
  cancelled = [];
  savedDocument = '{"messages":[{"id":"a1","role":"assistant","content":"original","reply_to":"u1"}]}';
  savedMessages = { items: [{ id: "u1", role: "user", content: "question", seq: 1 },
    { id: "a1", role: "assistant", content: "original", seq: 2, reply_to_id: "u1", selected: true, excluded: false, meta: { model: "test" } },
    { id: "a2", role: "assistant", content: "other version", seq: 3, reply_to_id: "u1", selected: false }] };
});

test("saved edit immediately updates chat and context while preserving message versions and metadata", async () => {
  const before = structuredClone(savedMessages);
  drafts.writeDraft(key, { content: "edited\n🌱", expected_content: "original" });
  const html = render();
  assert.match(html, /edited/);
  assert.match(html, /同步更新聊天窗口/);
  await mutation.onMutate();
  const result = await mutation.mutationFn();
  await mutation.onSuccess(result);
  assert.deepEqual(requested, { sessionId: "s", messageId: "a1", body: { content: "edited\n🌱", expected_content: "original" } });
  assert.deepEqual(JSON.parse(savedDocument).messages[0], { id: "a1", role: "assistant", content: "edited\n🌱", reply_to: "u1" });
  assert.deepEqual(savedMessages.items, [before.items[0], { ...before.items[1], content: "edited\n🌱", context_revision: 1 }, before.items[2]]);
  assert.deepEqual(cancelled, [["document", "s"], ["messages", "s"], ["document", "s"], ["messages", "s"]]);
  assert.deepEqual(invalidated, [["messages", "s"], ["document", "s"], ["context", "s"], ["sessions"], ["session", "s"]]);
  assert.equal(drafts.readDraft(key), undefined);
  assert.equal(closed, true);
});

test("conflicts and failed writes retain the draft and never replace saved document", async () => {
  const draft = { content: "local edit", expected_content: "original" };
  drafts.writeDraft(key, draft);
  failure = new Error("文档内容已发生变化");
  assert.match(render(), /文档内容已发生变化/);
  await assert.rejects(mutation.mutationFn(), /文档内容已发生变化/);
  assert.deepEqual(drafts.readDraft(key), draft);
  assert.equal(JSON.parse(savedDocument).messages[0].content, "original");
  assert.equal(savedMessages.items[1].content, "original");
  assert.equal(closed, false);
  assert.deepEqual(invalidated, []);
});

test("saving without populated caches still invalidates chat for its next load", async () => {
  savedMessages = undefined; savedDocument = undefined;
  render();
  await mutation.onSuccess({ id: "a1", content: "edited", revision: 1 });
  assert.equal(savedMessages, undefined);
  assert.equal(savedDocument, undefined);
  assert.ok(invalidated.some((key) => key[0] === "messages" && key[1] === "s"));
  assert.equal(closed, true);
});

test("restored draft keeps its original base and stale or active edits cannot save", () => {
  drafts.writeDraft(key, { content: "local edit", expected_content: "old base" });
  const stale = render({ content: "new server content" });
  assert.match(stale, /local edit/);
  assert.match(stale, /上下文已有更新/);
  assert.match(stale, /type="submit" class="btn primary" disabled=""/);
  const busy = render({ content: "old base", disabled: true });
  assert.match(busy, /本轮执行结束后可以保存修改/);
  assert.match(busy, /type="submit" class="btn primary" disabled=""/);
  assert.equal(drafts.readDraft(key).expected_content, "old base");
});

test("saving an assistant message keeps pose and choices in chat messages while stripping them from document context cache", async () => {
  const fullReply = "更新后的正文\n<pose>保留在界面的姿态</pose>\n<choices>\n1. \u3010继续\u3011向前走\n</choices>";
  drafts.writeDraft(key, { content: fullReply, expected_content: "original" });
  render();
  await mutation.onMutate();
  const result = await mutation.mutationFn();
  await mutation.onSuccess(result);
  assert.equal(savedMessages.items[1].content, fullReply);
  assert.equal(JSON.parse(savedDocument).messages[0].content, "更新后的正文");
});
