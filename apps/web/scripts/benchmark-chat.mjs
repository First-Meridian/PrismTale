// Synthetic React rendering benchmark. This measures CPU rendering work, not phone FPS.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import * as content from "../src/lib/messageContent.ts";
import * as deferred from "../src/lib/deferredMessageBody.ts";
import { indexChatMessages } from "../src/lib/chatMessages.ts";

const require = createRequire(import.meta.url);
function load(path, dependencies) {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)((name) => dependencies[name] ?? require(name), mod, mod.exports);
  return mod.exports;
}
const { Markdown } = load("../src/components/Markdown.tsx", { "../lib/messageContent": content });
const { DeferredMessageBody } = load("../src/components/DeferredMessageBody.tsx", {
  react: { ...React, useLayoutEffect() {} }, "../lib/deferredMessageBody": deferred,
});
const paragraphs = "This is a **sample reply** with narrative details and a [reference](https://example.invalid). 中文段落用于模拟手机上的多行换行和阅读。\n\n";
const body = paragraphs.repeat(28) + "```js\nexport function example(value) { return value + 1; }\n```\n";
const messages = Array.from({ length: 60 }, (_, index) => [
  { id: `u${index}`, role: "user", seq: 2 * index, content: `Question ${index}` },
  { id: `a${index}`, role: "assistant", seq: 2 * index + 1, content: body, reply_to_id: `u${index}` },
]).flat();
const index = indexChatMessages(messages);
const render = (defer) => renderToStaticMarkup(React.createElement("main", null, index.visible.map((message) =>
  React.createElement("article", { key: message.id }, message.role === "user" ? message.content :
    React.createElement(DeferredMessageBody, { text: message.content, eager: !defer || index.eager.has(message.id) },
      React.createElement(Markdown, { text: message.content }))))));
function sample(defer) {
  const started = performance.now();
  const html = render(defer);
  return { ms: Math.round(performance.now() - started), html_bytes: Buffer.byteLength(html),
    mounted_bodies: (html.match(/data-deferred-body="rendered"/g) ?? []).length,
    elements: (html.match(/<[a-z][^>]*>/g) ?? []).length };
}
render(true);
const before = [sample(false), sample(false), sample(false)].sort((a, b) => a.ms - b.ms)[1];
const after = [sample(true), sample(true), sample(true)].sort((a, b) => a.ms - b.ms)[1];
console.log(JSON.stringify({ benchmark: "synthetic-initial-react-render", replies: 60, body_chars: body.length * 60,
  full_history: before, deferred_history: after, retained_messages: index.visible.length }, null, 2));
