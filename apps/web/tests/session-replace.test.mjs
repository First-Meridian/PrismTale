import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import ts from "typescript";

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
const nodes = (node) => React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(nodes)] : [];

test("SessionReplaceDialog previews matches, supports per-message deselection, and invalidates caches after apply", async () => {
  let cursor = 0;
  const state = [];
  const invalidated = [];
  const appliedPayloads = [];
  let mutationOpts;

  const previewResponse = {
    total_occurrences: 5,
    message_matches: [
      {
        message_id: "m1",
        role: "user",
        seq: 1,
        selected: true,
        occurrences: 1,
        excerpts: [{ before: "你好，", match: "塞西莉亚", after: "！" }],
      },
      {
        message_id: "m2",
        role: "assistant",
        seq: 2,
        selected: false,
        occurrences: 3,
        excerpts: [{ before: "…", match: "塞西莉亚", after: "抬起头…" }],
      },
    ],
    summary_occurrences: 1,
    summary_excerpts: [{ before: "摘要：", match: "塞西莉亚", after: "同行" }],
    preset_matches: [],
  };

  const react = {
    ...React,
    useState(initial) {
      const idx = cursor++;
      if (!(idx in state)) state[idx] = typeof initial === "function" ? initial() : initial;
      return [
        state[idx],
        (value) => {
          state[idx] = typeof value === "function" ? value(state[idx]) : value;
        },
      ];
    },
    useEffect() {},
  };

  const { SessionReplaceDialog } = load("../src/components/SessionReplaceDialog.tsx", {
    react,
    "@tanstack/react-query": {
      useQueryClient: () => ({ invalidateQueries: ({ queryKey }) => invalidated.push(queryKey) }),
      useQuery: ({ enabled }) => ({
        data: enabled ? previewResponse : undefined,
        isLoading: false,
        isFetching: false,
        error: null,
        refetch: async () => ({}),
      }),
      useMutation: (opts) => {
        mutationOpts = opts;
        return {
          isPending: false,
          error: null,
          reset() {},
          mutate: () => void opts.mutationFn().then((res) => opts.onSuccess(res)),
        };
      },
    },
    "../lib/api": {
      api: {
        previewSessionReplace: async () => previewResponse,
        applySessionReplace: async (sid, body) => {
          appliedPayloads.push({ sid, body });
          return {
            replaced_messages: body.message_ids.length,
            message_occurrences: 3,
            summary_occurrences: 1,
            preset_occurrences: 0,
            total_occurrences: 4,
          };
        },
      },
    },
    "./Dialog": { Dialog: ({ children, title }) => React.createElement("div", { "data-dialog-title": title }, children) },
  });

  const render = () => {
    cursor = 0;
    return nodes(SessionReplaceDialog({ sessionId: "s1", hasFrozenPreset: true, busy: false, onClose() {} }));
  };

  let tree = render();
  // Enter findText & sync debouncedFind (slot 0 = findText, slot 1 = debouncedFind, slot 2 = replaceText):
  tree.find((n) => n.props["aria-label"] === "查找内容").props.onChange({ target: { value: "塞西莉亚" } });
  state[1] = "塞西莉亚"; // simulate 250ms debounce completion
  tree = render();
  tree.find((n) => n.props["aria-label"] === "替换为").props.onChange({ target: { value: "黛莉拉" } });
  tree = render();

  const applyBtn = (list) => list.find((n) => n.type === "button" && typeof n.props.children === "string" && n.props.children.startsWith("确认替换"));
  assert.equal(applyBtn(tree).props.children, "确认替换（5 处）");

  // Uncheck the first message (m1, 1 occurrence) -> count updates to 4 occurrences:
  const checkboxes = tree.filter((n) => n.type === "input" && n.props.type === "checkbox");
  // checkboxes: [0]=caseSensitive, [1]=includeSummary, [2]=includePreset, [3]=summaryRow, [4]=m1, [5]=m2
  checkboxes[4].props.onChange();
  tree = render();
  assert.equal(applyBtn(tree).props.children, "确认替换（4 处）");

  // Trigger apply and verify only m2 is sent in message_ids, plus caches invalidated:
  const res = await mutationOpts.mutationFn();
  mutationOpts.onSuccess(res);
  assert.deepEqual(appliedPayloads, [
    {
      sid: "s1",
      body: {
        find_text: "塞西莉亚",
        replace_text: "黛莉拉",
        case_sensitive: true,
        message_ids: ["m2"],
        include_summary: true,
        include_preset: false,
      },
    },
  ]);
  for (const key of ["messages", "document", "context", "session", "session-preset", "preset-sync", "session-replace-preview"]) {
    assert.ok(invalidated.some((q) => q[0] === key && q[1] === "s1"));
  }
});
