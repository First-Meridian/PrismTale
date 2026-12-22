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

const LUCIDE_CONTEXT_MOCK = {
  Archive: () => null,
  BookOpen: () => null,
  ChevronDown: () => null,
  ChevronRight: () => null,
  Cpu: () => null,
  FileText: () => null,
  History: () => null,
  Layers: () => null,
  LoaderCircle: () => null,
  Lock: () => null,
  LockOpen: () => null,
  MoreHorizontal: () => null,
  Navigation: () => null,
  Pencil: () => null,
  RefreshCw: () => null,
  RotateCcw: () => null,
  SlidersHorizontal: () => null,
  Sparkles: () => null,
  Square: () => null,
  Trash2: () => null,
};

test("ContextPanel opens wide settings modal, saves unsaved settings before generating summary, and syncs live updates", async () => {
  let cursor = 0;
  let refCursor = 0;
  const state = [];
  const refs = [];
  const effects = [];
  const calls = [];
  const mutations = [];

  const react = {
    ...React,
    useId: () => "ctx-test",
    useMemo: (fn) => fn(),
    useRef: (initial) => {
      const idx = refCursor++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useEffect: (fn) => {
      effects.push(fn);
    },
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

  const summaryTemplates = load("../src/lib/summaryTemplates.ts", {});
  const { ContextPanel } = load("../src/components/ContextPanel.tsx", {
    react,
    "react-router-dom": {
      Link: ({ children, to, ...props }) => React.createElement("a", { href: to, ...props }, children),
    },
    "lucide-react": LUCIDE_CONTEXT_MOCK,
    "@tanstack/react-query": {
      useQueryClient: () => ({ invalidateQueries() {} }),
      useQuery: ({ queryKey }) => {
        if (queryKey[0] === "providers") return { data: { items: [{ id: "p1", name: "主供应商", enabled: true, models: ["m"], default_model: "m" }] } };
        if (queryKey[0] === "settings") return { data: { summary_prompt_templates: summaryTemplates.FALLBACK_SUMMARY_TEMPLATES } };
        return { data: undefined };
      },
      useMutation: (opts) => {
        mutations.push(opts);
        return { isPending: false, isSuccess: false, error: null, mutate: (arg) => opts.mutationFn(arg) };
      },
    },
    "../lib/api": {
      api: {
        listProviders: async () => ({ items: [] }),
        getPreferences: async () => ({}),
        updateSession: async (sid, patch) => {
          calls.push(["updateSession", sid, patch]);
          return { id: sid, context: patch.context };
        },
        summarize: async (sid, keepTurns) => {
          calls.push(["summarize", sid, keepTurns]);
          return {};
        },
        stopSummary: async (sid) => {
          calls.push(["stopSummary", sid]);
          return { cancelling: true };
        },
        recomputeSummaryChunk: async (sid, chunkId) => {
          calls.push(["recomputeSummaryChunk", sid, chunkId]);
          return {};
        },
        patchSummaryChunk: async (sid, chunkId, body) => {
          calls.push(["patchSummaryChunk", sid, chunkId, body]);
          return { id: sid, context: {} };
        },
        deleteSummaryChunk: async (sid, chunkId) => {
          calls.push(["deleteSummaryChunk", sid, chunkId]);
          return { id: sid, context: {} };
        },
        restoreSummarySnapshot: async () => ({ session: {}, range_reset: false }),
        deleteSummarySnapshot: async () => ({}),
      },
    },
    "../lib/summaryTemplates": summaryTemplates,
    "./ChunkArchiveDialog": {
      ChunkArchiveDialog: ({ chunk }) => React.createElement("div", { "data-archive-dialog": chunk.id }, `ARCHIVE:${chunk.title}`),
    },
    "./Dialog": { Dialog: ({ children }) => React.createElement("div", null, children) },
    "./Select": { Select: () => React.createElement("div", null) },
  });

  const render = (sessionContext = { summary: "", summary_through_seq: 0, max_turns: 6 }, extraProps = {}) => {
    cursor = 0;
    refCursor = 0;
    effects.length = 0;
    mutations.length = 0;
    const out = nodes(
      ContextPanel({
        inline: true,
        session: { id: "s1", provider_id: "p1", model: "m", mode: "preset", created_at: 1, context: sessionContext },
        messages: [
          { id: "u1", role: "user", seq: 1, content: "1" },
          { id: "u2", role: "user", seq: 3, content: "2" },
        ],
        busy: false,
        onClose() {},
        ...extraProps,
      }),
    );
    while (effects.length) effects.shift()();
    return out;
  };

  // Compact sidebar: open wide settings modal via "配置" button
  let tree = render();
  const configBtn = tree.find((n) => n.type === "button" && textOf(n).includes("配置"));
  assert.ok(configBtn);
  configBtn.props.onClick();
  tree = render();

  const maxTurnsInput = tree.find((n) => n.type === "input" && n.props.placeholder === "全部历史");
  assert.ok(maxTurnsInput);
  maxTurnsInput.props.onChange({ target: { value: "4" } });
  tree = render();

  // mutations[0] = save, mutations[1] = summary
  await mutations[1].mutationFn();
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], "updateSession");
  assert.equal(calls[0][1], "s1");
  assert.equal(calls[0][2].context.max_turns, 4);
  assert.deepEqual(calls[1], ["summarize", "s1", 4]);

  // Simulate backend summary finishing while ContextPanel remains mounted inline:
  render({ summary: "刚生成的新摘要正文", summary_through_seq: 1, max_turns: 4 });
  tree = render({ summary: "刚生成的新摘要正文", summary_through_seq: 1, max_turns: 4 });
  assert.match(tree.map(textOf).join(" "), /刚生成的新摘要正文/);

  // Simulate active background auto-summary run + locked summary:
  const bgTree = render(
    { summary: "刚生成的新摘要正文", summary_through_seq: 1, max_turns: 4, summary_locked: true },
    { summaryRun: { id: "sum-1", kind: "summary", status: "running", auto: true } },
  );
  const bgText = bgTree.map(textOf).join(" ");
  assert.match(bgText, /自动摘要运行中/);
  assert.match(bgText, /停止/);
});

test("ContextPanel layered mode displays compact L1 cards, wide strategy tab controls, and archive modal", async () => {
  let cursor = 0;
  let refCursor = 0;
  const state = [];
  const refs = [];
  const effects = [];
  const calls = [];
  const mutations = [];

  const react = {
    ...React,
    useId: () => "ctx-layered",
    useMemo: (fn) => fn(),
    useRef: (initial) => {
      const idx = refCursor++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useEffect: (fn) => {
      effects.push(fn);
    },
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

  const summaryTemplates = load("../src/lib/summaryTemplates.ts", {});
  const { ContextPanel } = load("../src/components/ContextPanel.tsx", {
    react,
    "react-router-dom": {
      Link: ({ children, to, ...props }) => React.createElement("a", { href: to, ...props }, children),
    },
    "lucide-react": LUCIDE_CONTEXT_MOCK,
    "@tanstack/react-query": {
      useQueryClient: () => ({ invalidateQueries() {} }),
      useQuery: ({ queryKey }) => {
        if (queryKey[0] === "providers") return { data: { items: [{ id: "p1", name: "主供应商", enabled: true, models: ["m"], default_model: "m" }] } };
        if (queryKey[0] === "settings") return { data: { summary_mode: "layered", summary_chunk_turns: 2, summary_context_chunks: 2, summary_prompt_templates: summaryTemplates.FALLBACK_SUMMARY_TEMPLATES } };
        return { data: undefined };
      },
      useMutation: (opts) => {
        mutations.push(opts);
        return { isPending: false, isSuccess: false, error: null, mutate: (arg) => opts.mutationFn(arg) };
      },
    },
    "../lib/api": {
      api: {
        listProviders: async () => ({ items: [] }),
        getPreferences: async () => ({}),
        updateSession: async (sid, patch) => {
          calls.push(["updateSession", sid, patch]);
          return { id: sid, context: patch.context };
        },
        summarize: async (sid, opts) => {
          calls.push(["summarize", sid, opts]);
          return {};
        },
        stopSummary: async () => ({ cancelling: true }),
        recomputeSummaryChunk: async () => ({}),
        patchSummaryChunk: async () => ({ id: "s1", context: {} }),
        deleteSummaryChunk: async () => ({ id: "s1", context: {} }),
        restoreSummarySnapshot: async () => ({ session: {}, range_reset: false }),
        deleteSummarySnapshot: async () => ({}),
      },
    },
    "../lib/summaryTemplates": summaryTemplates,
    "./ChunkArchiveDialog": {
      ChunkArchiveDialog: ({ chunk }) => React.createElement("div", { "data-archive-dialog": chunk.id }, `ARCHIVE:${chunk.title}`),
    },
    "./Dialog": { Dialog: ({ children }) => React.createElement("div", null, children) },
    "./Select": { Select: () => React.createElement("div", null) },
  });

  const layeredCtx = {
    summary_mode: "layered",
    summary_chunk_turns: 2,
    summary_context_chunks: 2,
    summary_keep_turns: 1,
    summary_memory_lorebook_id: "mem-lb-1",
    summary: "主线大纲正文",
    summary_through_seq: 0,
    summary_chunks: [
      {
        id: "chk-1",
        title: "初探古塔",
        summary: "发现翡翠钥匙。",
        from_seq: 1,
        to_seq: 3,
        turn_count: 2,
        status: "active",
        dirty: true,
        lore_entry_ids: ["e1"],
      },
    ],
  };

  const render = () => {
    cursor = 0;
    refCursor = 0;
    effects.length = 0;
    mutations.length = 0;
    const out = nodes(
      ContextPanel({
        inline: true,
        session: { id: "s-layered", provider_id: "p1", model: "m", mode: "preset", created_at: 1, context: layeredCtx },
        messages: [
          { id: "u1", role: "user", seq: 1, content: "第1轮" },
          { id: "u2", role: "user", seq: 3, content: "第2轮" },
          { id: "u3", role: "user", seq: 5, content: "第3轮" },
          { id: "u4", role: "user", seq: 7, content: "第4轮" },
        ],
        busy: false,
        onClose() {},
      }),
    );
    while (effects.length) effects.shift()();
    return out;
  };

  let tree = render();
  const fullText = tree.map(textOf).join(" ");
  assert.match(fullText, /阶段小总结/);
  assert.match(fullText, /初探古塔/);
  assert.match(fullText, /需重算/);
  assert.match(fullText, /世界书 1/);
  assert.match(fullText, /记忆书/);
  assert.match(fullText, /生成下张小总结/);

  // Clicking the strategy chip opens wide modal directly on "切片与自动触发" tab
  const chipBtn = tree.find((n) => n.type === "button" && textOf(n).includes("2轮/片"));
  assert.ok(chipBtn);
  chipBtn.props.onClick();
  tree = render();

  // User adjusts adjacent reference card count (summary_context_chunks) and auto retry limit then triggers generate
  const refInput = tree.find((n) => n.type === "input" && n.props.name === "summary_context_chunks");
  assert.ok(refInput);
  refInput.props.onChange({ target: { value: "3" } });
  tree = render();
  const retryInput = tree.find((n) => n.type === "input" && n.props.name === "summary_auto_retry_limit");
  assert.ok(retryInput);
  retryInput.props.onChange({ target: { value: "5" } });
  tree = render();
  await mutations[1].mutationFn();
  assert.equal(calls[0][0], "updateSession");
  assert.equal(calls[0][2].context.summary_context_chunks, 3);
  assert.equal(calls[0][2].context.summary_auto_retry_limit, 5);
  assert.deepEqual(calls[1], ["summarize", "s-layered", { keep_turns: 1, chunk_turns: 2, action: "chunk" }]);

  // Clicking 沉淀 opens ChunkArchiveDialog outside the form
  const archiveBtn = tree.find((n) => n.type === "button" && textOf(n).includes("沉淀"));
  assert.ok(archiveBtn);
  archiveBtn.props.onClick();
  tree = render();
  const dialogNode = tree.find((n) => n.props && n.props.chunk?.id === "chk-1");
  assert.ok(dialogNode);
  assert.equal(dialogNode.props.sessionId, "s-layered");
  assert.equal(dialogNode.props.chunk.title, "初探古塔");
});

test("ContextPanel shows Catch-up All button for multi-chunk backlog and streams batch progress", async () => {
  let cursor = 0;
  let refCursor = 0;
  const state = [];
  const refs = [];
  const effects = [];
  const calls = [];
  const invalidated = [];

  const react = {
    ...React,
    useId: () => "ctx-batch",
    useMemo: (fn) => fn(),
    useRef(initial) {
      const idx = refCursor++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useEffect(fn) {
      effects.push(fn);
    },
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

  const summaryTemplates = load("../src/lib/summaryTemplates.ts", {});
  const { ContextPanel } = load("../src/components/ContextPanel.tsx", {
    react,
    "react-router-dom": {
      Link: ({ children, to, ...props }) => React.createElement("a", { href: to, ...props }, children),
    },
    "lucide-react": LUCIDE_CONTEXT_MOCK,
    "@tanstack/react-query": {
      useQueryClient: () => ({
        invalidateQueries(q) {
          invalidated.push(q.queryKey);
        },
      }),
      useQuery: ({ queryKey }) => {
        if (queryKey[0] === "providers") return { data: { items: [{ id: "p1", name: "主供应商", enabled: true, models: ["m"], default_model: "m" }] } };
        if (queryKey[0] === "settings") return { data: { summary_mode: "layered", summary_chunk_turns: 2, summary_context_chunks: 2, summary_prompt_templates: summaryTemplates.FALLBACK_SUMMARY_TEMPLATES } };
        return { data: undefined };
      },
      useMutation: (opts) => ({
        isPending: false,
        isSuccess: false,
        error: null,
        mutate: (arg) => opts.mutationFn(arg),
      }),
    },
    "../lib/api": {
      api: {
        listProviders: async () => ({ items: [] }),
        getPreferences: async () => ({}),
        updateSession: async (sid, patch) => ({ id: sid, context: patch.context }),
        summarize: async (sid, opts) => {
          calls.push(["summarize", sid, opts]);
          return {};
        },
        stopSummary: async () => ({ cancelling: true }),
        recomputeSummaryChunk: async () => ({}),
        patchSummaryChunk: async () => ({ id: "s1", context: {} }),
        deleteSummaryChunk: async () => ({ id: "s1", context: {} }),
        restoreSummarySnapshot: async () => ({ session: {}, range_reset: false }),
        deleteSummarySnapshot: async () => ({}),
      },
    },
    "../lib/summaryTemplates": summaryTemplates,
    "./ChunkArchiveDialog": { ChunkArchiveDialog: () => null },
    "./Dialog": { Dialog: ({ children }) => React.createElement("div", null, children) },
    "./Select": { Select: () => React.createElement("div", null) },
  });

  const renderWith = (summaryRun) => {
    cursor = 0;
    refCursor = 0;
    effects.length = 0;
    const out = nodes(
      ContextPanel({
        inline: true,
        session: {
          id: "s-batch",
          provider_id: "p1",
          model: "m",
          mode: "preset",
          created_at: 1,
          context: {
            summary_mode: "layered",
            summary_chunk_turns: 2,
            summary_keep_turns: 1,
            summary: "",
            summary_through_seq: 0,
            summary_chunks: [],
          },
        },
        messages: [
          { id: "u1", role: "user", seq: 1, content: "第1轮" },
          { id: "u2", role: "user", seq: 3, content: "第2轮" },
          { id: "u3", role: "user", seq: 5, content: "第3轮" },
          { id: "u4", role: "user", seq: 7, content: "第4轮" },
          { id: "u5", role: "user", seq: 9, content: "第5轮" },
          { id: "u6", role: "user", seq: 11, content: "第6轮" },
        ],
        busy: false,
        summaryRun,
        onClose() {},
      }),
    );
    while (effects.length) effects.shift()();
    return out;
  };

  // 5 uncovered turns / 2 turns per chunk -> 2 full chunks backlog: shows both 生成下张 and 补齐全部 (2张)
  const idleTree = renderWith(undefined);
  const idleText = idleTree.map(textOf).join(" ");
  assert.match(idleText, /生成下张/);
  assert.match(idleText, /补齐全部/);
  assert.match(idleText, /2张/);
  const catchUpBtn = idleTree.find((n) => n.type === "button" && textOf(n).includes("补齐全部"));
  assert.ok(catchUpBtn);
  await catchUpBtn.props.onClick();
  assert.deepEqual(calls[0], ["summarize", "s-batch", { keep_turns: 1, chunk_turns: 2, action: "chunk_all" }]);

  // Active batch run shows progress 2/3 and invalidates session/context when batch_done increments
  const runningTree1 = renderWith({ id: "run-b1", kind: "summary", status: "running", batch_done: 1, batch_total: 3 });
  const runText = runningTree1.map(textOf).join(" ");
  assert.match(runText, /补齐小总结 2\/3/);
  assert.match(runText, /每完成一张立即入库/);
  invalidated.length = 0;
  renderWith({ id: "run-b1", kind: "summary", status: "running", batch_done: 2, batch_total: 3 });
  assert.ok(invalidated.some((k) => k[0] === "session" && k[1] === "s-batch"));
  assert.ok(invalidated.some((k) => k[0] === "context" && k[1] === "s-batch"));
});

test("ConversationDocument renders summary card in conversation view when summary exists", () => {
  let cursor = 0;
  const state = [];
  const react = {
    ...React,
    useMemo: (fn) => fn(),
    useState(initial) {
      const idx = cursor++;
      if (!(idx in state)) state[idx] = typeof initial === "function" ? initial() : initial;
      return [state[idx], (val) => { state[idx] = typeof val === "function" ? val(state[idx]) : val; }];
    },
  };
  const { ConversationDocument } = load("../src/components/ConversationDocument.tsx", {
    react,
    "lucide-react": { FileText: () => null, RefreshCw: () => null, X: () => null },
    "@tanstack/react-query": {
      useQuery: () => ({
        data: JSON.stringify({
          summary: "前情提要：主角抵达北境要塞。",
          messages: [{ id: "u2", role: "user", content: "推开大门" }],
        }),
        isLoading: false,
        isFetching: false,
        error: null,
        refetch() {},
      }),
    },
    "../lib/api": { api: {} },
    "../lib/messageStats": { messageStats: () => ({ tokens: 42 }) },
    "./Markdown": {
      CopyButton: ({ label }) => React.createElement("button", null, label ?? "复制"),
      Markdown: ({ text }) => React.createElement("div", null, text),
    },
    "./MessageStats": { MessageStats: () => null },
    "./ReplyNormalizationNote": { ReplyNormalizationNote: () => null },
    "./DeferredMessageBody": { DeferredMessageBody: ({ children }) => children },
  });

  const root = ConversationDocument({
    inline: true,
    sessionId: "s1",
    busy: false,
    messages: [{ id: "u2", role: "user", content: "推开大门", selected: true }],
    onClose() {},
  });
  const text = textOf(root);
  assert.match(text, /含较早摘要/);
  assert.match(text, /较早历史摘要/);
  assert.ok(nodes(root).some((node) => node.props?.text === "前情提要：主角抵达北境要塞。"));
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
    { id: "l3", turn: 3, kind: "summary", status: "done", prompt_tokens: 180, completion_tokens: 60, latency_ms: 210, pruned: false },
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

  // Initial render shows cached_tokens on #2, 已精简报文 badge on #1, and 摘要 badge on #3:
  let root = render();
  assert.match(textOf(root), /缓存 120/);
  assert.match(textOf(root), /已精简报文/);
  assert.match(textOf(root), /摘要/);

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
