import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import ts from "typescript";
import { buildSandboxedSrcdoc, splitMessageContent, stripAssistantUiTags } from "../src/lib/messageContent.ts";
import { regenerationView } from "../src/lib/regeneration.ts";
import * as guidanceSnippets from "../src/lib/guidanceSnippets.ts";
import { EMPTY_TURN } from "../src/stores/stream.ts";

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

function nodes(node) {
  return React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(nodes)] : [];
}

function harness() {
  let cursor = 0;
  const state = [];
  return {
    render(fn) { cursor = 0; return fn(); },
    react: {
      ...React,
      useState(initial) {
        const idx = cursor++;
        if (!(idx in state)) state[idx] = typeof initial === "function" ? initial() : initial;
        return [state[idx], (v) => { state[idx] = typeof v === "function" ? v(state[idx]) : v; }];
      },
      useRef(v) { const idx = cursor++; return state[idx] ??= { current: v }; },
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
      useEffect() {},
      useLayoutEffect() {},
    },
  };
}

const msg = (id, role, content, seq, more = {}) => ({
  id, role, content, seq, meta: {}, selected: true, excluded: false, created_at: 1, ...more,
});

test("buildSandboxedSrcdoc exposes L3 TavernHelper RPC bridge while keeping strict CSP", () => {
  const doc = buildSandboxedSrcdoc("<div id='card'></div><script>window.TavernHelper.getVariables()</script>", "dark", "frame_mvu", false);
  assert.match(doc, /prismtale:rpc_request/);
  assert.match(doc, /prismtale:rpc_response/);
  assert.match(doc, /window\.TavernHelper=tavernHelper/);
  assert.match(doc, /getVariables:/);
  assert.match(doc, /replaceVariables:/);
  assert.match(doc, /insertOrAssignVariables:/);
  assert.match(doc, /updateVariablesWith:/);
  assert.match(doc, /getChatMessages:/);
  assert.match(doc, /default-src 'none'/);
  assert.match(doc, /img-src data: blob:/);
});

test("regenerationView attaches continue runs in-place for normal turns and Floor 0 greetings", () => {
  const msgs = [
    msg("g0", "assistant", "开场白第一句，", 1, { meta: { greeting: true } }),
    msg("u1", "user", "推开门", 2),
    msg("a1", "assistant", "雨点落在石阶上，", 3, { reply_to_id: "u1" }),
  ];

  // Normal turn continue
  const contTurn = {
    ...EMPTY_TURN,
    running: true,
    kind: "continue",
    userMessageId: "u1",
    regenerating: "a1",
    requestId: "run_cont_1",
    phase: "streaming_reply",
    previewText: "雨点落在石阶上，他走了进去。",
  };
  const view1 = regenerationView(msgs, contTurn, []);
  assert.ok(view1);
  assert.equal(view1.userMessageId, "u1");
  assert.equal(view1.busy, true);

  // Server-resumed continue run
  const viewResumed = regenerationView(msgs, EMPTY_TURN, [
    { id: "run_cont_2", user_message_id: "u1", kind: "continue", status: "running", created_at: 1 },
  ]);
  assert.ok(viewResumed);
  assert.equal(viewResumed.userMessageId, "u1");
  assert.equal(viewResumed.turn.kind, "continue");

  // Floor 0 greeting continue (no reply_to_id)
  const greetingTurn = {
    ...EMPTY_TURN,
    running: true,
    kind: "continue",
    userMessageId: "g0",
    regenerating: "g0",
    requestId: "run_cont_g0",
    phase: "running",
  };
  const viewGreeting = regenerationView(msgs, greetingTurn, []);
  assert.ok(viewGreeting);
  assert.equal(viewGreeting.userMessageId, "g0");
});

test("MessageVersions renders Continue, Hide/Restore Context controls, and continue guidance badge", () => {
  const h = harness();
  const continued = [];
  const toggled = [];
  const { MessageVersions } = load("../src/components/MessageVersions.tsx", {
    react: h.react,
    "./StreamingReply": { StreamingReply: () => null },
    "./Markdown": { Markdown: () => null, CopyButton: () => null },
    "../lib/guidanceSnippets": guidanceSnippets,
    "./GuidanceSnippetBar": { GuidanceSnippetBar: () => null },
    "./MessageStats": { MessageStats: () => null },
    "./ReplyNormalizationNote": { ReplyNormalizationNote: () => null },
    "./DeferredMessageBody": { DeferredMessageBody: ({ children }) => children },
  });

  const v1 = msg("a1", "assistant", "初稿回复。", 2, {
    reply_to_id: "u1",
    selected: true,
    excluded: false,
    meta: { guidance: { kind: "continue", text: "从上文末尾无缝续写" } },
  });

  const render = (variant) =>
    nodes(
      h.render(() =>
        MessageVersions.type({
          variants: [variant],
          busy: false,
          choicesDisabled: false,
          onChoice() {},
          onBranch() {},
          onDelete() {},
          onSelect() {},
          onRegenerate() {},
          onContinue: (id) => continued.push(id),
          onToggleExclude: (m) => toggled.push(m.id),
        }),
      ),
    );

  const tree = render(v1);
  const badges = tree.filter((n) => n.props.className === "badge").map((n) => React.Children.toArray(n.props.children).join(""));
  assert.ok(badges.includes("续写版本"));

  const contBtn = tree.find((n) => n.type === "button" && React.Children.toArray(n.props.children).includes("续写"));
  assert.ok(contBtn);
  contBtn.props.onClick();
  assert.deepEqual(continued, ["a1"]);

  const hideBtn = tree.find((n) => n.type === "button" && React.Children.toArray(n.props.children).includes("隐藏上下文"));
  assert.ok(hideBtn);
  hideBtn.props.onClick();
  assert.deepEqual(toggled, ["a1"]);

  // Hidden message switches label to 恢复上下文 and shows 已隐藏 badge
  const treeHidden = render({ ...v1, excluded: true });
  const badgesHidden = treeHidden.filter((n) => n.props.className === "badge").map((n) => React.Children.toArray(n.props.children).join(""));
  assert.ok(badgesHidden.includes("已隐藏 · 未纳入上下文"));
  assert.ok(treeHidden.find((n) => n.type === "button" && React.Children.toArray(n.props.children).includes("恢复上下文")));
});

test("splitMessageContent folds UpdateVariable blocks and stripAssistantUiTags excludes them from prompt history", () => {
  const raw = "激战过后。\n<UpdateVariable>\n_.add('stat_data.hp', -30);\n</UpdateVariable>";
  const parts = splitMessageContent(raw, false);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].kind, "markdown");
  assert.match(parts[0].text, /激战过后/);
  assert.equal(parts[1].kind, "var_update");
  assert.equal(parts[1].closed, true);
  assert.match(parts[1].text, /stat_data\.hp/);

  // Streaming holds partial opening tag so raw XML never flashes
  const partial = splitMessageContent("剧情推进。<UpdateVar", true);
  assert.equal(partial.length, 1);
  assert.equal(partial[0].text, "剧情推进。");

  // Default strip_tags removes UpdateVariable blocks when preparing model history
  const cleaned = stripAssistantUiTags(raw);
  assert.equal(cleaned.trim(), "激战过后。");
});
