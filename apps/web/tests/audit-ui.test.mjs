import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import ts from "typescript";
import { applyPostprocessRules, stripAssistantUiTags } from "../src/lib/messageContent.ts";

const require = createRequire(import.meta.url);
function load(path, dependencies) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)((name) => dependencies[name] ?? require(name), mod, mod.exports);
  return mod.exports;
}
const nodes = (node) =>
  React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(nodes)] : [];
const textOf = (node) =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : React.isValidElement(node)
      ? React.Children.toArray(node.props.children).map(textOf).join("")
      : "";

test("custom strip_tags and postprocess regex scopes work identically for prompt and display channels", () => {
  const postprocess = {
    strip_tags: ["pose", "status_bar"],
    rules: [
      { id: "r1", name: "Prompt tag", find: "/\\[MEM:(.*?)\\]/g", replace: "($1)", scope: "prompt", enabled: true },
      { id: "r2", name: "Display polish", find: "/【旁白】/g", replace: "✦ 旁白：", scope: "display", enabled: true },
      { id: "r3", name: "Both", find: "/teh/gi", replace: "the", scope: "both", enabled: true },
    ],
  };
  const raw = "<pose>动作</pose>\n<status_bar>HP 99</status_bar>\n【旁白】Teh wind [MEM:north].";

  // Prompt channel strips configured tags + applies prompt & both rules, leaving display-only untouched:
  assert.equal(stripAssistantUiTags(raw, postprocess), "【旁白】the wind (north).");

  // Display channel applies display & both rules, leaving prompt-only untouched:
  assert.equal(
    applyPostprocessRules("【旁白】Teh wind [MEM:north].", postprocess, "display"),
    "✦ 旁白：the wind [MEM:north].",
  );
});

test("ContextPanel saves unsaved context settings before generating summary", async () => {
  let cursor = 0;
  const state = [];
  const calls = [];
  const mutations = [];

  const react = {
    ...React,
    useState(initial) {
      const idx = cursor++;
      if (!(idx in state)) state[idx] = typeof initial === "function" ? initial() : initial;
      return [
        state[idx],
        (val) => {
          state[idx] = typeof val === "function" ? val(state[idx]) : val;
        },
      ];
    },
  };

  const { ContextPanel } = load("../src/components/ContextPanel.tsx", {
    react,
    "@tanstack/react-query": {
      useQueryClient: () => ({ invalidateQueries() {} }),
      useMutation: (opts) => {
        mutations.push(opts);
        return { isPending: false, error: null, mutate: () => opts.mutationFn() };
      },
    },
    "../lib/api": {
      api: {
        updateSession: async (sid, patch) => {
          calls.push(["updateSession", sid, patch]);
          return {};
        },
        summarize: async (sid, keepTurns) => {
          calls.push(["summarize", sid, keepTurns]);
          return {};
        },
      },
    },
    "./Dialog": { Dialog: ({ children }) => React.createElement("div", null, children) },
    "./Select": { Select: () => React.createElement("div", null) },
  });

  const render = () => {
    cursor = 0;
    mutations.length = 0;
    return nodes(
      ContextPanel({
        session: { id: "s1", model: "m", mode: "preset", created_at: 1, context: { summary: "", summary_through_seq: 0, max_turns: 6 } },
        messages: [
          { id: "u1", role: "user", seq: 1, content: "1" },
          { id: "u2", role: "user", seq: 3, content: "2" },
        ],
        busy: false,
        onClose() {},
      }),
    );
  };

  let tree = render();
  const maxTurnsInput = tree.find((n) => n.type === "input" && n.props.placeholder === "全部历史");
  maxTurnsInput.props.onChange({ target: { value: "4" } });
  tree = render();

  // mutations[0] = save, mutations[1] = summary
  await mutations[1].mutationFn();
  assert.deepEqual(calls, [
    ["updateSession", "s1", { context: { summary: "", summary_through_seq: 0, max_turns: 4 } }],
    ["summarize", "s1", 4],
  ]);
});

test("Inspector displays pruned badge/notice, cached tokens, and structured message cards", () => {
  let cursor = 0;
  const state = [];
  const react = {
    ...React,
    useState(initial) {
      const idx = cursor++;
      if (!(idx in state)) state[idx] = typeof initial === "function" ? initial() : initial;
      return [
        state[idx],
        (val) => {
          state[idx] = typeof val === "function" ? val(state[idx]) : val;
        },
      ];
    },
  };

  const logItems = [
    { id: "l1", turn: 1, status: "done", prompt_tokens: 100, completion_tokens: 50, latency_ms: 300, pruned: true },
    { id: "l2", turn: 2, status: "done", prompt_tokens: 240, completion_tokens: 80, cached_tokens: 120, latency_ms: 450, pruned: false },
  ];
  const logDetails = {
    l1: { id: "l1", turn: 1, status: "done", pruned: true, request: { pruned: true }, assemble_report: { chars: 512 } },
    l2: {
      id: "l2",
      turn: 2,
      status: "done",
      pruned: false,
      request: {
        model: "gpt-test",
        tools_mode: "native",
        params: { temperature: 0.4 },
        messages: [
          { role: "system", content: "系统提示", sources: ["核心设定"] },
          { role: "user", content: "玩家行动" },
        ],
      },
    },
  };

  const { Inspector } = load("../src/components/Inspector.tsx", {
    react,
    "@tanstack/react-query": {
      useQuery: ({ queryKey, enabled }) => {
        if (queryKey[0] === "logs") return { data: { items: logItems }, isLoading: false, error: null };
        if (queryKey[0] === "log") {
          return { data: enabled ? logDetails[queryKey[1]] : undefined, isLoading: false, error: null };
        }
        return { data: undefined, isLoading: false, error: null };
      },
    },
    "../lib/api": { api: {} },
    "./Markdown": { CopyButton: () => React.createElement("button", null, "复制") },
  });

  const render = () => {
    cursor = 0;
    return Inspector({ sessionId: "s1" });
  };

  // Initial render shows cached_tokens on #2 and 已精简报文 badge on #1:
  let root = render();
  assert.match(textOf(root), /缓存 120/);
  assert.match(textOf(root), /已精简报文/);

  // Open turn #1 (pruned) -> shows pruned notice:
  state[0] = "l1";
  root = render();
  assert.match(textOf(root), /自动精简/);
  assert.match(textOf(root), /512/);

  // Open turn #2 (full payload) -> shows structured cards with sources and temperature:
  state[0] = "l2";
  root = render();
  assert.match(textOf(root), /分段卡片（2）/);
  assert.match(textOf(root), /温度：0\.4/);
  assert.match(textOf(root), /核心设定/);
});
