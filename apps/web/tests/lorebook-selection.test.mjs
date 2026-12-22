import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import ts from "typescript";

const require = createRequire(import.meta.url);
const code = ts.transpileModule(readFileSync(new URL("../src/routes/Lorebooks.tsx", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const nodes = (node) =>
  React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(nodes)] : [];
const textOf = (node) =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : React.isValidElement(node)
      ? React.Children.toArray(node.props.children).map(textOf).join("")
      : "";
const book = (id) => ({ id, name: id, description: "", scope: "global", owner_id: null, enabled: true, entries: [] });

/** The page over a server holding `stored`. As in the app, the list keeps its old items until `refetched()`. */
function mount({ stored, cached = stored, search = "" }) {
  const state = [], deps = [];
  let list = [...cached], fetching = cached !== stored;
  let cursor, effectCursor, pending, changed, view, selectedId;
  const react = {
    ...React,
    useState: (initial) => {
      const at = cursor++;
      if (!(at in state)) state[at] = typeof initial === "function" ? initial() : initial;
      return [state[at], (next) => {
        const value = typeof next === "function" ? next(state[at]) : next;
        if (!Object.is(value, state[at])) { state[at] = value; changed = true; }
      }];
    },
    useMemo: (fn) => fn(),
    useRef: (current) => ({ current }),
    useEffect: (fn, next) => {
      const at = effectCursor++;
      if (!deps[at] || next.some((value, i) => !Object.is(value, deps[at][i]))) pending.push(fn);
      deps[at] = next;
    },
  };
  const add = async (id) => { stored.push(book(id)); return stored.at(-1); };
  const dependencies = {
    react,
    "react-router-dom": {
      useSearchParams: () => [new URLSearchParams(search), (next) => { search = String(new URLSearchParams(next)); changed = true; }],
    },
    "@tanstack/react-query": {
      useQueryClient: () => ({
        setQueryData() {},
        invalidateQueries: ({ queryKey: [key] }) => { if (key === "lorebooks") fetching = true; },
      }),
      useMutation: (options) => ({
        isPending: false, error: null, reset() {},
        mutate: async (input) => { options.onSuccess?.(await options.mutationFn(input), input); },
      }),
      useQuery: ({ queryKey: [key, id] }) => {
        if (key === "lorebooks") return { data: { items: list }, isFetching: fetching, isLoading: false, error: null };
        if (key === "lorebook") selectedId = id;
        return { data: key === "lorebook" ? stored.find((item) => item.id === id) : { items: [] }, isLoading: false, error: null };
      },
    },
    "lucide-react": new Proxy({}, { get: () => () => null }),
    "../components/Dialog": { Dialog: () => null },
    "../components/Select": { Select: () => null },
    "../lib/api": { api: {}, lorebooksApi: { create: ({ name }) => add(name), importSt: (_, { name }) => add(name) } },
  };
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)((name) => dependencies[name] ?? require(name), mod, mod.exports);

  const render = () => {
    let passes = 0;
    do {
      assert.ok(++passes < 10, "the page must settle");
      cursor = effectCursor = 0;
      pending = [];
      changed = false;
      view = mod.exports.default();
      for (const effect of pending) effect();
    } while (changed);
  };
  const after = async (action) => { action(); await new Promise(setImmediate); render(); };
  render();
  return {
    selected: () => selectedId,
    refetched: () => { list = [...stored]; fetching = false; render(); },
    create: async (name) => {
      await after(() => nodes(view).find((node) => node.type === "button" && textOf(node) === "新建世界书").props.onClick());
      const form = () => nodes(view).find((node) => node.type === "form");
      await after(() => nodes(form()).find((node) => node.type === "input").props.onChange({ target: { value: name } }));
      await after(() => form().props.onSubmit({ preventDefault() {} }));
    },
    importFile: (name) => after(() => nodes(view).find((node) => node.props["aria-label"] === "导入世界书 JSON")
      .props.onChange({ target: { files: [{ name: `${name}.json`, text: async () => "{}" }], value: "" } })),
  };
}

test("a book just created or imported stays selected while the list still lacks it", async () => {
  for (const action of ["create", "importFile"]) {
    const page = mount({ stored: [book("first"), book("second")] });
    assert.equal(page.selected(), "first");
    await page[action]("fresh");
    assert.equal(page.selected(), "fresh", `${action}: before the list is refetched`);
    page.refetched();
    assert.equal(page.selected(), "fresh", `${action}: after the list is refetched`);
  }
});

test("a link to a book missing from the cached list opens that book", () => {
  const stored = [book("first"), book("linked")];
  const page = mount({ stored, cached: [stored[0]], search: "book=linked" });
  assert.equal(page.selected(), "linked");
  page.refetched();
  assert.equal(page.selected(), "linked");
});

test("a selected book that no longer exists falls back to the first one", () => {
  const stored = [book("first"), book("gone")];
  const page = mount({ stored, search: "book=gone" });
  assert.equal(page.selected(), "gone");
  stored.pop();
  page.refetched();
  assert.equal(page.selected(), "first");
});
