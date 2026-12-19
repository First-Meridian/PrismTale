import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import * as structure from "../src/lib/presetStructure.ts";

const require = createRequire(import.meta.url);
const Select = ({ label, value, options, disabled }) => React.createElement("select", { "aria-label": label, value, disabled, onChange() {} },
  options.map((option) => React.createElement("option", { key: option.value, value: option.value, disabled: option.disabled }, option.label)));
function component(path) {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)((name) => name === "./Select" ? { Select }
    : name === "./Dialog" ? { Dialog: ({ children }) => React.createElement("div", null, children) }
    : name === "../lib/presetStructure" ? structure
    : name === "react-router-dom" ? { Link: ({ children }) => React.createElement("a", null, children) } : require(name), mod, mod.exports);
  return mod.exports;
}
const { SessionCharacters } = component("../src/components/SessionCharacters.tsx");
const { PresetNodeDialog } = component("../src/components/PresetNodeDialog.tsx");
const { SessionMaterialSelect } = component("../src/components/SessionMaterialSelect.tsx");
const cards = [{ id: "a", name: "A", tags: [] }, { id: "b", name: "B", tags: [] }];
const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));
const props = { cards, disabled: false, userId: "", participantIds: [], onUser() {}, onParticipants() {} };
function nodes(node) {
  if (!React.isValidElement(node)) return [];
  return [node, ...React.Children.toArray(node.props.children).flatMap(nodes)];
}

test("session selection supports multiple equal participants without a preview step", () => {
  const html = render(SessionCharacters, props);
  assert.match(html, /不设主角色/);
  assert.match(html, /直接创建并冻结/);
  assert.doesNotMatch(html, /预览|微调/);
  const selected = [];
  const controls = nodes(SessionCharacters({ ...props, participantIds: ["a"], onParticipants: (ids) => selected.push(ids) })).filter((node) => node.type === "input");
  controls[1].props.onChange({ target: { checked: true } });
  assert.deepEqual(selected, [["a", "b"]]);
});

test("manual fill content disables card application and identity cannot also be a participant", () => {
  const slots = { user_profile: { available: true, reason: "" }, character_profiles: { available: false, reason: "已有手写正文" } };
  const html = render(SessionCharacters, { ...props, slots, userId: "a" });
  assert.match(html, /已有手写正文/);
  const inputs = nodes(SessionCharacters({ ...props, slots, userId: "a" })).filter((node) => node.type === "input");
  assert.ok(inputs.every((input) => input.props.disabled));
  const withoutConflict = nodes(SessionCharacters({ ...props, userId: "a" })).filter((node) => node.type === "input");
  assert.equal(withoutConflict[0].props.disabled, true);
  assert.equal(withoutConflict[1].props.disabled, false);
});

test("node creation uses only catalog choices with descriptions and blocks duplicate fields", () => {
  const fields = [{ value: "", label: "手动内容", description: "手写" }, { value: "user_profile", label: "用户身份资料", description: "身份卡" },
    { value: "character_profiles", label: "参与角色资料", description: "多张卡" }];
  const html = render(PresetNodeDialog, { kind: "layer", fields, spec: { layers: [{ id: "a", name: "A", injection: { mode: "ordered" }, fill_field: "user_profile", fragments: [] }] }, onAdd() {}, onClose() {} });
  assert.match(html, /用户身份资料/);
  assert.match(html, /参与角色资料/);
  assert.match(html, /value="user_profile" disabled=""/);
  assert.equal((html.match(/<input /g) ?? []).length, 1);
});

test("block creation has no fill selector and explains that its children are layers", () => {
  const html = render(PresetNodeDialog, { kind: "block", fields: [], spec: { layers: [] }, onAdd() {}, onClose() {} });
  assert.match(html, /块名称/);
  assert.match(html, /块是收纳层的容器/);
  assert.doesNotMatch(html, /新增层的填充字段/);
});

test("world and style choices are optional single selections and respect handwritten content", () => {
  for (const label of ["世界观与背景设定", "文风及示例"]) {
    const selected = [];
    const args = { label, items: cards, value: "", disabled: false, onChange: (id) => selected.push(id) };
    const html = render(SessionMaterialSelect, args);
    assert.match(html, /不使用资料库内容/);
    assert.equal((html.match(/<select /g) ?? []).length, 1);
    assert.doesNotMatch(html, /checkbox|预览/);
    nodes(SessionMaterialSelect(args)).find((node) => node.type === Select).props.onChange("b");
    assert.deepEqual(selected, ["b"]);
    const locked = render(SessionMaterialSelect, { ...args, slot: { available: false, reason: "已有手写内容" } });
    assert.match(locked, /disabled=""/);
    assert.match(locked, /已有手写内容/);
  }
});
