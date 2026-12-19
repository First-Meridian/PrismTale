import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { EMPTY_TURN } from "../src/stores/stream.ts";

const source = readFileSync(new URL("../src/components/DocumentProgress.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const mod = { exports: {} };
new Function("require", "module", "exports", compiled)(createRequire(import.meta.url), mod, mod.exports);
const { DocumentProgress } = mod.exports;

const savedRun = { id: "r1", document_mode: true, user_message_id: "u1", message_id: "a1", status: "done" };
const render = (turn, run, busy = false) => renderToStaticMarkup(React.createElement(DocumentProgress, {
  turn: { ...EMPTY_TURN, ...turn }, run, busy,
}));

test("a new write never borrows the preceding run's successful write", () => {
  const html = render({ requestId: "r2", running: true, documentMode: true, phase: "writing_document" }, savedRun, true);
  assert.match(html, /正在保存用户消息/);
  assert.doesNotMatch(html, /用户消息已保存/);
  assert.doesNotMatch(html, /本轮已完成/);
});

test("write confirmation remains visible while the model is generating", () => {
  const html = render({ requestId: "r2", running: true, documentMode: true, phase: "composing_document_reply",
    inputSaved: { request_id: "r2", user_message_id: "u2", reused: false } }, savedRun, true);
  assert.match(html, /用户消息已保存/);
  assert.match(html, /正在请求模型生成回复/);
});

test("refresh restores persisted document write confirmation and completion", () => {
  const html = render({}, savedRun);
  assert.match(html, /用户消息已保存/);
  assert.match(html, /回复已保存，本轮完成/);
  assert.doesNotMatch(html, /等待模型结束/);
});

test("unconfirmed failures never claim the document was saved", () => {
  const html = render({ requestId: "r2", documentMode: true, phase: "error", error: "connection failed" }, savedRun);
  assert.match(html, /尚未收到保存成功确认/);
  assert.doesNotMatch(html, /用户消息已保存/);
});

test("retry identifies the existing message and shows context preparation", () => {
  const html = render({ requestId: "r2", phase: "context_preparing",
    inputSaved: { request_id: "r2", user_message_id: "u1", reused: true } }, undefined, true);
  assert.match(html, /已使用原有的用户消息/);
  assert.match(html, /正在组装上下文工具消息/);
});
