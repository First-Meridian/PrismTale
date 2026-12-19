import DOMPurify from "dompurify";

export type RenderPreferences = {
  allowExternalMedia: boolean;
  enableHtmlRender: boolean;
  enableIframeSandbox: boolean;
  iframeRenderDepth: number;
};

export const DEFAULT_RENDER_PREFERENCES: RenderPreferences = {
  allowExternalMedia: false,
  enableHtmlRender: true,
  enableIframeSandbox: true,
  iframeRenderDepth: 4,
};

export type HtmlBlockKind = "none" | "l1_html" | "l2_iframe";

const BLOCK_HTML_TAG_NAMES = new Set([
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "nav",
  "aside",
  "table",
  "details",
  "figure",
  "svg",
  "form",
  "canvas",
  "iframe",
  "script",
  "style",
  "html",
]);

const BLOCK_HTML_TAG_RE = /<(?:style|div|section|article|header|footer|main|nav|aside|table|details|figure|svg|form)\b[^>]*>/i;
const STYLED_INLINE_HTML_RE = /<(?:span|p|a|b|i|strong|em|h[1-6]|ul|ol|li)\b[^>]*\b(?:style|class)\s*=/i;
const L2_TRIGGER_RE = /<!doctype\s+html\b|<html[\s>]|<script[\s>]|<canvas[\s>]|<iframe[\s>]/i;

function stripCodeSpansForScan(text: string): string {
  // Replace fenced code blocks and inline code spans with spaces of equal length so indices stay aligned.
  let out = text.replace(/^ {0,3}(`{3,}|~{3,})[^\r\n]*(?:\r?\n[\s\S]*?^ {0,3}\1[ \t]*(?:\r?\n|$)|[\s\S]*$)/gm, (m) =>
    " ".repeat(m.length),
  );
  out = out.replace(/(`+)[^`]*?\1/g, (m) => " ".repeat(m.length));
  return out;
}

export function detectHtmlBlockKind(text: string): HtmlBlockKind {
  if (!text || !text.includes("<")) return "none";
  const scanned = stripCodeSpansForScan(text);
  if (L2_TRIGGER_RE.test(scanned)) return "l2_iframe";
  if (BLOCK_HTML_TAG_RE.test(scanned) || STYLED_INLINE_HTML_RE.test(scanned)) return "l1_html";
  return "none";
}

function sanitizeCssValue(css: string, allowExternalMedia: boolean): string {
  let out = css;
  out = out.replace(/\/\*[\s\S]*?\*\//g, "");
  out = out.replace(/@(?:import|charset|namespace)\b[^;]*(?:;|$)/gi, "");
  out = out.replace(/expression\s*\(/gi, "disabled-expression(");
  out = out.replace(/javascript\s*:/gi, "disabled:");
  out = out.replace(/vbscript\s*:/gi, "disabled:");
  out = out.replace(/(?:behavior|-moz-binding)\s*:[^;{}]+;?/gi, "");
  out = out.replace(/position\s*:\s*fixed\b/gi, "position: relative");
  if (!allowExternalMedia) {
    out = out.replace(/url\(\s*(['"]?)\s*(?:https?:|\/\/)[^)]*\1\s*\)/gi, 'url("")');
  }
  return out;
}

function prefixSelectors(selectorText: string, scopePrefix: string): string {
  return selectorText
    .split(",")
    .map((raw) => {
      const sel = raw.trim();
      if (!sel) return "";
      if (/^(?:from|to|\d+%)$/i.test(sel)) return sel;
      if (/^(?:html|body|:root)\b/i.test(sel)) {
        return sel.replace(/^(?:html|body|:root)\b/i, scopePrefix);
      }
      return `${scopePrefix} ${sel}`;
    })
    .filter(Boolean)
    .join(", ");
}

function scopeCssBlocks(css: string, scopePrefix: string): string {
  let result = "";
  let i = 0;
  const n = css.length;
  while (i < n) {
    while (i < n && /\s/.test(css[i])) {
      result += css[i++];
    }
    if (i >= n) break;
    const headerStart = i;
    while (i < n && css[i] !== "{" && css[i] !== "}" && css[i] !== ";") i++;
    if (i >= n) {
      result += css.slice(headerStart);
      break;
    }
    const header = css.slice(headerStart, i).trim();
    const ch = css[i];
    if (ch === ";" || ch === "}") {
      if (ch === ";" && header.startsWith("@")) result += `${header};`;
      i++;
      continue;
    }
    let depth = 1;
    const bodyStart = ++i;
    while (i < n && depth > 0) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
      i++;
    }
    const body = css.slice(bodyStart, Math.max(bodyStart, i - 1));
    if (!header) continue;
    if (/^@(?:keyframes|-webkit-keyframes|font-face|property)\b/i.test(header)) {
      result += `${header} {${body}}`;
    } else if (/^@(?:media|supports|container|layer)\b/i.test(header)) {
      result += `${header} { ${scopeCssBlocks(body, scopePrefix)} }`;
    } else if (header.startsWith("@")) {
      continue;
    } else {
      const scoped = prefixSelectors(header, scopePrefix);
      if (scoped) result += `${scoped} {${body}}`;
    }
  }
  return result;
}

export function scopeCss(css: string, scopeId: string, allowExternalMedia = false): string {
  if (!css.trim()) return "";
  const safeScope = scopeId.replace(/[^a-zA-Z0-9_-]/g, "") || "msg";
  const cleaned = sanitizeCssValue(css, allowExternalMedia);
  return scopeCssBlocks(cleaned, `[data-msg-scope="${safeScope}"]`);
}

function sanitizeInlineStylesAndMedia(html: string, allowExternalMedia: boolean): string {
  let out = html.replace(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_m, dq, sq) => {
    const raw = (dq ?? sq ?? "") as string;
    const cleaned = sanitizeCssValue(raw, allowExternalMedia).replace(/"/g, "&quot;");
    return `style="${cleaned}"`;
  });
  if (!allowExternalMedia) {
    out = out.replace(
      /<(img|video|audio|source|track)\b([^>]*?)\s(src|poster|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>/gi,
      (full, tag, before, attr, dq, sq, bare, after) => {
        const val = String(dq ?? sq ?? bare ?? "").trim();
        if (/^(?:https?:|\/\/)/i.test(val)) {
          return `<${tag}${before} data-blocked-${attr}="external"${after}>`;
        }
        return full;
      },
    );
  }
  return out;
}

function fallbackSanitizeHtml(html: string, allowExternalMedia: boolean): string {
  let out = html;
  out = out.replace(/<(script|iframe|object|embed|applet|style|link|meta|base|template)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  out = out.replace(/<(script|iframe|object|embed|applet|style|link|meta|base|template)\b[^>]*\/?>/gi, "");
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  out = out.replace(
    /\b(href|src|xlink:href|action|formaction)\s*=\s*(?:"\s*(?:javascript|vbscript|data:text\/html)[^"]*"|'\s*(?:javascript|vbscript|data:text\/html)[^']*'|(?:javascript|vbscript):[^\s>]+)/gi,
    '$1=""',
  );
  return sanitizeInlineStylesAndMedia(out, allowExternalMedia);
}

export function sanitizeL1Html(
  rawHtml: string,
  scopeId: string,
  allowExternalMedia = false,
): { html: string; scopedCss: string } {
  const styles: string[] = [];
  const withoutStyles = rawHtml.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, cssBody: string) => {
    const scoped = scopeCss(cssBody, scopeId, allowExternalMedia);
    if (scoped.trim()) styles.push(scoped);
    return "";
  });

  let cleanHtml: string;
  if (typeof window !== "undefined" && typeof DOMPurify?.sanitize === "function") {
    cleanHtml = String(
      DOMPurify.sanitize(withoutStyles, {
        FORBID_TAGS: ["script", "iframe", "object", "embed", "applet", "link", "meta", "base", "style", "template"],
        FORBID_ATTR: ["srcdoc"],
        ADD_ATTR: ["target", "rel", "open", "data-prismtale-send"],
      }),
    );
    cleanHtml = sanitizeInlineStylesAndMedia(cleanHtml, allowExternalMedia);
  } else {
    cleanHtml = fallbackSanitizeHtml(withoutStyles, allowExternalMedia);
  }

  return {
    html: cleanHtml,
    scopedCss: styles.join("\n"),
  };
}

export function buildSandboxedSrcdoc(
  rawHtml: string,
  theme: "dark" | "light",
  frameId: string,
  allowExternalMedia = false,
): string {
  const safeId = frameId.replace(/[^a-zA-Z0-9_-]/g, "") || "frame";
  const csp = allowExternalMedia
    ? "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src https: http: data: blob:; media-src https: http: data: blob:; font-src https: http: data:;"
    : "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:;";
  const themeVars =
    theme === "light"
      ? ":root{color-scheme:light;--pt-bg:#ffffff;--pt-panel:#f6f7f9;--pt-ink:#1d2433;--pt-dim:#5b6475;--pt-line:#dfe3ec;--pt-accent:#3b82f6;}"
      : ":root{color-scheme:dark;--pt-bg:#14171f;--pt-panel:#1b202b;--pt-ink:#e6eaf2;--pt-dim:#9aa3b5;--pt-line:#2c3344;--pt-accent:#60a5fa;}";

  // Safe ephemeral in-memory storage polyfill prevents SecurityError crashes in opaque-origin sandboxes
  // without ever granting access to host storage or cookies.
  const bridgeScript = [
    `(function(){`,
    `function makeMemStore(){var d=Object.create(null);return{getItem:function(k){return Object.prototype.hasOwnProperty.call(d,String(k))?d[String(k)]:null;},setItem:function(k,v){d[String(k)]=String(v);},removeItem:function(k){delete d[String(k)];},clear:function(){d=Object.create(null);},key:function(i){return Object.keys(d)[i]||null;},get length(){return Object.keys(d).length;}};}`,
    `try{void window.localStorage;}catch(_e){try{Object.defineProperty(window,"localStorage",{value:makeMemStore(),configurable:true});}catch(_e2){}}`,
    `try{void window.sessionStorage;}catch(_e){try{Object.defineProperty(window,"sessionStorage",{value:makeMemStore(),configurable:true});}catch(_e2){}}`,
    `var fid=${JSON.stringify(safeId)};var raf=0;var rpcSeq=0;var pendingRpc=Object.create(null);`,
    `function postHeight(){if(raf)return;raf=requestAnimationFrame(function(){raf=0;var h=Math.max(document.documentElement?document.documentElement.scrollHeight:0,document.body?document.body.scrollHeight:0,32);try{parent.postMessage({type:"prismtale:resize",frameId:fid,height:Math.min(h,4000)},"*");}catch(_e){}});}`,
    `function cleanAction(t){if(typeof t!=="string")return "";var s=t.trim();if(/^\\/(?:send|say)\\s+/i.test(s))s=s.replace(/^\\/(?:send|say)\\s+/i,"").trim();return s;}`,
    `function emitAction(t){var s=cleanAction(t);if(s){try{parent.postMessage({type:"prismtale:action",frameId:fid,text:s},"*");}catch(_e){}}}`,
    `function rpcCall(method,args){return new Promise(function(resolve,reject){var id="rpc_"+(++rpcSeq);var timer=setTimeout(function(){delete pendingRpc[id];reject(new Error("RPC timeout: "+method));},8000);pendingRpc[id]={resolve:resolve,reject:reject,timer:timer};try{parent.postMessage({type:"prismtale:rpc_request",frameId:fid,id:id,method:method,args:args||[]},"*");}catch(err){clearTimeout(timer);delete pendingRpc[id];reject(err);}});}`,
    `window.addEventListener("message",function(e){var d=e&&e.data;if(!d||typeof d!=="object"||d.type!=="prismtale:rpc_response"||d.frameId!==fid)return;var item=pendingRpc[d.id];if(!item)return;clearTimeout(item.timer);delete pendingRpc[d.id];if(d.ok)item.resolve(d.result);else item.reject(new Error(d.error||"RPC error"));});`,
    `var tavernHelper={`,
    `getVariables:function(opts){return rpcCall("getVariables",[opts||{}]);},`,
    `replaceVariables:function(vars,opts){return rpcCall("replaceVariables",[vars||{},opts||{}]);},`,
    `insertOrAssignVariables:function(patch,opts){return rpcCall("insertOrAssignVariables",[patch||{},opts||{}]);},`,
    `updateVariablesWith:function(updater,opts){return tavernHelper.getVariables(opts).then(function(cur){var next=typeof updater==="function"?updater(cur):cur;return tavernHelper.replaceVariables(next&&typeof next==="object"?next:cur,opts);});},`,
    `getChatMessages:function(range,opts){return rpcCall("getChatMessages",[range,opts||{}]);},`,
    `triggerSlash:function(cmd){emitAction(cmd);return Promise.resolve();}`,
    `};`,
    `window.TavernHelper=tavernHelper;`,
    `window.getVariables=tavernHelper.getVariables;`,
    `window.replaceVariables=tavernHelper.replaceVariables;`,
    `window.insertOrAssignVariables=tavernHelper.insertOrAssignVariables;`,
    `window.getChatMessages=tavernHelper.getChatMessages;`,
    `window.PrismTale={sendMessage:emitAction,triggerSlash:emitAction,getVariables:tavernHelper.getVariables,replaceVariables:tavernHelper.replaceVariables,insertOrAssignVariables:tavernHelper.insertOrAssignVariables,getChatMessages:tavernHelper.getChatMessages};`,
    `window.triggerSlash=emitAction;`,
    `window.addEventListener("load",postHeight);window.addEventListener("resize",postHeight);`,
    `document.addEventListener("click",function(e){var el=e.target&&e.target.closest?e.target.closest("[data-prismtale-send]"):null;if(el){var txt=el.getAttribute("data-prismtale-send");if(txt)emitAction(txt);}postHeight();});`,
    `if(typeof ResizeObserver!=="undefined"){try{new ResizeObserver(postHeight).observe(document.documentElement);}catch(_e){}}`,
    `if(typeof MutationObserver!=="undefined"){try{new MutationObserver(postHeight).observe(document.documentElement,{childList:true,subtree:true,attributes:true,characterData:true});}catch(_e){}}`,
    `setTimeout(postHeight,40);setTimeout(postHeight,240);`,
    `})();`,
  ].join("");

  const headInject = [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    `<style>${themeVars}html,body{margin:0;padding:0;background:transparent;color:var(--pt-ink);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:14px;line-height:1.6;overflow-x:auto;overflow-y:hidden;}img,svg,video,canvas{max-width:100%;height:auto;}table{max-width:100%;}</style>`,
    `<script>${bridgeScript}</script>`,
  ].join("");

  if (/<head[\s>]/i.test(rawHtml)) {
    return rawHtml.replace(/<head([^>]*)>/i, `<head$1>${headInject}`);
  }
  if (/<html[\s>]/i.test(rawHtml)) {
    return rawHtml.replace(/<html([^>]*)>/i, `<html$1><head>${headInject}</head>`);
  }
  return `<!DOCTYPE html><html data-theme="${theme}"><head>${headInject}</head><body>${rawHtml}</body></html>`;
}

export type RichSegment =
  | { kind: "markdown"; text: string; start: number }
  | { kind: "html_l1"; html: string; start: number }
  | { kind: "html_iframe"; html: string; start: number };

type RawBlockSpan = {
  kind: "style" | "html_l1" | "html_iframe";
  start: number;
  end: number;
};

function findMatchingCloseEnd(scanned: string, tagName: string, searchFrom: number): number {
  if (tagName === "script" || tagName === "style") {
    const closeRe = new RegExp(`</${tagName}\\s*>`, "i");
    const m = closeRe.exec(scanned.slice(searchFrom));
    return m ? searchFrom + m.index + m[0].length : scanned.length;
  }
  const tokenRe = new RegExp(`<(\\/?)${tagName}(?=[\\s/>])([^>]*)>`, "gi");
  tokenRe.lastIndex = searchFrom;
  let depth = 1;
  for (let m = tokenRe.exec(scanned); m; m = tokenRe.exec(scanned)) {
    const isClose = Boolean(m[1]);
    const attrs = m[2] ?? "";
    const isSelfClose = !isClose && /\/\s*$/.test(attrs);
    if (isSelfClose) continue;
    if (isClose) {
      depth--;
      if (depth === 0) return tokenRe.lastIndex;
    } else {
      depth++;
    }
  }
  return scanned.length;
}

function scanTopLevelHtmlSpans(scanned: string): RawBlockSpan[] {
  const spans: RawBlockSpan[] = [];
  const openerRe = /(<!doctype\s+html\b[^>]*>)|<([a-z][a-z0-9-]*)(?=[\s/>])([^>]*)>/gi;
  let pos = 0;

  while (pos < scanned.length) {
    openerRe.lastIndex = pos;
    const match = openerRe.exec(scanned);
    if (!match) break;

    // 1. Full HTML document starting with <!DOCTYPE html>
    if (match[1]) {
      const start = match.index;
      const closeHtml = /<\/html\s*>/i.exec(scanned.slice(openerRe.lastIndex));
      const end = closeHtml ? openerRe.lastIndex + closeHtml.index + closeHtml[0].length : scanned.length;
      spans.push({ kind: "html_iframe", start, end });
      pos = end;
      continue;
    }

    const tagName = (match[2] || "").toLowerCase();
    const attrs = match[3] || "";
    if (!BLOCK_HTML_TAG_NAMES.has(tagName)) {
      pos = openerRe.lastIndex;
      continue;
    }

    const start = match.index;
    const isSelfClosing = /\/\s*$/.test(attrs);
    const end = isSelfClosing ? openerRe.lastIndex : findMatchingCloseEnd(scanned, tagName, openerRe.lastIndex);
    const sliceScanned = scanned.slice(start, end);

    if (tagName === "style") {
      spans.push({ kind: "style", start, end });
    } else if (tagName === "html" || tagName === "script" || tagName === "canvas" || tagName === "iframe" || L2_TRIGGER_RE.test(sliceScanned)) {
      spans.push({ kind: "html_iframe", start, end });
    } else {
      spans.push({ kind: "html_l1", start, end });
    }
    pos = end;
  }

  return spans;
}

export function splitRichSegments(
  text: string,
  renderPrefs: RenderPreferences = DEFAULT_RENDER_PREFERENCES,
): RichSegment[] {
  if (!text) return [];
  if (!renderPrefs.enableHtmlRender) {
    return [{ kind: "markdown", text, start: 0 }];
  }
  const overallKind = detectHtmlBlockKind(text);
  if (overallKind === "none") {
    return [{ kind: "markdown", text, start: 0 }];
  }

  const scanned = stripCodeSpansForScan(text);
  const rawSpans = scanTopLevelHtmlSpans(scanned);

  // Inline-only styled HTML (e.g. `<span style="color:gold">...</span>`) without block containers
  if (rawSpans.length === 0) {
    return [{ kind: "html_l1", html: text, start: 0 }];
  }

  // Collect ALL top-level <style> blocks first so styles declared once (even right above the top banner)
  // can be shared with later sibling HTML cards separated by Markdown prose.
  const allTopStyleBlocks = rawSpans
    .filter((s) => s.kind === "style")
    .map((s) => text.slice(s.start, s.end));

  // Merge adjacent HTML/style/script spans separated only by whitespace so `<style>+<div>+<script>` stay cohesive
  const merged: RawBlockSpan[] = [];
  for (const span of rawSpans) {
    const prev = merged[merged.length - 1];
    if (prev && !text.slice(prev.end, span.start).trim()) {
      const nextKind: RawBlockSpan["kind"] =
        prev.kind === "html_iframe" || span.kind === "html_iframe"
          ? "html_iframe"
          : prev.kind === "html_l1" || span.kind === "html_l1"
            ? "html_l1"
            : "style";
      prev.end = span.end;
      prev.kind = nextKind;
    } else {
      merged.push({ ...span });
    }
  }

  const standaloneStyleBlocks: string[] = [];
  const activeSpans: RawBlockSpan[] = [];
  for (const span of merged) {
    if (span.kind === "style") {
      standaloneStyleBlocks.push(text.slice(span.start, span.end));
    } else {
      activeSpans.push(span);
    }
  }
  const sharedStylePrefix = allTopStyleBlocks.join("\n");

  // Message contained only <style> blocks without HTML containers
  if (activeSpans.length === 0) {
    return [{ kind: "markdown", text, start: 0 }];
  }

  const segments: RichSegment[] = [];
  let cursor = 0;

  const pushProse = (slice: string, startOffset: number) => {
    if (!slice.trim()) return;
    const subKind = detectHtmlBlockKind(slice);
    if (subKind === "l1_html") {
      segments.push({
        kind: "html_l1",
        html: sharedStylePrefix ? `${sharedStylePrefix}\n${slice}` : slice,
        start: startOffset,
      });
    } else {
      segments.push({ kind: "markdown", text: slice, start: startOffset });
    }
  };

  for (const span of activeSpans) {
    if (span.start > cursor) {
      let proseSlice = text.slice(cursor, span.start);
      for (const styleBlock of standaloneStyleBlocks) {
        if (proseSlice.includes(styleBlock)) {
          proseSlice = proseSlice.replace(styleBlock, "");
        }
      }
      pushProse(proseSlice, cursor);
    }
    const rawBlock = text.slice(span.start, span.end);
    const hasOwnDoc = /<!doctype\s+html\b|<html[\s>]/i.test(rawBlock);
    const missingStyles = !hasOwnDoc
      ? allTopStyleBlocks.filter((styleBlock) => !rawBlock.includes(styleBlock))
      : [];
    const withSharedStyles = missingStyles.length > 0 ? `${missingStyles.join("\n")}\n${rawBlock}` : rawBlock;
    const finalKind: "html_l1" | "html_iframe" =
      span.kind === "html_iframe" && renderPrefs.enableIframeSandbox ? "html_iframe" : "html_l1";
    segments.push({ kind: finalKind, html: withSharedStyles, start: span.start });
    cursor = span.end;
  }

  if (cursor < text.length) {
    let tailSlice = text.slice(cursor);
    for (const styleBlock of standaloneStyleBlocks) {
      if (tailSlice.includes(styleBlock)) {
        tailSlice = tailSlice.replace(styleBlock, "");
      }
    }
    pushProse(tailSlice, cursor);
  }

  return segments;
}

const REPAIRABLE_TAGS = new Set(["think", "thinking", "status", "pose", "choices", "details"]);

export function detectUnclosedTags(text: string): string[] {
  if (!text || !text.includes("<")) return [];
  const scanned = stripCodeSpansForScan(text);
  const re = /<(\/?)(think|thinking|status|pose|choices|details)(?:\s[^>]*)?>/gi;
  const stack: string[] = [];
  for (let m = re.exec(scanned); m; m = re.exec(scanned)) {
    const isClose = Boolean(m[1]);
    const tag = m[2].toLowerCase();
    if (!REPAIRABLE_TAGS.has(tag)) continue;
    if (!isClose) {
      stack.push(tag);
    } else {
      const idx = stack.lastIndexOf(tag);
      if (idx >= 0) stack.splice(idx, 1);
    }
  }
  return stack.reverse();
}

export function repairUnclosedTags(text: string): string {
  const missing = detectUnclosedTags(text);
  if (missing.length === 0) return text;
  const suffix = missing.map((tag) => `</${tag}>`).join("\n");
  return `${text.replace(/\s+$/, "")}\n${suffix}`;
}
