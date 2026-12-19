import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import ts from "typescript";
import { api } from "../src/lib/api.ts";

const require = createRequire(import.meta.url);
function component(path, dependencies) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)((name) => dependencies[name] ?? require(name), mod, mod.exports);
  return mod.exports;
}
function nodes(node) {
  return React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(nodes)] : [];
}

test("branch action passes the displayed reply version, even when it is not selected", () => {
  let shown;
  const react = { ...React, useState: (initial) => [shown ?? initial, (next) => { shown = next; }], useEffect() {} };
  const { MessageVersions } = component("../src/components/MessageVersions.tsx", {
    react, "./Markdown": { CopyButton: () => null, Markdown: () => null },
    "../lib/guidanceSnippets": { appendGuidanceSnippet: () => "" },
    "./GuidanceSnippetBar": { GuidanceSnippetBar: () => null },
    "./MessageStats": { MessageStats: () => null }, "./ReplyNormalizationNote": { ReplyNormalizationNote: () => null },
    "./StreamingReply": { StreamingReply: () => null },
    "./DeferredMessageBody": { DeferredMessageBody: ({ children }) => children },
  });
  const MessageVersionsView = MessageVersions.type;
  const variants = [{ id: "old", content: "Old answer", reply_to_id: "u1", selected: false, excluded: true, meta: {} },
    { id: "new", content: "New answer", reply_to_id: "u1", selected: true, excluded: false, meta: {} }];
  const branched = [];
  const props = { variants, busy: false, onBranch: (id) => branched.push(id), onChoice() {}, onSelect() {}, onRegenerate() {}, onDelete() {} };
  const render = (patch = {}) => nodes(MessageVersionsView({ ...props, ...patch }));
  const branchButton = (tree) => tree.find((node) => node.type === "button" && React.Children.toArray(node.props.children).includes("从此回复开启分支"));
  branchButton(render()).props.onClick();
  render().find((node) => node.props["aria-label"] === "上一版回复").props.onClick();
  assert.equal(branchButton(render()).props.disabled, false);
  branchButton(render()).props.onClick();
  assert.deepEqual(branched, ["new", "old"]);
  for (const patch of [{ busy: true }, { variants: [{ ...variants[0], meta: { status: "cancelled" } }] },
    { variants: [{ ...variants[0], content: " " }] }, { variants: [{ ...variants[0], reply_to_id: null }] }]) {
    const button = branchButton(render(patch));
    assert.equal(button.props.disabled, true);
    button.props.onClick();
  }
  assert.deepEqual(branched, ["new", "old"]);
});

test("copy lifecycle targets the current session and opens only a successfully created conversation", async () => {
  let options, cleanup;
  const calls = [], cache = [], invalidations = [], navigations = [];
  const mutation = { isPending: false, error: null, mutate() {} };
  const { useSessionCopy } = component("../src/lib/useSessionCopy.ts", {
    react: { useRef: (value) => ({ current: value }), useEffect: (effect) => { cleanup = effect(); } },
    "react-router-dom": { useNavigate: () => (path) => navigations.push(path) },
    "@tanstack/react-query": {
      useQueryClient: () => ({ setQueryData: (...args) => cache.push(args), invalidateQueries: (query) => invalidations.push(query.queryKey) }),
      useMutation: (value) => { options = value; return mutation; },
    },
    "./api": { api: {
      duplicateSession: async (id) => { calls.push(["copy", id]); return { id: "copy", title: "Copy" }; },
      branchSession: async (id, body) => { calls.push(["branch", id, body]); return { id: "branch", title: "Branch" }; },
    } },
  });
  assert.equal(useSessionCopy("source"), mutation);
  const copied = await options.mutationFn({});
  options.onSuccess(copied);
  assert.deepEqual(calls, [["copy", "source"]]);
  assert.deepEqual(cache, [[["session", "copy"], copied]]);
  assert.deepEqual(invalidations, [["sessions"]]);
  assert.deepEqual(navigations, ["/chat/copy"]);
  const branch = await options.mutationFn({ messageId: "shown-reply" });
  cleanup();
  options.onSuccess(branch);
  assert.deepEqual(calls[1], ["branch", "source", { message_id: "shown-reply" }]);
  assert.deepEqual(navigations, ["/chat/copy"]);
  assert.deepEqual(invalidations, [["sessions"], ["sessions"]]);
});

test("copy and branch API clients send the exact endpoint and report server rejection", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url, method: init.method, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ id: "created" }), { status: 201 });
    };
    assert.equal((await api.duplicateSession("source")).id, "created");
    assert.equal((await api.branchSession("source", { message_id: "reply-2" })).id, "created");
    assert.deepEqual(calls, [
      { url: "/api/sessions/source/duplicate", method: "POST", body: {} },
      { url: "/api/sessions/source/branch", method: "POST", body: { message_id: "reply-2" } },
    ]);
    globalThis.fetch = async () => new Response(JSON.stringify({ detail: "Session is generating" }), { status: 409 });
    await assert.rejects(api.duplicateSession("source"), /Session is generating/);
    await assert.rejects(api.branchSession("source", { message_id: "reply-2" }), /Session is generating/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
