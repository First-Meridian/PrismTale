import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { computeVisibleSnippetCount } from "../src/lib/guidanceSnippets.ts";
import { materialKinds } from "../src/lib/materialKinds.ts";

const require = createRequire(import.meta.url);
let queryKey;
let mockItems = [];
let reorderedCalls = [];
const code = ts.transpileModule(readFileSync(new URL("../src/routes/Materials.tsx", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const mod = { exports: {} };
new Function("require", "module", "exports", code)((name) => name === "react" ? {
  ...React,
  useState: (init) => [typeof init === "function" ? init() : init, () => {}],
  useRef: (init) => ({ current: init }),
} : name === "@tanstack/react-query" ? {
  useQuery: (options) => { queryKey = options.queryKey; return { data: { items: mockItems }, isLoading: false }; },
  useMutation: (opts) => ({
    isPending: false,
    reset() {},
    mutate: (arg) => { if (opts?.mutationFn) void opts.mutationFn(arg); },
  }),
  useQueryClient: () => ({ cancelQueries: async () => {}, getQueryData: () => undefined, setQueryData() {}, invalidateQueries() {} }),
} : name === "react-router-dom" ? { NavLink: ({ to, children }) => React.createElement("a", { href: to }, children) }
  : name === "../lib/api" ? { api: { reorderMaterials: async (kind, ids) => { reorderedCalls.push([kind, ids]); return { items: [] }; } } }
  : name === "../lib/materialKinds" ? { materialKinds }
  : name === "../components/MessageStats" ? { MessageStats: () => null }
  : ["../components/Dialog", "../lib/usePersistentDraft", "../lib/drafts"].includes(name) ? {} : require(name), mod, mod.exports);

const nodes = (node) => React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(nodes)] : [];

test("one library renders type-specific guidance and import formats for all material kinds", () => {
  mockItems = [];
  for (const kind of Object.keys(materialKinds)) {
    const html = renderToStaticMarkup(React.createElement(mod.exports.default, { kind }));
    assert.deepEqual(queryKey, ["materials", kind]);
    assert.match(html, /资料分类/);
    for (const meta of Object.values(materialKinds)) assert.ok(html.includes(meta.label));
    assert.ok(html.includes("新建" + materialKinds[kind].label));
    assert.ok(html.includes(kind === "character" ? 'accept=".json,.png"' : 'accept=".json,.md,.txt"'));
    assert.ok(html.includes(materialKinds[kind].description));
  }
});

test("guidance library exposes rank badges and move-to-top / up / down reordering controls", () => {
  reorderedCalls = [];
  mockItems = [
    { id: "g1", name: "放慢节奏", content: "A", tags: [], revision: 1, sort_order: 1 },
    { id: "g2", name: "强化细节", content: "B", tags: [], revision: 1, sort_order: 2 },
    { id: "g3", name: "留下悬念", content: "C", tags: [], revision: 1, sort_order: 3 },
  ];
  const html = renderToStaticMarkup(React.createElement(mod.exports.default, { kind: "guidance" }));
  assert.match(html, /#1/);
  assert.match(html, /#2/);
  assert.match(html, /#3/);
  assert.match(html, /draggable="true"/);

  const tree = nodes(mod.exports.default({ kind: "guidance" }));
  assert.equal(tree.find((n) => n.props["aria-label"] === "上移 放慢节奏").props.disabled, true);
  assert.equal(tree.find((n) => n.props["aria-label"] === "下移 留下悬念").props.disabled, true);

  tree.find((n) => n.props["aria-label"] === "下移 放慢节奏").props.onClick();
  assert.deepEqual(reorderedCalls.at(-1), ["guidance", ["g2", "g1", "g3"]]);

  tree.find((n) => n.props["aria-label"] === "置顶 留下悬念").props.onClick();
  assert.deepEqual(reorderedCalls.at(-1), ["guidance", ["g3", "g1", "g2"]]);
});

test("computeVisibleSnippetCount wraps chips up to three rows and reserves space for overflow dropdown on row 3", () => {
  // 8 chips of 100px in 600px container (gap 6) -> 5 on row 1, 3 on row 2 (2 rows <= 3) -> all 8 shown, no dropdown:
  assert.equal(
    computeVisibleSnippetCount({
      chipWidths: Array(8).fill(100),
      totalCount: 8,
      containerWidth: 600,
      triggerWidth: 110,
    }),
    8,
  );

  // Exact 15 chips of 100px in 600px container -> 5 per row * 3 rows = 15 -> all 15 fit without dropdown:
  assert.equal(
    computeVisibleSnippetCount({
      chipWidths: Array(15).fill(100),
      totalCount: 15,
      containerWidth: 600,
      triggerWidth: 110,
    }),
    15,
  );

  // 16 chips of 100px in 600px container -> overflows 3 rows; 15 + trigger (110px) would wrap trigger to row 4,
  // so visible count pulls back to 14 so 14 chips + dropdown trigger stay within 3 rows:
  assert.equal(
    computeVisibleSnippetCount({
      chipWidths: Array(16).fill(100),
      totalCount: 16,
      containerWidth: 600,
      triggerWidth: 110,
    }),
    14,
  );

  // Accounting for prefixLabel width on row 1 (prefixWidth = 120 reduces row 1 capacity from 5 to 4 -> 4 + 5 + 4 + trigger = 13):
  assert.equal(
    computeVisibleSnippetCount({
      chipWidths: Array(20).fill(100),
      totalCount: 20,
      containerWidth: 600,
      triggerWidth: 110,
      prefixWidth: 120,
    }),
    13,
  );
});
