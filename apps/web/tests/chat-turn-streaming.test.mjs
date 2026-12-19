import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import * as apiModule from "../src/lib/api.ts";
import * as ids from "../src/lib/ids.ts";
import { useStreamStore } from "../src/stores/stream.ts";

const source = readFileSync(new URL("../src/lib/chatTurn.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const mod = { exports: {} };
new Function("require", "module", "exports", compiled)(
  (name) => name === "./api" ? apiModule : name === "./ids" ? ids : { useStreamStore }, mod, mod.exports);
const { runChatTurn } = mod.exports;
const originalFetch = globalThis.fetch;
const originalStorage = globalThis.localStorage;
let nextFrame = 0;
const callbacks = new Map();
globalThis.requestAnimationFrame = (callback) => { callbacks.set(++nextFrame, callback); return nextFrame; };
globalThis.cancelAnimationFrame = (id) => callbacks.delete(id);
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
afterEach(() => { globalThis.fetch = originalFetch; callbacks.clear(); });
const flush = async () => {
  await setImmediate();
  for (const [id, callback] of callbacks) { callbacks.delete(id); callback(); }
};
const query = { getQueryData: ([kind]) => kind === "session" ? { document_mode: true } : { items: [] },
  invalidateQueries: async () => {} };

test("document lifecycle keeps preview through the tool call then replaces it with saved content", async () => {
  let controller;
  globalThis.fetch = async () => new Response(new ReadableStream({ start(value) { controller = value; } }));
  const pending = runChatTurn(query, "live-preview", { text: "question" });
  const send = (event, data) => controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  send("meta", { protocol: "tool_context" });
  send("reply_preview", { text: "draft", reset: true });
  await flush();
  assert.equal(useStreamStore.getState().turns["live-preview"].previewText, "draft");
  send("tool_call", { id: "write", name: "submit_reply", args: null });
  await flush();
  const writing = useStreamStore.getState().turns["live-preview"];
  assert.equal(writing.previewText, "draft");
  assert.equal(writing.tools[0].preamble, undefined);
  assert.equal(writing.phase, "writing_reply");
  send("delta", { text: "saved body" });
  await flush();
  assert.equal(useStreamStore.getState().turns["live-preview"].previewText, "");
  assert.equal(useStreamStore.getState().turns["live-preview"].text, "saved body");
  send("reply_committed", { message_id: "a1", reused: false });
  send("done", { message_id: "a1", cancelled: false });
  controller.close();
  await pending;
  const done = useStreamStore.getState().turns["live-preview"];
  assert.equal(done.phase, "done");
  assert.equal(done.committedReplyId, "a1");
  assert.equal(done.previewText, "");
});

test("failure retains only an explicitly unsaved preview and the next request starts empty", async () => {
  globalThis.fetch = async () => new Response('event: reply_preview\ndata: {"text":"partial","reset":true}\n\n'
    + 'event: error\ndata: {"message":"write failed","code":"internal"}\n\n');
  await runChatTurn(query, "failed-preview", { text: "question" });
  const failed = useStreamStore.getState().turns["failed-preview"];
  assert.equal(failed.previewText, "partial");
  assert.equal(failed.phase, "error");
  assert.equal(failed.committedReplyId, undefined);
  assert.equal(failed.running, false);
  globalThis.fetch = async () => new Response('event: done\ndata: {"message_id":"a2","cancelled":false}\n\n');
  await runChatTurn(query, "failed-preview", { retryOf: "old" });
  const retried = useStreamStore.getState().turns["failed-preview"];
  assert.equal(retried.previewText, "");
  assert.equal(retried.committedReplyId, "a2");
  assert.equal(retried.error, null);
});

test("regeneration is attached to its user before any network response and survives failure and retry", async () => {
  let controller;
  const messages = [{ id: "u1", role: "user", seq: 1, content: "Original question" },
    { id: "a1", role: "assistant", seq: 2, content: "Old answer", reply_to_id: "u1" }];
  const cache = { getQueryData: ([kind]) => ({ items: kind === "messages" ? messages : [] }), invalidateQueries: async () => {} };
  globalThis.fetch = async () => new Response(new ReadableStream({ start(value) { controller = value; } }));
  const pending = runChatTurn(cache, "regenerate-inline", { messageId: "a1" });
  let state = useStreamStore.getState().turns["regenerate-inline"];
  assert.equal(state.kind, "regenerate");
  assert.equal(state.regenerating, "a1");
  assert.equal(state.userMessageId, "u1");
  assert.equal(state.pendingUser, "");
  assert.equal(state.previewText, "");
  const requestId = state.requestId;
  controller.enqueue(new TextEncoder().encode('event: reply_preview\ndata: {"text":"new partial","reset":true}\n\nevent: error\ndata: {"code":"provider_error","message":"Failed"}\n\n'));
  controller.close();
  await pending;
  state = useStreamStore.getState().turns["regenerate-inline"];
  assert.equal(state.running, false);
  assert.equal(state.userMessageId, "u1");
  assert.equal(state.regenerating, "a1");
  assert.equal(state.previewText, "new partial");
  globalThis.fetch = async () => new Response(new ReadableStream({ start(value) { controller = value; } }));
  const retry = runChatTurn(cache, "regenerate-inline", { retryOf: requestId });
  assert.equal(useStreamStore.getState().turns["regenerate-inline"].kind, "regenerate");
  assert.equal(useStreamStore.getState().turns["regenerate-inline"].userMessageId, "u1");
  controller.enqueue(new TextEncoder().encode('event: meta\ndata: {"kind":"chat","user_message_id":"u1"}\n\nevent: done\ndata: {"message_id":"a2","cancelled":false}\n\n'));
  controller.close(); await retry;
  assert.equal(useStreamStore.getState().turns["regenerate-inline"].kind, "regenerate");
  assert.equal(useStreamStore.getState().turns["regenerate-inline"].committedReplyId, "a2");
  assert.equal(messages.length, 2); // No optimistic message enters the real history.
});

test("resuming a regeneration restores its target before replay, and a normal send resets it", async () => {
  let controller;
  const cache = { getQueryData: ([kind]) => ({ items: kind === "runs" ? [{ id: "r1", kind: "regenerate", user_message_id: "u1" }] : [] }), invalidateQueries: async () => {} };
  globalThis.fetch = async () => new Response(new ReadableStream({ start(value) { controller = value; } }));
  const resume = runChatTurn(cache, "resume-regeneration", { resumeId: "r1" });
  const state = useStreamStore.getState().turns["resume-regeneration"];
  assert.equal(state.kind, "regenerate");
  assert.equal(state.userMessageId, "u1");
  controller.enqueue(new TextEncoder().encode('event: done\ndata: {"message_id":"","cancelled":true}\n\n'));
  controller.close(); await resume;
  const next = runChatTurn(cache, "resume-regeneration", { text: "Next question" });
  const normal = useStreamStore.getState().turns["resume-regeneration"];
  assert.equal(normal.kind, "chat");
  assert.equal(normal.userMessageId, undefined);
  assert.equal(normal.regenerating, null);
  assert.equal(normal.committedReplyId, undefined);
  controller.enqueue(new TextEncoder().encode('event: done\ndata: {"message_id":"a3","cancelled":false}\n\n'));
  controller.close(); await next;
});

process.on("exit", () => { globalThis.localStorage = originalStorage; });
