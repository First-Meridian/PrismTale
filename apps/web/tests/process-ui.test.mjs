import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import * as timeline from "../src/lib/runTimeline.ts";
import * as statistics from "../src/lib/messageStats.ts";
import { EMPTY_TURN } from "../src/stores/stream.ts";

let trace;
let documentText;
const require = createRequire(import.meta.url);
const query = {
  useIsMutating: () => 0,
  useQuery: ({ queryKey }) => ({ data: queryKey[0] === "run-trace" ? trace : queryKey[0] === "document" ? documentText : undefined,
    isLoading: false, isFetching: false, error: null, refetch() {} }),
  useQueryClient: () => ({ invalidateQueries() {} }),
};
function component(path) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const mod = { exports: {} };
  const load = (name) => name === "@tanstack/react-query" ? query : name === "../lib/api" ? { api: {} }
    : name === "../lib/messageStats" ? statistics : name === "./MessageStats" ? { MessageStats }
    : name === "../lib/guidanceSnippets" ? { appendGuidanceSnippet: () => "" }
    : name === "./GuidanceSnippetBar" ? { GuidanceSnippetBar: () => null }
    : name === "./ReplyNormalizationNote" ? { ReplyNormalizationNote }
    : name === "./StreamingReply" ? { StreamingReply }
    : name === "./DeferredMessageBody" ? { DeferredMessageBody: ({ children }) => children }
    : name === "../lib/runTimeline" ? timeline : name === "./Markdown" ? {
      Markdown: ({ text }) => React.createElement("p", null, text), CopyButton: () => React.createElement("button", null, "复制原文"),
    } : require(name);
  new Function("require", "module", "exports", code)(load, mod, mod.exports);
  return mod.exports;
}
const { MessageStats } = component("../src/components/MessageStats.tsx");
const { ReplyNormalizationNote } = component("../src/components/ReplyNormalizationNote.tsx");
const { StreamingReply } = component("../src/components/StreamingReply.tsx");
const { MessageVersions } = component("../src/components/MessageVersions.tsx");
const { RunTimeline, TurnActivity } = component("../src/components/RunTimeline.tsx");
const { ConversationDocument } = component("../src/components/ConversationDocument.tsx");
const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));
const event = (id, type, data) => ({ id, event: type, data, created_at: 1000 + id });

test("timeline shows committed tool details and completion as the run cache refreshes", () => {
  const run = { id: "r1", status: "running", document_mode: true, kind: "chat", created_at: 1 };
  trace = { run: { ...run, status: "done" }, events: [event(1, "input_saved", {}), event(2, "context_prepared", { message_count: 3, position: 2, message_ids: ["u1", "a1", "u2"] }),
    event(3, "tool_call", { id: "write", name: "submit_reply", args: null }),
    event(4, "reply_committed", { message_id: "a2" }), event(5, "done", { message_id: "a2", cancelled: false })] };
  const html = render(RunTimeline, { sessionId: "s", run, onDocument() {} });
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /submit_reply/);
  assert.match(html, /查看本轮实际发送的上下文/);
  assert.match(html, /正文已可阅读/);
  assert.match(html, /本轮已完成/);
  assert.doesNotMatch(html, /等待模型结束确认/);
});

test("past runs default to a collapsed row with an explicit terminal status", () => {
  const run = { id: "r1", status: "cancelled", kind: "chat", created_at: 1 };
  trace = { run, events: [] };
  const html = render(RunTimeline, { sessionId: "s", run, onDocument() {} });
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /已停止/);
  assert.doesNotMatch(html, /trace-steps/);
});

test("streaming document replies visibly distinguish previews from saved content", () => {
  const turn = { ...EMPTY_TURN, running: true, documentMode: true, previewText: "Live draft", phase: "streaming_reply" };
  const active = render(StreamingReply, { turn, busy: true });
  assert.match(active, /Live draft/);
  assert.match(active, /尚未提交/);
  const stopped = render(StreamingReply, { turn: { ...turn, running: false, phase: "cancelled" }, busy: false });
  assert.match(stopped, /Live draft/);
  assert.match(stopped, /这部分内容未保存为正式回复/);
  assert.doesNotMatch(stopped, /animate-spin/);
  const committed = render(StreamingReply, { turn: { ...turn, previewText: "", text: "Saved body", committedReplyId: "a1", phase: "done" }, busy: true });
  assert.match(committed, /回复已保存/);
  assert.match(committed, /Saved body/);
  assert.doesNotMatch(committed, /Live draft/);
});

test("document view orders regenerated replies by their user message and skips unselected versions", () => {
  const rows = [{ id: "u1", role: "user", content: "question one" },
    { id: "a1", role: "assistant", content: "obsolete answer", reply_to: "u1" },
    { id: "u2", role: "user", content: "question two" },
    { id: "a2", role: "assistant", content: "replacement answer", reply_to: "u1" }];
  documentText = JSON.stringify({ messages: rows });
  const html = render(ConversationDocument, { sessionId: "s", busy: true,
    messages: [{ id: "a1", selected: false }, { id: "a2", selected: true }], onClose() {} });
  assert.ok(html.indexOf("question one") < html.indexOf("replacement answer"));
  assert.ok(html.indexOf("replacement answer") < html.indexOf("question two"));
  assert.doesNotMatch(html, /obsolete answer/);
  assert.match(html, /JSON 数据/);
  assert.match(html, /自动更新中/);
});

test("context sidebar is read-only and displays revision badges without inline edit buttons", () => {
  documentText = JSON.stringify({ messages: [{ id: "a1", role: "assistant", content: "edited document" }] });
  const props = { sessionId: "s", messages: [{ id: "a1", selected: true, content: "edited document", context_revision: 1 }], onClose() {} };
  const readonlyView = render(ConversationDocument, { ...props, busy: false });
  assert.doesNotMatch(readonlyView, /编辑正文/);
  assert.match(readonlyView, /上下文已修改/);
  assert.match(readonlyView, /edited document/);
  assert.match(readonlyView, /聊天窗口点击消息下方的「编辑」/);
});

test("only repaired replies show a persistent explanation below the reply body", () => {
  const repaired = { id: "a1", content: "Normalized body\nNext line", selected: true,
    meta: { newline_normalization: { version: 1, kind: "escaped_newlines", count: 3 } } };
  const props = { busy: false, onSelect() {}, onRegenerate() {}, onDelete() {}, onChoice() {}, choicesDisabled: false };
  const html = render(MessageVersions, { ...props, variants: [repaired] });
  assert.match(html, /已兼容换行/);
  assert.match(html, /保存时将 3 处转义换行转换为实际换行/);
  assert.ok(html.indexOf("Normalized body") < html.indexOf("已兼容换行"));
  const regular = { ...repaired, id: "a2", meta: {}, content: "Normal body" };
  assert.doesNotMatch(render(MessageVersions, { ...props, variants: [{ ...repaired, selected: false }, regular] }), /已兼容换行/);
  for (const value of [undefined, null, {}, { kind: "escaped_newlines", count: 0 }, { kind: "escaped_newlines", count: "3" }, { kind: "unknown", count: 3 }]) {
    assert.equal(render(ReplyNormalizationNote, { meta: { newline_normalization: value } }), "");
  }
  documentText = JSON.stringify({ messages: [{ id: repaired.id, role: "assistant", content: repaired.content }] });
  assert.match(render(ConversationDocument, { sessionId: "s", messages: [repaired], busy: false, onClose() {} }), /已兼容换行/);
});

test("newline notes distinguish literal escapes from extra slashes and do not claim old replies were rewritten", () => {
  const meta = { newline_normalization: { version: 2, kind: "escaped_newlines", count: 2,
    escaped_newlines: 0, backslash_linebreaks: 2, applied_on: "read" } };
  const html = render(ReplyNormalizationNote, { meta });
  assert.match(html, /已移除 2 处换行前多余的反斜杠/);
  assert.doesNotMatch(html, /转义换行|保存时/);
  const mixed = render(ReplyNormalizationNote, { meta: { newline_normalization: { ...meta.newline_normalization,
    count: 5, escaped_newlines: 3, applied_on: "save" } } });
  assert.match(mixed, /已将 3 处转义换行转换为实际换行；已移除 2 处换行前多余的反斜杠/);
});

test("pending regeneration shows an empty new version immediately, with stopped and failed states", () => {
  const variant = { id: "old", content: "OLD ANSWER MUST STAY ON ITS OWN PAGE", selected: true, reply_to_id: "u1", meta: {} };
  const turn = { ...EMPTY_TURN, kind: "regenerate", requestId: "r", userMessageId: "u1", running: true, phase: "preparing" };
  const regeneration = { key: "r", userMessageId: "u1", busy: true, turn };
  const props = { variants: [variant], regeneration, busy: true, onChoice() {}, onBranch() {}, onSelect() {}, onRegenerate() {}, onDelete() {} };
  const pending = render(MessageVersions, props);
  assert.match(pending, /新回复版本/);
  assert.match(pending, /等待模型生成新版本/);
  assert.match(pending, /2 \/ 2/);
  assert.doesNotMatch(pending, /OLD ANSWER/);
  const cancelled = render(MessageVersions, { ...props, busy: false, regeneration: { ...regeneration, busy: false, turn: { ...turn, running: false, phase: "cancelled" } } });
  assert.match(cancelled, /已停止 · 未提交/);
  assert.match(cancelled, /本次未生成正式回复/);
  assert.doesNotMatch(cancelled, /animate-spin|thinking-dots/);
  const failed = render(MessageVersions, { ...props, regeneration: { ...regeneration, busy: false,
    turn: { ...turn, running: false, phase: "error", error: "Failed", previewText: "UNSAVED PARTIAL" } } });
  assert.match(failed, /UNSAVED PARTIAL/);
  assert.match(failed, /生成失败 · 未提交/);
  assert.match(failed, /未保存为正式回复/);
});

test("execution placeholder below the user is replaced by the actual run without showing an old run twice", () => {
  const old = { id: "old", user_message_id: "u1", status: "done", kind: "chat", created_at: 1 };
  const active = { id: "new", user_message_id: "u1", status: "running", kind: "regenerate", created_at: 2 };
  const pending = React.createElement("p", null, "PREPARING_REGENERATION");
  let html = render(TurnActivity, { sessionId: "s", userMessageId: "u1", recentRuns: [old], pending, pendingRunId: "new", onDocument() {} });
  assert.match(html, /PREPARING_REGENERATION/);
  assert.doesNotMatch(html, /run-timeline/);
  trace = { run: active, events: [] };
  html = render(TurnActivity, { sessionId: "s", userMessageId: "u1", recentRuns: [active, old], pending, pendingRunId: "new", onDocument() {} });
  assert.doesNotMatch(html, /PREPARING_REGENERATION/);
  assert.equal((html.match(/class="run-timeline /g) || []).length, 1);
  assert.match(html, /重新生成过程/);
});

test("assistant message stats display generation duration and timestamp alongside token estimate", () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const assistantMsg = {
    id: "a_stats",
    role: "assistant",
    seq: 2,
    content: "这是一段完整的助手回复正文。",
    created_at: nowSec,
    reply_to_id: "u1",
    selected: true,
    excluded: false,
    meta: { provider_name: "OpenAI", model: "gpt-test", status: "done", latency_ms: 12430 },
  };
  const html = render(MessageVersions, {
    variants: [assistantMsg],
    busy: false,
    choicesDisabled: false,
    onChoice() {},
    onBranch() {},
    onSelect() {},
    onRegenerate() {},
    onDelete() {},
  });
  assert.match(html, /14 字/);
  assert.match(html, /tokens/);
  assert.match(html, /耗时 12\.4 秒/);
  assert.match(html, /<time dateTime="/);

  // Plain MessageStats (used on user messages) omits duration and timestamp when not passed:
  const userStatsHtml = render(MessageStats, { text: "用户提问" });
  assert.match(userStatsHtml, /4 字/);
  assert.doesNotMatch(userStatsHtml, /耗时/);
  assert.doesNotMatch(userStatsHtml, /<time/);
});
