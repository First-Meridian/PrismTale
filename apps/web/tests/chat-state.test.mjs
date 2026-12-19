import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { streamSse } from "../src/lib/api.ts";
import { useStreamStore } from "../src/stores/stream.ts";

const originalFetch = globalThis.fetch;
const frames = new Map();
let nextFrame = 0;
globalThis.requestAnimationFrame = (callback) => { frames.set(++nextFrame, callback); return nextFrame; };
globalThis.cancelAnimationFrame = (id) => frames.delete(id);
afterEach(() => { globalThis.fetch = originalFetch; frames.clear(); });

test("concurrent sessions keep independent text, errors and lifecycle", () => {
  const store = useStreamStore.getState();
  store.start("a", "question A"); store.start("b", "question B");
  store.append("a", "answer A"); store.append("b", "answer B");
  for (const callback of frames.values()) callback();
  store.patch("a", { error: "failed A" });
  store.finish("a");
  const b = useStreamStore.getState().turns.b;
  assert.equal(b.running, true);
  assert.equal(b.text, "answer B");
  assert.equal(b.pendingUser, "question B");
  assert.equal(b.error, null);
  assert.equal(useStreamStore.getState().turns.a.error, "failed A");
  store.finish("b");
});

test("repeated stream status notifications do not trigger history rerenders", () => {
  const store = useStreamStore.getState();
  store.start("no-op-stream");
  store.patch("no-op-stream", { phase: "streaming_reply" });
  const state = useStreamStore.getState();
  let updates = 0;
  const unsubscribe = useStreamStore.subscribe(() => updates++);
  try {
    for (let index = 0; index < 100; index++) store.patch("no-op-stream", { phase: "streaming_reply" });
    assert.equal(updates, 0);
    assert.equal(useStreamStore.getState(), state);
    store.patch("no-op-stream", { phase: "writing_reply" });
    assert.equal(updates, 1);
  } finally { unsubscribe(); store.finish("no-op-stream"); }
});

test("tool preamble drains even before the animation frame is rendered", () => {
  const store = useStreamStore.getState();
  store.start("tools"); store.append("tools", "preamble");
  assert.equal(store.drain("tools"), "preamble");
  store.append("tools", "final answer");
  for (const callback of frames.values()) callback();
  assert.equal(useStreamStore.getState().turns.tools.text, "final answer");
  store.finish("tools");
});

function mockStream(chunks) {
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); },
  }), { headers: { "content-type": "text/event-stream" } });
}

test("SSE handles split UTF-8, CRLF and a terminal event without trailing newline", async () => {
  const bytes = new TextEncoder().encode('event: delta\r\ndata: {"text":"你好"}\r\n\r\nevent: done\r\ndata: {"message_id":"m1","cancelled":false}');
  mockStream([...bytes].map((byte) => new Uint8Array([byte])));
  let result = ""; let done;
  await streamSse("/test", {}, { onDelta: (text) => { result += text; }, onDone: (event) => { done = event; } });
  assert.equal(result, "你好");
  assert.equal(done.message_id, "m1");
});

test("an interrupted SSE stream reports failure instead of looking complete", async () => {
  mockStream([new TextEncoder().encode('event: delta\ndata: {"text":"partial"}\n\n')]);
  await assert.rejects(streamSse("/test", {}, {}), /连接已中断/);
});

test("document reply commit is followed by backend completion without model text", async () => {
  mockStream([new TextEncoder().encode('event: delta\ndata: {"text":"文档中的正文"}\n\nevent: reply_committed\ndata: {"message_id":"a1","reused":false}\n\nevent: done\ndata: {"message_id":"a1","cancelled":false}\n\n')]);
  let body = "";
  const observed = [];
  await streamSse("/test", {}, {
    onDelta: (text) => { body += text; },
    onReplyCommitted: (event) => observed.push(["committed", event]),
    onDone: (event) => observed.push(["done", event]),
  });
  assert.equal(body, "文档中的正文");
  assert.deepEqual(observed, [["committed", { message_id: "a1", reused: false }], ["done", { message_id: "a1", cancelled: false }]]);
});

test("preview chunks stay separate from committed text and do not refresh the trace", async () => {
  const raw = 'event: reply_preview\ndata: {"text":"临时🌱","reset":true}\n\n'
    + 'event: reply_preview\ndata: {"text":"正文"}\n\n'
    + 'event: delta\ndata: {"text":"保存的正文"}\n\n'
    + 'event: done\ndata: {"message_id":"a1","cancelled":false}\n\n';
  mockStream([...new TextEncoder().encode(raw)].map((byte) => new Uint8Array([byte])));
  let preview = "", body = "", activity = 0;
  await streamSse("/test", {}, {
    onReplyPreview: ({ text, reset }) => { preview = reset ? text : preview + text; },
    onDelta: (text) => { body += text; },
    onActivity: () => { activity++; },
  });
  assert.equal(preview, "临时🌱正文");
  assert.equal(body, "保存的正文");
  assert.equal(activity, 1);
});

test("committed text replaces a pending preview even before the next animation frame", () => {
  const store = useStreamStore.getState();
  store.start("preview-commit");
  store.preview("preview-commit", "partial", true);
  store.append("preview-commit", "saved");
  store.patch("preview-commit", { committedReplyId: "a1" });
  store.clearPreview("preview-commit");
  const current = useStreamStore.getState().turns["preview-commit"];
  assert.equal(current.previewText, "");
  assert.equal(current.text, "saved");
  for (const callback of frames.values()) callback();
  assert.equal(useStreamStore.getState().turns["preview-commit"].text, "saved");
  store.finish("preview-commit");
});

test("stopped previews remain available for copying but clear when the next run starts", () => {
  const store = useStreamStore.getState();
  store.start("preview-stop");
  store.preview("preview-stop", "partial", true);
  store.patch("preview-stop", { phase: "cancelled" });
  store.finish("preview-stop");
  assert.equal(useStreamStore.getState().turns["preview-stop"].previewText, "partial");
  assert.equal(useStreamStore.getState().turns["preview-stop"].text, "");
  store.start("preview-stop");
  assert.equal(useStreamStore.getState().turns["preview-stop"].previewText, "");
  store.preview("preview-stop", "old", true);
  store.preview("preview-stop", "current", true);
  for (const callback of frames.values()) callback();
  assert.equal(useStreamStore.getState().turns["preview-stop"].previewText, "current");
  store.finish("preview-stop");
});

test("document write acknowledgment precedes model metadata and survives SSE chunking", async () => {
  const ack = { request_id: "r1", user_message_id: "u1", reused: false };
  const raw = 'id: 1\nevent: input_saved\ndata: ' + JSON.stringify(ack)
    + '\n\nid: 2\nevent: meta\ndata: {"turn":1,"protocol":"tool_context"}\n\n'
    + 'event: done\ndata: {"message_id":"a1","cancelled":false}\n\n';
  const bytes = new TextEncoder().encode(raw);
  mockStream([...bytes].map((byte) => new Uint8Array([byte])));
  const observed = [];
  await streamSse("/test", {}, {
    onInputSaved: (payload) => observed.push(["written", payload]),
    onMeta: (payload) => observed.push(["model", payload.protocol]),
  });
  assert.deepEqual(observed, [["written", ack], ["model", "tool_context"]]);
});

test("starting the next turn clears the preceding document write confirmation", () => {
  const store = useStreamStore.getState();
  store.start("documents", "first");
  store.patch("documents", { inputSaved: { request_id: "first", user_message_id: "u1", reused: false } });
  store.finish("documents");
  assert.equal(useStreamStore.getState().turns.documents.inputSaved.user_message_id, "u1");
  store.start("documents", "second");
  assert.equal(useStreamStore.getState().turns.documents.inputSaved, undefined);
  store.finish("documents");
});

test("server error events reach the UI without a second disconnect error", async () => {
  mockStream([new TextEncoder().encode('event: error\ndata: {"code":"auth_error","message":"Invalid key"}\n\n')]);
  let error;
  await streamSse("/test", {}, { onError: (event) => { error = event; } });
  assert.equal(error.message, "Invalid key");
});
