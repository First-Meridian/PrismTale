import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import * as apiModule from "../src/lib/api.ts";
import * as ids from "../src/lib/ids.ts";
import { splitMessageContent } from "../src/lib/messageContent.ts";
import { UNFROZEN_FIELDS } from "../src/lib/presetStructure.ts";
import { useStreamStore } from "../src/stores/stream.ts";

const source = readFileSync(new URL("../src/lib/chatTurn.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const mod = { exports: {} };
new Function("require", "module", "exports", compiled)(
  (name) => (name === "./api" ? apiModule : name === "./ids" ? ids : { useStreamStore }),
  mod,
  mod.exports,
);
const { runChatTurn } = mod.exports;

const originalFetch = globalThis.fetch;
let nextFrame = 0;
const callbacks = new Map();
globalThis.requestAnimationFrame = (cb) => { callbacks.set(++nextFrame, cb); return nextFrame; };
globalThis.cancelAnimationFrame = (id) => callbacks.delete(id);
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

afterEach(() => {
  globalThis.fetch = originalFetch;
  callbacks.clear();
});

const flush = async () => {
  await setImmediate();
  for (const [id, cb] of callbacks) {
    callbacks.delete(id);
    cb();
  }
};

const query = {
  getQueryData: () => ({ items: [] }),
  invalidateQueries: async () => {},
};

test("splitMessageContent extracts think and thinking tags while protecting code blocks and streaming boundaries", () => {
  const parts = splitMessageContent("<think>先分析动机</think>正文内容。<thinking>补充校对</thinking>结尾。");
  assert.deepEqual(
    parts.map(({ kind, text, closed }) => ({ kind, text, closed })),
    [
      { kind: "thinking", text: "先分析动机", closed: true },
      { kind: "markdown", text: "正文内容。", closed: true },
      { kind: "thinking", text: "补充校对", closed: true },
      { kind: "markdown", text: "结尾。", closed: true },
    ],
  );

  const fenced = "```xml\n<think>code sample</think>\n```\n`<thinking>inline</thinking>`";
  assert.deepEqual(
    splitMessageContent(fenced, true).map((p) => [p.kind, p.text]),
    [["markdown", fenced]],
  );

  // Streaming partial <think> tag is held back cleanly
  const streamed = "前缀<think>正在推理</think>后文";
  for (let end = 1; end <= streamed.length; end++) {
    const out = splitMessageContent(streamed.slice(0, end), true);
    for (const part of out) {
      assert.ok(!part.text.includes("<think"), `leaked raw tag at ${end}: ${part.text}`);
      assert.ok(!part.text.includes("</think"), `leaked closing tag at ${end}: ${part.text}`);
    }
  }
});

test("reasoning_preview SSE events populate reasoningText and phase then clear on commit", async () => {
  let controller;
  globalThis.fetch = async () => new Response(new ReadableStream({ start(c) { controller = c; } }));
  const pending = runChatTurn(query, "reasoning-sess", { text: "思考一下" });
  const send = (event, data) => controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));

  send("meta", { protocol: "classic_chat" });
  send("reasoning_preview", { text: "第一步推理", reset: true });
  await flush();
  let state = useStreamStore.getState().turns["reasoning-sess"];
  assert.equal(state.reasoningText, "第一步推理");
  assert.equal(state.phase, "thinking");

  send("reasoning_preview", { text: "，第二步验证", reset: false });
  send("reply_preview", { text: "正式回答", reset: true });
  await flush();
  state = useStreamStore.getState().turns["reasoning-sess"];
  assert.equal(state.reasoningText, "第一步推理，第二步验证");
  assert.equal(state.previewText, "正式回答");
  assert.equal(state.phase, "streaming_reply");

  send("reply_committed", { message_id: "m1", reused: false });
  send("done", { message_id: "m1", cancelled: false });
  controller.close();
  await pending;

  state = useStreamStore.getState().turns["reasoning-sess"];
  assert.equal(state.phase, "done");
  assert.equal(state.reasoningText, "");
  assert.equal(state.previewText, "");
});

test("dynamic worldbook slots default to unfrozen in preset structure", () => {
  assert.ok(UNFROZEN_FIELDS.has("world_info_before"));
  assert.ok(UNFROZEN_FIELDS.has("world_info_after"));
});
