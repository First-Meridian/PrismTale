import { Brain, Check, Code2, Copy, LoaderCircle, Play, RotateCcw } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import {
  applyDisplayRegexRules,
  applyPostprocessRules,
  buildSandboxedSrcdoc,
  DEFAULT_RENDER_PREFERENCES,
  parseChoices,
  sanitizeL1Html,
  splitMessageContent,
  splitRichSegments,
  type DisplayRegexRule,
  type PostprocessConfig,
  type RenderPreferences,
} from "../lib/messageContent";

export const ReasoningBlock = memo(function ReasoningBlock({
  text,
  streaming = false,
  defaultOpen = false,
  displayRegexRules,
  messageDepth = 0,
  userName,
  charName,
}: {
  text: string;
  streaming?: boolean;
  defaultOpen?: boolean;
  displayRegexRules?: readonly DisplayRegexRule[];
  messageDepth?: number;
  userName?: string;
  charName?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const transformed = displayRegexRules && displayRegexRules.length > 0
    ? applyDisplayRegexRules(text, displayRegexRules, { placement: 6, depth: messageDepth, userName, charName })
    : text;
  const cleaned = transformed.trim();
  if (!cleaned && !streaming) return null;

  return (
    <details
      className="message-reasoning"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        {streaming ? <LoaderCircle size={13} className="animate-spin" /> : <Brain size={13} />}
        <span>{streaming ? "正在思考…" : "思考过程"}</span>
        {cleaned && <small>{cleaned.length.toLocaleString()} 字</small>}
        <span className="message-reasoning-hint">{open ? "收起" : "展开"}</span>
      </summary>
      <div className="message-reasoning-body">{cleaned || "…"}</div>
    </details>
  );
});

export function CopyButton({ text, label = "复制" }: { text: string; label?: string }) {
  const [status, setStatus] = useState("");
  return <button type="button" className="copy-button" title={label} aria-label={label} onClick={async () => {
    try { await navigator.clipboard.writeText(text); setStatus("已复制"); }
    catch { setStatus("复制失败"); }
  }} onBlur={() => setStatus("")}>
    {status === "已复制" ? <Check size={14} /> : <Copy size={14} />}{status || label}
  </button>;
}

function CodeBlock({ children, ...props }: ComponentPropsWithoutRef<"pre">) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState("");
  return <div className="code-block">
    <div className="code-toolbar"><span>代码</span><button type="button" className="copy-button" onClick={async () => {
      try { await navigator.clipboard.writeText(ref.current?.textContent ?? ""); setCopied("已复制"); }
      catch { setCopied("复制失败"); }
    }} onBlur={() => setCopied("")}><Copy size={14} />{copied || "复制代码"}</button></div>
    <pre {...props} ref={ref}>{children}</pre>
  </div>;
}

const MarkdownBody = memo(function MarkdownBody({
  text,
  streaming = false,
  allowExternalMedia = false,
}: {
  text: string;
  streaming?: boolean;
  allowExternalMedia?: boolean;
}) {
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={streaming ? [] : [[rehypeHighlight, { detect: false }]]}
    components={{
      pre: ({ node: _node, ...props }) => <CodeBlock {...props} />,
      table: ({ node: _node, ...props }) => <div className="table-scroll"><table {...props} /></div>,
      a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
      img: ({ src, alt }) => {
        const safeSrc = typeof src === "string" ? src.trim() : "";
        const allowed = Boolean(
          safeSrc && (
            safeSrc.startsWith("/api/") ||
            safeSrc.startsWith("data:image/") ||
            (allowExternalMedia && /^https?:\/\//i.test(safeSrc))
          ),
        );
        if (allowed) {
          return <img src={safeSrc} alt={alt || ""} loading="lazy" className="my-2 max-w-full rounded-lg border border-ui-line" />;
        }
        return <span className="text-ui-dim">[图片：{alt || "未加载"}]</span>;
      },
    }}>{text}</ReactMarkdown></div>;
});

const SanitizedHtmlBlock = memo(function SanitizedHtmlBlock({
  html,
  scopeId,
  allowExternalMedia,
  onChoice,
  choicesDisabled,
}: {
  html: string;
  scopeId: string;
  allowExternalMedia: boolean;
  onChoice?: (text: string, description: string) => void;
  choicesDisabled?: boolean;
}) {
  const sanitized = useMemo(
    () => sanitizeL1Html(html, scopeId, allowExternalMedia),
    [html, scopeId, allowExternalMedia],
  );
  return (
    <div
      className="l1-html-block"
      data-msg-scope={scopeId}
      onClick={(event) => {
        if (choicesDisabled || !onChoice) return;
        const target = event.target as HTMLElement | null;
        const actionEl = target?.closest?.("[data-prismtale-send]") as HTMLElement | null;
        const payload = actionEl?.getAttribute("data-prismtale-send")?.trim();
        if (payload) {
          event.preventDefault();
          onChoice(payload, payload);
        }
      }}
    >
      {sanitized.scopedCss && <style>{sanitized.scopedCss}</style>}
      <div dangerouslySetInnerHTML={{ __html: sanitized.html }} />
    </div>
  );
});

export type ChatMessageSummaryItem = {
  message_id: number;
  id: string;
  role: string;
  is_user: boolean;
  name: string;
  message: string;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sliceChatMessages(
  items: readonly ChatMessageSummaryItem[],
  range: unknown,
): ChatMessageSummaryItem[] {
  if (items.length === 0) return [];
  if (range === undefined || range === null || range === "") return [...items];
  const resolveIdx = (n: number) => (n < 0 ? Math.max(0, items.length + n) : Math.min(items.length - 1, n));
  if (typeof range === "number" && Number.isFinite(range)) {
    const idx = resolveIdx(Math.trunc(range));
    return items[idx] ? [items[idx]] : [];
  }
  if (typeof range === "string") {
    const trimmed = range.trim();
    if (trimmed === "{{lastMessageId}}") {
      return [items[items.length - 1]];
    }
    const span = trimmed.match(/^(-?\d+)\s*-\s*(-?\d+)$/);
    if (span) {
      const a = resolveIdx(Number(span[1]));
      const b = resolveIdx(Number(span[2]));
      const start = Math.min(a, b);
      const end = Math.max(a, b);
      return items.slice(start, end + 1);
    }
    const single = Number(trimmed);
    if (Number.isFinite(single)) {
      const idx = resolveIdx(Math.trunc(single));
      return items[idx] ? [items[idx]] : [];
    }
  }
  return [...items];
}

const SandboxedHtmlFrame = memo(function SandboxedHtmlFrame({
  html,
  frameId,
  allowExternalMedia,
  deferred,
  onChoice,
  choicesDisabled,
  sessionVariables,
  onUpdateVariables,
  chatMessagesSummary,
}: {
  html: string;
  frameId: string;
  allowExternalMedia: boolean;
  deferred: boolean;
  onChoice?: (text: string, description: string) => void;
  choicesDisabled?: boolean;
  sessionVariables?: Record<string, unknown>;
  onUpdateVariables?: (variables: Record<string, unknown>, merge: boolean) => Promise<Record<string, unknown>> | void;
  chatMessagesSummary?: readonly ChatMessageSummaryItem[];
}) {
  const [activated, setActivated] = useState(!deferred);
  const [showSource, setShowSource] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [height, setHeight] = useState(140);
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    typeof document !== "undefined" && document.documentElement.dataset.theme === "light" ? "light" : "dark",
  );
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const varsRef = useRef(sessionVariables);
  const updateVarsRef = useRef(onUpdateVariables);
  const messagesRef = useRef(chatMessagesSummary);
  varsRef.current = sessionVariables;
  updateVarsRef.current = onUpdateVariables;
  messagesRef.current = chatMessagesSummary;

  useEffect(() => {
    if (!deferred) setActivated(true);
  }, [deferred]);

  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const obs = new MutationObserver(() => {
      setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!activated || showSource || typeof window === "undefined") return;
    const onMessage = (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const data = event.data as {
        type?: string;
        frameId?: string;
        height?: number;
        text?: string;
        id?: string;
        method?: string;
        args?: unknown[];
      } | null;
      if (!data || typeof data !== "object" || data.frameId !== frameId) return;
      if (data.type === "prismtale:resize" && typeof data.height === "number" && Number.isFinite(data.height)) {
        setHeight(Math.max(48, Math.min(4000, Math.ceil(data.height))));
      } else if (data.type === "prismtale:action" && typeof data.text === "string" && data.text.trim()) {
        if (!choicesDisabled && onChoice) {
          onChoice(data.text.trim(), data.text.trim());
        }
      } else if (data.type === "prismtale:rpc_request" && typeof data.id === "string" && typeof data.method === "string") {
        const rpcId = data.id;
        const args = Array.isArray(data.args) ? data.args : [];
        const reply = (ok: boolean, result?: unknown, error?: string) => {
          try {
            iframeRef.current?.contentWindow?.postMessage(
              { type: "prismtale:rpc_response", frameId, id: rpcId, ok, ...(ok ? { result } : { error }) },
              "*",
            );
          } catch {
            /* Ignore detached iframe errors. */
          }
        };
        if (data.method === "getVariables") {
          try {
            reply(true, JSON.parse(JSON.stringify(varsRef.current ?? {})));
          } catch {
            reply(true, {});
          }
          return;
        }
        if (data.method === "getChatMessages") {
          reply(true, sliceChatMessages(messagesRef.current ?? [], args[0]));
          return;
        }
        if (data.method === "replaceVariables" || data.method === "insertOrAssignVariables") {
          const payload = args[0];
          if (!isPlainRecord(payload)) {
            reply(false, undefined, "variables payload must be an object");
            return;
          }
          try {
            if (JSON.stringify(payload).length > 262144) {
              reply(false, undefined, "variables payload exceeds 256KB limit");
              return;
            }
          } catch {
            reply(false, undefined, "variables payload is not serializable");
            return;
          }
          const handler = updateVarsRef.current;
          if (!handler) {
            reply(false, undefined, "variables are read-only in this view");
            return;
          }
          const merge = data.method === "insertOrAssignVariables";
          void Promise.resolve(handler(payload, merge))
            .then((updated) => reply(true, updated ?? payload))
            .catch((err) => reply(false, undefined, err instanceof Error ? err.message : String(err)));
          return;
        }
        if (data.method === "triggerSlash") {
          const raw = typeof args[0] === "string" ? args[0].trim().replace(/^\/(?:send|say)\s+/i, "").trim() : "";
          if (raw && !choicesDisabled && onChoice) {
            onChoice(raw, raw);
          }
          reply(true, null);
          return;
        }
        reply(false, undefined, `unsupported_method:${data.method}`);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [activated, showSource, frameId, choicesDisabled, onChoice]);

  const srcdoc = useMemo(
    () => (activated ? buildSandboxedSrcdoc(html, theme, frameId, allowExternalMedia) : ""),
    [activated, html, theme, frameId, allowExternalMedia],
  );

  if (!activated) {
    return (
      <div className="iframe-deferred-card">
        <div className="flex items-center gap-2 text-xs text-ui-dim">
          <Code2 size={14} />
          <span>交互式 HTML 沙盒卡片（较早楼层已自动休眠以保持性能）</span>
        </div>
        <button type="button" className="btn subtle text-xs" onClick={() => setActivated(true)}>
          <Play size={13} />点击激活此楼层交互卡片
        </button>
      </div>
    );
  }

  return (
    <div className="sandboxed-html-frame-wrap">
      <div className="sandboxed-html-bar">
        <span className="flex items-center gap-1.5 text-[11px] text-ui-dim">
          <Code2 size={12} />
          <span>沙盒交互卡片 · TavernHelper</span>
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="sandboxed-html-btn"
            onClick={() => setShowSource((v) => !v)}
          >
            {showSource ? "返回渲染" : "源码"}
          </button>
          {!showSource && (
            <button
              type="button"
              className="sandboxed-html-btn"
              title="重新载入沙盒卡片"
              onClick={() => {
                setHeight(140);
                setReloadNonce((n) => n + 1);
              }}
            >
              <RotateCcw size={11} />重置
            </button>
          )}
        </div>
      </div>
      {showSource ? (
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words bg-ui-bg p-3 font-mono text-[11px] leading-5 text-ui-dim">
          {html}
        </pre>
      ) : (
        <iframe
          key={reloadNonce}
          ref={iframeRef}
          className="sandboxed-html-frame"
          title="交互式内容卡片"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={srcdoc}
          style={{ height: `${height}px` }}
        />
      )}
    </div>
  );
});

type MarkdownProps = {
  text: string;
  streaming?: boolean;
  choicesDisabled?: boolean;
  postprocess?: PostprocessConfig;
  displayRegexRules?: readonly DisplayRegexRule[];
  renderPrefs?: RenderPreferences;
  messageDepth?: number;
  messageId?: string;
  userName?: string;
  charName?: string;
  onChoice?: (text: string, description: string) => void;
  sessionVariables?: Record<string, unknown>;
  onUpdateVariables?: (variables: Record<string, unknown>, merge: boolean) => Promise<Record<string, unknown>> | void;
  chatMessagesSummary?: readonly ChatMessageSummaryItem[];
};

export const Markdown = memo(function Markdown({
  text,
  streaming = false,
  choicesDisabled = false,
  postprocess,
  displayRegexRules,
  renderPrefs,
  messageDepth = 0,
  messageId = "msg",
  userName,
  charName,
  onChoice,
  sessionVariables,
  onUpdateVariables,
  chatMessagesSummary,
}: MarkdownProps) {
  const effectivePrefs = renderPrefs ?? DEFAULT_RENDER_PREFERENCES;
  const effectiveText = displayRegexRules && displayRegexRules.length > 0
    ? applyDisplayRegexRules(text, displayRegexRules, { placement: 2, depth: messageDepth, userName, charName })
    : postprocess
      ? applyPostprocessRules(text, postprocess, "display")
      : text;
  const safeMsgKey = String(messageId || "msg").replace(/[^a-zA-Z0-9_-]/g, "") || "msg";
  return <div className="message-content">{splitMessageContent(effectiveText, streaming).map((part) => {
    if (part.kind === "markdown") {
      if (streaming || !effectivePrefs.enableHtmlRender) {
        return <MarkdownBody key={part.start} text={part.text} streaming={streaming} allowExternalMedia={effectivePrefs.allowExternalMedia} />;
      }
      const segments = splitRichSegments(part.text, effectivePrefs);
      if (segments.length === 1 && segments[0].kind === "markdown") {
        return <MarkdownBody key={part.start} text={segments[0].text} streaming={false} allowExternalMedia={effectivePrefs.allowExternalMedia} />;
      }
      return (
        <div key={part.start} className="rich-segments space-y-2">
          {segments.map((seg) => {
            if (seg.kind === "markdown") {
              return <MarkdownBody key={seg.start} text={seg.text} streaming={false} allowExternalMedia={effectivePrefs.allowExternalMedia} />;
            }
            if (seg.kind === "html_iframe") {
              const frameId = `${safeMsgKey}_${part.start}_${seg.start}`;
              const deferred = effectivePrefs.iframeRenderDepth >= 0 && messageDepth >= effectivePrefs.iframeRenderDepth;
              return (
                <SandboxedHtmlFrame
                  key={seg.start}
                  html={seg.html}
                  frameId={frameId}
                  allowExternalMedia={effectivePrefs.allowExternalMedia}
                  deferred={deferred}
                  onChoice={onChoice}
                  choicesDisabled={choicesDisabled || streaming}
                  sessionVariables={sessionVariables}
                  onUpdateVariables={onUpdateVariables}
                  chatMessagesSummary={chatMessagesSummary}
                />
              );
            }
            const scopeId = `${safeMsgKey}_${part.start}_${seg.start}`;
            return (
              <SanitizedHtmlBlock
                key={seg.start}
                html={seg.html}
                scopeId={scopeId}
                allowExternalMedia={effectivePrefs.allowExternalMedia}
                onChoice={onChoice}
                choicesDisabled={choicesDisabled || streaming}
              />
            );
          })}
        </div>
      );
    }
    if (part.kind === "thinking") {
      const thinkText = displayRegexRules && displayRegexRules.length > 0
        ? applyDisplayRegexRules(part.text, displayRegexRules, { placement: 6, depth: messageDepth, userName, charName })
        : part.text;
      return <ReasoningBlock key={part.start} text={thinkText} streaming={streaming && !part.closed} defaultOpen={streaming && !part.closed} />;
    }
    if (part.kind === "pose") return <details key={part.start} className="message-pose">
      <summary>姿态与状态 <span>点击展开 / 收起</span></summary>
      <div className="message-pose-content"><MarkdownBody text={part.text} streaming={streaming} allowExternalMedia={effectivePrefs.allowExternalMedia} /></div>
    </details>;
    if (part.kind === "var_update") {
      if (streaming && !part.closed) {
        return <p key={part.start} className="mt-2 inline-flex items-center gap-1.5 text-xs text-ui-dim"><LoaderCircle size={12} className="animate-spin" />正在更新会话变量…</p>;
      }
      const trimmedVar = part.text.trim();
      if (!trimmedVar) return null;
      return <details key={part.start} className="message-pose">
        <summary>会话变量更新 <span>点击查看原始指令</span></summary>
        <div className="message-pose-content"><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-ui-dim">{trimmedVar}</pre></div>
      </details>;
    }
    const { leadingText, choices } = parseChoices(part.text);
    const disabled = choicesDisabled || streaming || !part.closed || !onChoice;
    return <section key={part.start} className="message-choices" aria-label="可选回复">
      <div className="message-choices-heading">可选回复{!disabled && <span>点击选择操作</span>}</div>
      {leadingText && <MarkdownBody text={leadingText} streaming={streaming} allowExternalMedia={effectivePrefs.allowExternalMedia} />}
      <div className="message-choice-list">{choices.map((choice, index) => <button key={index} type="button" className="message-choice"
        aria-haspopup="dialog" disabled={disabled} onClick={() => { if (!disabled) onChoice?.(choice.text, choice.description); }}>
        <span className="message-choice-number">{choice.number}.</span>
        <span className="message-choice-content"><strong>【{choice.label}】</strong>{choice.description && <span>{choice.description}</span>}</span>
      </button>)}</div>
    </section>;
  })}</div>;
});
