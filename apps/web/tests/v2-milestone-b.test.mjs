import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyDisplayRegexRules,
  buildSandboxedSrcdoc,
  detectHtmlBlockKind,
  detectUnclosedTags,
  repairUnclosedTags,
  sanitizeL1Html,
  scopeCss,
  splitRichSegments,
} from "../src/lib/messageContent.ts";

test("scopeCss scopes selectors, handles @media/@keyframes, neutralizes position:fixed and external url()", () => {
  const raw = `
    @import url("https://evil.test/a.css");
    body { color: red; position: fixed; background-image: url("https://tracker.test/p.png"); }
    .card, .pill { padding: 8px; }
    @media (max-width: 600px) { .card { padding: 4px; } }
    @keyframes pulse { from { opacity: 0.5; } to { opacity: 1; } }
  `;
  const blocked = scopeCss(raw, "msg_1", false);
  assert.doesNotMatch(blocked, /@import/i);
  assert.doesNotMatch(blocked, /position\s*:\s*fixed/i);
  assert.match(blocked, /position:\s*relative/i);
  assert.doesNotMatch(blocked, /tracker\.test/);
  assert.match(blocked, /\[data-msg-scope="msg_1"\] \{/);
  assert.match(blocked, /\[data-msg-scope="msg_1"\] \.card, \[data-msg-scope="msg_1"\] \.pill/);
  assert.match(blocked, /@media \(max-width: 600px\) \{\s*\[data-msg-scope="msg_1"\] \.card/);
  assert.match(blocked, /@keyframes pulse/);

  const allowed = scopeCss(`.hero { background: url("https://cdn.example/bg.png"); }`, "msg_2", true);
  assert.match(allowed, /https:\/\/cdn\.example\/bg\.png/);
});

test("detectHtmlBlockKind ignores fenced code blocks and classifies L1 vs L2 accurately", () => {
  assert.equal(detectHtmlBlockKind("普通 **Markdown** 段落"), "none");
  assert.equal(detectHtmlBlockKind("```html\n<!DOCTYPE html><script>alert(1)</script>\n```"), "none");
  assert.equal(detectHtmlBlockKind("<style>.hp{color:green}</style><div class='hp'>HP 100</div>"), "l1_html");
  assert.equal(detectHtmlBlockKind("<table><tr><td>A</td></tr></table>"), "l1_html");
  assert.equal(detectHtmlBlockKind("<!DOCTYPE html><html><body><script>console.log(1)</script></body></html>"), "l2_iframe");
  assert.equal(detectHtmlBlockKind("<div id='hud'></div><script>hud.textContent='ok'</script>"), "l2_iframe");
});

test("sanitizeL1Html strips XSS payloads, scopes styles, and honors allowExternalMedia", () => {
  const dirty = `
    <style>.box { position: fixed; color: blue; }</style>
    <div class="box" onclick="alert(1)" style="position: fixed; color: red;">
      <a href="javascript:alert(2)">Click</a>
      <img src="https://evil.test/track.gif" alt="pic" onerror="alert(3)" />
      <script>window.pwned = true;</script>
      <span>Safe Text</span>
    </div>
  `;
  const blocked = sanitizeL1Html(dirty, "m42", false);
  assert.doesNotMatch(blocked.html, /<script/i);
  assert.doesNotMatch(blocked.html, /onclick|onerror/i);
  assert.doesNotMatch(blocked.html, /javascript:/i);
  assert.doesNotMatch(blocked.html, /position\s*:\s*fixed/i);
  assert.doesNotMatch(blocked.html, /evil\.test/);
  assert.match(blocked.html, /Safe Text/);
  assert.match(blocked.scopedCss, /\[data-msg-scope="m42"\] \.box/);
  assert.doesNotMatch(blocked.scopedCss, /position\s*:\s*fixed/i);

  const allowed = sanitizeL1Html(`<img src="https://cdn.example/ok.png" alt="ok" />`, "m43", true);
  assert.match(allowed.html, /https:\/\/cdn\.example\/ok\.png/);
});

test("buildSandboxedSrcdoc injects strict CSP, theme tokens, and PrismTale postMessage bridge", () => {
  const docBlocked = buildSandboxedSrcdoc("<div>Hi</div><script>1</script>", "dark", "f1", false);
  assert.match(docBlocked, /Content-Security-Policy/);
  assert.match(docBlocked, /img-src data: blob:/);
  assert.match(docBlocked, /prismtale:resize/);
  assert.match(docBlocked, /window\.PrismTale=/);

  const docAllowed = buildSandboxedSrcdoc("<div>Hi</div>", "light", "f2", true);
  assert.match(docAllowed, /img-src https: http: data: blob:/);
  assert.match(docAllowed, /color-scheme:light/);
});

test("splitRichSegments separates Markdown prose from L1/L2 HTML blocks and respects render toggles", () => {
  const mixed = "夜雨落下。\n\n<style>.hud{padding:4px}</style><div class=\"hud\">HP 90</div>";
  const l1Segs = splitRichSegments(mixed, {
    allowExternalMedia: false,
    enableHtmlRender: true,
    enableIframeSandbox: true,
    iframeRenderDepth: 4,
  });
  assert.equal(l1Segs.length, 2);
  assert.equal(l1Segs[0].kind, "markdown");
  assert.equal(l1Segs[1].kind, "html_l1");

  const disabledHtml = splitRichSegments(mixed, {
    allowExternalMedia: false,
    enableHtmlRender: false,
    enableIframeSandbox: true,
    iframeRenderDepth: 4,
  });
  assert.equal(disabledHtml.length, 1);
  assert.equal(disabledHtml[0].kind, "markdown");

  const l2Text = "前情提要。\n\n<!DOCTYPE html><html><body><script>1</script></body></html>";
  const l2Enabled = splitRichSegments(l2Text, {
    allowExternalMedia: false,
    enableHtmlRender: true,
    enableIframeSandbox: true,
    iframeRenderDepth: 4,
  });
  assert.deepEqual(l2Enabled.map((s) => s.kind), ["markdown", "html_iframe"]);

  const l2Disabled = splitRichSegments(l2Text, {
    allowExternalMedia: false,
    enableHtmlRender: true,
    enableIframeSandbox: false,
    iframeRenderDepth: 4,
  });
  assert.deepEqual(l2Disabled.map((s) => s.kind), ["markdown", "html_l1"]);
});

test("detectUnclosedTags and repairUnclosedTags ignore code fences and close tags in LIFO order", () => {
  const cleanWithCode = "```xml\n<think>example\n```\n<pose>ok</pose>";
  assert.deepEqual(detectUnclosedTags(cleanWithCode), []);

  const broken = "<think>内省开始\n<status>HP: 100";
  assert.deepEqual(detectUnclosedTags(broken), ["status", "think"]);
  const repaired = repairUnclosedTags(broken);
  assert.equal(repaired, "<think>内省开始\n<status>HP: 100\n</status>\n</think>");
  assert.deepEqual(detectUnclosedTags(repaired), []);
});

test("applyDisplayRegexRules honors placements, depth bounds, trim_strings, {{match}}, and substitute_regex", () => {
  const rules = [
    {
      name: "Prompt only skipped in display",
      find_regex: "/hello/g",
      replace_string: "BLOCKED",
      placement: [2],
      prompt_only: true,
    },
    {
      name: "Trim and match",
      find_regex: "/\\[HP:(\\d+)\\]/g",
      replace_string: "<b>{{match}} ($1)</b>",
      trim_strings: ["[", "]"],
      placement: [2],
      markdown_only: true,
      min_depth: 0,
      max_depth: 2,
    },
    {
      name: "Escape user macro",
      find_regex: "/{{user}}/g",
      replace_string: "旅者",
      placement: [2],
      substitute_regex: 2,
    },
    {
      name: "Reasoning placement 6",
      find_regex: "/SECRET/g",
      replace_string: "***",
      placement: [6],
    },
  ];

  const outShallow = applyDisplayRegexRules("hello Alice(1) [HP:95]", rules, {
    placement: 2,
    depth: 1,
    userName: "Alice(1)",
  });
  assert.equal(outShallow, "hello 旅者 <b>HP:95 (95)</b>");

  const outDeep = applyDisplayRegexRules("hello Alice(1) [HP:95]", rules, {
    placement: 2,
    depth: 5,
    userName: "Alice(1)",
  });
  assert.equal(outDeep, "hello 旅者 [HP:95]");

  const outReason = applyDisplayRegexRules("Think SECRET [HP:95]", rules, {
    placement: 6,
    depth: 0,
  });
  assert.equal(outReason, "Think *** [HP:95]");
});

test("splitRichSegments preserves Markdown prose between top and bottom HTML blocks and shares styles", () => {
  const mixed = [
    `<style>.banner{font-weight:700}.hud{border:1px solid #444}</style>`,
    `<div class="banner"><div>第一章</div></div>`,
    ``,
    `雨点打在窗棂上，**他**轻声说道。`,
    ``,
    `<div class="hud">HP: 100</div>`,
  ].join("\n");
  const segs = splitRichSegments(mixed, {
    allowExternalMedia: false,
    enableHtmlRender: true,
    enableIframeSandbox: true,
    iframeRenderDepth: 4,
  });
  assert.deepEqual(segs.map((s) => s.kind), ["html_l1", "markdown", "html_l1"]);
  assert.match(segs[1].text, /\*\*他\*\*/);
  assert.match(segs[0].html, /\.banner/);
  assert.match(segs[2].html, /\.hud/);
});

test("splitRichSegments merges adjacent HTML + script into one iframe while preserving surrounding Markdown", () => {
  const text = `开场白 **加粗**。\n\n<style>.btn{color:cyan}</style>\n<div id="hud"></div>\n<script>localStorage.setItem("k","1");</script>\n\n尾声 *斜体*。`;
  const segs = splitRichSegments(text, {
    allowExternalMedia: false,
    enableHtmlRender: true,
    enableIframeSandbox: true,
    iframeRenderDepth: 4,
  });
  assert.deepEqual(segs.map((s) => s.kind), ["markdown", "html_iframe", "markdown"]);
  assert.match(segs[0].text, /开场白/);
  assert.match(segs[1].html, /<style>/);
  assert.match(segs[1].html, /<div id="hud">/);
  assert.match(segs[1].html, /<script>/);
  assert.match(segs[2].text, /尾声/);

  const doc = buildSandboxedSrcdoc(segs[1].html, "dark", "f9", false);
  assert.match(doc, /makeMemStore/);
  assert.match(doc, /localStorage/);
  assert.match(doc, /window\.triggerSlash=/);
});
