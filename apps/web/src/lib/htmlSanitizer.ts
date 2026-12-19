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

const BLOCK_HTML_TAG_RE = /<(?:style|div|section|article|header|footer|main|nav|aside|table|figure|svg|form)\b[^>]*>/i;
const STYLED_INLINE_HTML_RE = /<(?:span|p|a|b|i|strong|em|h[1-6]|ul|ol|li|details)\b[^>]*\b(?:style|class)\s*=/i;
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
        const replaced = sel.replace(/^(?:html|body|:root)\b/i, scopePrefix);
        return replaced;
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
    // ch === "{" -> find matching "}"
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
      // Drop unknown at-rules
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
  out = out.replace(/\b(href|src|xlink:href|action|formaction)\s*=\s*(?:"\s*(?:javascript|vbscript|data:text\/html)[^"]*"|'\s*(?:javascript|vbscript|data:text\/html)[^']*'|(?:javascript|vbscript):[^\s>]+)/gi, '$1=""');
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
  const headInject = [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    `<style>${themeVars}html,body{margin:0;padding:0;background:transparent;color:var(--pt-ink);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:14px;line-height:1.6;overflow-x:auto;overflow-y:hidden;}img,svg,video,canvas{max-width:100%;height:auto;}table{max-width:100%;}</style>`,
    `<script>(function(){var fid=${JSON.stringify(safeId)};var raf=0;function postHeight(){if(raf)return;raf=requestAnimationFrame(function(){raf=0;var h=Math.max(document.documentElement?document.documentElement.scrollHeight:0,document.body?document.body.scrollHeight:0,32);try{parent.postMessage({type:"prismtale:resize",frameId:fid,height:Math.min(h,4000)},"*");}catch(_e){}});}window.PrismTale={sendMessage:function(t){if(typeof t==="string"&&t.trim()){try{parent.postMessage({type:"prismtale:action",frameId:fid,text:t.trim()},"*");}catch(_e){}}},triggerSlash:function(c){if(typeof c==="string"&&c.trim()){try{parent.postMessage({type:"prismtale:action",frameId:fid,text:c.trim()},"*");}catch(_e){}}}};window.addEventListener("load",postHeight);window.addEventListener("resize",postHeight);document.addEventListener("click",function(e){var el=e.target&&e.target.closest?e.target.closest("[data-prismtale-send]"):null;if(el){var txt=el.getAttribute("data-prismtale-send");if(txt)window.PrismTale.sendMessage(txt);}postHeight();});if(typeof ResizeObserver!=="undefined"){try{new ResizeObserver(postHeight).observe(document.documentElement);}catch(_e){}}if(typeof MutationObserver!=="undefined"){try{new MutationObserver(postHeight).observe(document.documentElement,{childList:true,subtree:true,attributes:true,characterData:true});}catch(_e){}}setTimeout(postHeight,40);setTimeout(postHeight,240);})();</script>`,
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

export function splitRichSegments(
  text: string,
  renderPrefs: RenderPreferences = DEFAULT_RENDER_PREFERENCES,
): RichSegment[] {
  if (!text) return [];
  if (!renderPrefs.enableHtmlRender) {
    return [{ kind: "markdown", text, start: 0 }];
  }
  const kind = detectHtmlBlockKind(text);
  if (kind === "none") {
    return [{ kind: "markdown", text, start: 0 }];
  }
  const scanned = stripCodeSpansForScan(text);

  if (kind === "l2_iframe") {
    const docStart = scanned.search(/<!doctype\s+html\b|<html[\s>]/i);
    if (docStart >= 0) {
      const closeMatch = /<\/html\s*>/i.exec(scanned.slice(docStart));
      const docEnd = closeMatch ? docStart + closeMatch.index + closeMatch[0].length : text.length;
      const segments: RichSegment[] = [];
      const before = text.slice(0, docStart);
      if (before.trim()) segments.push({ kind: "markdown", text: before, start: 0 });
      const htmlSlice = text.slice(docStart, docEnd);
      segments.push({
        kind: renderPrefs.enableIframeSandbox ? "html_iframe" : "html_l1",
        html: htmlSlice,
        start: docStart,
      });
      const after = text.slice(docEnd);
      if (after.trim()) segments.push({ kind: "markdown", text: after, start: docEnd });
      return segments;
    }
    // Inline <script>/<canvas> fragment without <html> wrapper: split leading prose if any
    const firstHtml = scanned.search(/<(?:style|div|section|article|table|script|canvas|iframe|details)\b[^>]*>/i);
    if (firstHtml > 0) {
      const before = text.slice(0, firstHtml);
      const htmlPart = text.slice(firstHtml);
      const segments: RichSegment[] = [];
      if (before.trim()) segments.push({ kind: "markdown", text: before, start: 0 });
      segments.push({
        kind: renderPrefs.enableIframeSandbox ? "html_iframe" : "html_l1",
        html: htmlPart,
        start: firstHtml,
      });
      return segments;
    }
    return [{ kind: renderPrefs.enableIframeSandbox ? "html_iframe" : "html_l1", html: text, start: 0 }];
  }

  // L1 HTML: split leading Markdown prose from trailing HTML status card if present
  const firstTagIdx = scanned.search(BLOCK_HTML_TAG_RE);
  const effectiveIdx = firstTagIdx >= 0 ? firstTagIdx : scanned.search(STYLED_INLINE_HTML_RE);
  if (effectiveIdx > 0) {
    const before = text.slice(0, effectiveIdx);
    const htmlPart = text.slice(effectiveIdx);
    if (before.trim()) {
      return [
        { kind: "markdown", text: before, start: 0 },
        { kind: "html_l1", html: htmlPart, start: effectiveIdx },
      ];
    }
  }
  return [{ kind: "html_l1", html: text, start: 0 }];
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
