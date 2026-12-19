export {
  buildSandboxedSrcdoc,
  DEFAULT_RENDER_PREFERENCES,
  detectHtmlBlockKind,
  detectUnclosedTags,
  repairUnclosedTags,
  sanitizeL1Html,
  scopeCss,
  splitRichSegments,
  type HtmlBlockKind,
  type RenderPreferences,
  type RichSegment,
} from "./htmlSanitizer.ts";

export type DisplayRegexRule = {
  id?: string;
  name?: string;
  find_regex?: string;
  replace_string?: string;
  trim_strings?: string[];
  placement?: number[];
  disabled?: boolean;
  markdown_only?: boolean;
  prompt_only?: boolean;
  substitute_regex?: number;
  min_depth?: number | null;
  max_depth?: number | null;
  owner_kind?: string;
};

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function expandRegexMacros(pattern: string, mode: number, userName: string, charName: string): string {
  if (mode !== 1 && mode !== 2) return pattern;
  return pattern.replace(/\{\{\s*(user|char)\s*\}\}/gi, (_m, token: string) => {
    const raw = token.toLowerCase() === "user" ? userName : charName;
    return mode === 2 ? escapeRegExpLiteral(raw) : raw;
  });
}

export function applyDisplayRegexRules(
  text: string,
  rules: readonly DisplayRegexRule[] | undefined,
  options: {
    placement?: number;
    depth?: number | null;
    userName?: string;
    charName?: string;
  } = {},
): string {
  if (!text || !Array.isArray(rules) || rules.length === 0) return text;
  const placement = options.placement ?? 2;
  const depth = options.depth ?? null;
  const userName = options.userName ?? "用户";
  const charName = options.charName ?? "助手";

  let current = text;
  for (const rule of rules) {
    if (!rule || rule.disabled || rule.prompt_only) continue;
    const placements = Array.isArray(rule.placement) && rule.placement.length > 0 ? rule.placement : [2];
    if (!placements.includes(placement)) continue;
    if (depth !== null && depth !== undefined) {
      if (typeof rule.min_depth === "number" && depth < rule.min_depth) continue;
      if (typeof rule.max_depth === "number" && depth > rule.max_depth) continue;
    }
    const rawFind = String(rule.find_regex ?? "");
    if (!rawFind) continue;
    const expandedFind = expandRegexMacros(rawFind, Number(rule.substitute_regex ?? 0), userName, charName);
    const wrapped = expandedFind.match(/^\/([\s\S]*)\/([gimsuy]*)$/);
    let regex: RegExp;
    try {
      regex = wrapped ? new RegExp(wrapped[1], wrapped[2]) : new RegExp(expandedFind, "gm");
    } catch {
      continue;
    }
    const trims = Array.isArray(rule.trim_strings)
      ? rule.trim_strings.filter((item: unknown): item is string => typeof item === "string" && item.length > 0)
      : [];
    const replaceStr = String(rule.replace_string ?? "");

    try {
      current = current.replace(regex, (...args: unknown[]) => {
        const fullMatch = String(args[0] ?? "");
        // Capture groups lie between args[1] and the offset number
        const groups: string[] = [];
        for (let idx = 1; idx < args.length; idx++) {
          if (typeof args[idx] === "number") break;
          groups.push(typeof args[idx] === "string" ? (args[idx] as string) : "");
        }
        let trimmedMatch = fullMatch;
        for (const t of trims) {
          trimmedMatch = trimmedMatch.split(t).join("");
        }
        if (!replaceStr.includes("$") && !replaceStr.includes("{{match}}")) {
          return replaceStr;
        }
        return replaceStr.replace(/\$(\$|&|\d{1,2})|\{\{match\}\}/g, (tok, code?: string) => {
          if (tok === "{{match}}") return trimmedMatch;
          if (code === "$") return "$";
          if (code === "&") return trimmedMatch;
          if (code) {
            const gIdx = Number(code) - 1;
            if (gIdx >= 0 && gIdx < groups.length) return groups[gIdx];
          }
          return tok;
        });
      });
    } catch {
      continue;
    }
  }
  return current;
}

export type MessagePart = {
  kind: "markdown" | "pose" | "choices" | "thinking" | "var_update";
  text: string;
  start: number;
  closed: boolean;
};

function escapedAt(text: string, index: number) {
  let slashes = 0;
  while (index > 0 && text[--index] === "\\") slashes++;
  return slashes % 2 === 1;
}

export function splitMessageContent(text: string, streaming = false): MessagePart[] {
  const parts: MessagePart[] = [];
  const tokens = /(^ {0,3}(`{3,}|~{3,})[^\r\n]*(?:\r?\n|$))|(`+)|(<(\/?)(pose|choices|think|thinking|updatevariable|update_variable)(?:\s[^>]*)?>)/gim;
  let plainStart = 0;
  let protectedUntil = 0;
  let opened: { kind: "pose" | "choices" | "thinking" | "var_update"; tag: string; start: number; contentStart: number } | undefined;
  const append = (part: MessagePart) => {
    if (part.text.trim() || part.kind !== "markdown") parts.push(part);
  };
  for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
    if (escapedAt(text, match.index)) continue;
    if (match[2]) {
      const fence = match[2];
      const end = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*(?:\\r?\\n|$)`, "gm");
      end.lastIndex = tokens.lastIndex;
      const closing = end.exec(text);
      tokens.lastIndex = closing ? end.lastIndex : text.length;
      protectedUntil = tokens.lastIndex;
      continue;
    }
    if (match[3]) {
      const ticks = /`+/g;
      ticks.lastIndex = tokens.lastIndex;
      for (let closing = ticks.exec(text); closing; closing = ticks.exec(text)) {
        if (closing[0].length === match[3].length) {
          tokens.lastIndex = ticks.lastIndex;
          protectedUntil = tokens.lastIndex;
          break;
        }
      }
      continue;
    }
    const rawTag = match[6].toLowerCase();
    const kind = (
      rawTag === "think" || rawTag === "thinking"
        ? "thinking"
        : rawTag === "updatevariable" || rawTag === "update_variable"
          ? "var_update"
          : rawTag
    ) as "pose" | "choices" | "thinking" | "var_update";
    if (!match[5] && !opened) {
      append({ kind: "markdown", text: text.slice(plainStart, match.index), start: plainStart, closed: true });
      opened = { kind, tag: rawTag, start: match.index, contentStart: tokens.lastIndex };
    } else if (match[5] && opened?.tag === rawTag) {
      append({ kind: opened.kind, text: text.slice(opened.contentStart, match.index), start: opened.start, closed: true });
      opened = undefined;
      plainStart = tokens.lastIndex;
    }
  }
  let visibleEnd = text.length;
  // Hold unfinished delimiters until the next stream chunk, including closing tags.
  if (streaming) {
    const angle = text.lastIndexOf("<");
    const suffix = text.slice(angle).toLowerCase();
    if (angle >= protectedUntil && (["<pose>", "</pose>", "<choices>", "</choices>", "<think>", "</think>", "<thinking>", "</thinking>", "<updatevariable>", "</updatevariable>", "<update_variable>", "</update_variable>"].some((tag) => tag.startsWith(suffix))
      || /^<\/?(?:pose|choices|think|thinking|updatevariable|update_variable)\s*$/.test(suffix)) && !escapedAt(text, angle)) visibleEnd = angle;
  }
  if (opened) {
    append({ kind: opened.kind, text: text.slice(opened.contentStart, visibleEnd), start: opened.start, closed: false });
  } else {
    append({ kind: "markdown", text: text.slice(plainStart, visibleEnd), start: plainStart, closed: true });
  }
  return parts;
}

export type PostprocessRuleLike = {
  id?: string;
  name?: string;
  find?: string;
  replace?: string;
  pattern?: string;
  replacement?: string;
  scope?: string;
  enabled?: boolean;
};

export type PostprocessConfig = {
  strip_tags?: string[];
  rules?: PostprocessRuleLike[];
} | null;

const DEFAULT_STRIP_TAGS = ["pose", "choices", "updatevariable", "update_variable"];
const VALID_TAG_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,49}$/;

export function normalizeStripTags(postprocess?: PostprocessConfig): string[] {
  if (!postprocess || typeof postprocess !== "object" || !("strip_tags" in postprocess)) {
    return DEFAULT_STRIP_TAGS;
  }
  if (!Array.isArray(postprocess.strip_tags)) return DEFAULT_STRIP_TAGS;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of postprocess.strip_tags) {
    const cleaned = String(item ?? "").trim().replace(/^[<\s]+|[>\s]+$/g, "").toLowerCase();
    if (cleaned && !seen.has(cleaned) && VALID_TAG_RE.test(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

export function applyPostprocessRules(
  text: string,
  postprocess: PostprocessConfig | undefined,
  targetScope: "prompt" | "display",
): string {
  if (!text || !postprocess || !Array.isArray(postprocess.rules) || postprocess.rules.length === 0) {
    return text;
  }
  const allowed = targetScope === "prompt" ? ["prompt", "both"] : ["display", "both"];
  let current = text;
  for (const rule of postprocess.rules) {
    if (!rule || !rule.enabled) continue;
    const scope = String(rule.scope || "both").toLowerCase();
    if (!allowed.includes(scope)) continue;
    const rawFind = String(rule.find ?? rule.pattern ?? "");
    if (!rawFind) continue;
    const replaceStr = String(rule.replace ?? rule.replacement ?? "");
    const wrapped = rawFind.match(/^\/([\s\S]*)\/([gimsuy]*)$/);
    try {
      const regex = wrapped ? new RegExp(wrapped[1], wrapped[2]) : new RegExp(rawFind, "gm");
      current = current.replace(regex, replaceStr);
    } catch {
      /* Ignore malformed user regex while typing. */
    }
  }
  return current;
}

function stripTagsOutsideCode(text: string, tags: string[]): string {
  if (!text || tags.length === 0) return text;
  const lowerText = text.toLowerCase();
  if (!tags.some((tag) => lowerText.includes(tag))) return text;
  const escapedTags = tags.map((tag) => tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const tokens = new RegExp(`(^ {0,3}(\`{3,}|~{3,})[^\\r\\n]*(?:\\r?\\n|$))|(\`+)|(<(\\/?)(${escapedTags})\\s*>)`, "gim");
  const intervals: [number, number][] = [];
  let plainStart = 0;
  let opened: string | undefined;
  let strippedAny = false;

  for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
    if (escapedAt(text, match.index)) continue;
    if (match[2]) {
      const fence = match[2];
      const end = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*(?:\\r?\\n|$)`, "gm");
      end.lastIndex = tokens.lastIndex;
      const closing = end.exec(text);
      tokens.lastIndex = closing ? end.lastIndex : text.length;
      continue;
    }
    if (match[3]) {
      const ticks = /`+/g;
      ticks.lastIndex = tokens.lastIndex;
      for (let closing = ticks.exec(text); closing; closing = ticks.exec(text)) {
        if (closing[0].length === match[3].length) {
          tokens.lastIndex = ticks.lastIndex;
          break;
        }
      }
      continue;
    }
    const kind = match[6].toLowerCase();
    if (!match[5] && !opened) {
      intervals.push([plainStart, match.index]);
      opened = kind;
      strippedAny = true;
    } else if (match[5] && opened === kind) {
      opened = undefined;
      plainStart = tokens.lastIndex;
    }
  }

  if (!opened) {
    intervals.push([plainStart, text.length]);
  } else {
    strippedAny = true;
  }

  if (!strippedAny) return text;
  const nonEmpty = intervals.filter(([start, end]) => text.slice(start, end).trim().length > 0);
  if (nonEmpty.length === 0) return "";

  const parts: string[] = [];
  for (let idx = 0; idx < nonEmpty.length; idx++) {
    const [start, end] = nonEmpty[idx];
    let piece = text.slice(start, end);
    if (idx === 0) {
      if (start > 0) piece = piece.replace(/^(?:[ \t]*\r?\n)+/, "");
    } else {
      const prevPiece = parts[parts.length - 1];
      const prevCore = prevPiece.replace(/[ \t\r\n]+$/, "");
      const prevWs = prevPiece.slice(prevCore.length);
      const currLstrip = piece.replace(/^[ \t\r\n]+/, "");
      const currWs = piece.slice(0, piece.length - currLstrip.length);
      const prevEnd = nonEmpty[idx - 1][1];
      const betweenWs = intervals
        .filter(([s, e]) => s >= prevEnd && e <= start)
        .map(([s, e]) => text.slice(s, e))
        .join("");
      const lineBreaks = (prevWs + betweenWs + currWs).split("\n").length - 1;
      if (lineBreaks >= 2) {
        parts[parts.length - 1] = `${prevCore}\n\n`;
        piece = currLstrip;
      } else if (lineBreaks === 1) {
        parts[parts.length - 1] = `${prevCore}\n`;
        piece = currLstrip;
      }
    }
    if (idx === nonEmpty.length - 1 && end < text.length) {
      piece = piece.replace(/[ \t\r\n]+$/, "");
    }
    parts.push(piece);
  }
  return parts.join("");
}

export function stripAssistantUiTags(text: string, postprocess?: PostprocessConfig): string {
  if (!text) return text;
  const tags = normalizeStripTags(postprocess);
  const withoutTags = stripTagsOutsideCode(text, tags);
  const cleaned = applyPostprocessRules(withoutTags, postprocess, "prompt");
  if (cleaned !== text && !cleaned.trim()) return "";
  return cleaned;
}

export function parseChoices(text: string) {
  const matches = [...text.matchAll(/^[ \t]*(\d+)\.[ \t]*\u3010([^\u3011\r\n]+)\u3011[ \t]*/gm)];
  return {
    leadingText: text.slice(0, matches[0]?.index ?? text.length).trim(),
    choices: matches.map((match, index) => {
      const end = matches[index + 1]?.index ?? text.length;
      return {
        number: match[1],
        label: match[2],
        description: text.slice(match.index + match[0].length, end).trim(),
        text: text.slice(match.index, end).trim(),
      };
    }),
  };
}
