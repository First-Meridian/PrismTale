import { Brain, Check, Copy, LoaderCircle } from "lucide-react";
import { memo, useRef, useState, type ComponentPropsWithoutRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { applyPostprocessRules, parseChoices, splitMessageContent, type PostprocessConfig } from "../lib/messageContent";

export const ReasoningBlock = memo(function ReasoningBlock({
  text,
  streaming = false,
  defaultOpen = false,
}: {
  text: string;
  streaming?: boolean;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const cleaned = text.trim();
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

const MarkdownBody = memo(function MarkdownBody({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={streaming ? [] : [[rehypeHighlight, { detect: false }]]}
    components={{
      pre: ({ node: _node, ...props }) => <CodeBlock {...props} />,
      table: ({ node: _node, ...props }) => <div className="table-scroll"><table {...props} /></div>,
      a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
      img: ({ alt }) => <span className="text-ui-dim">[图片：{alt || "未加载"}]</span>,
    }}>{text}</ReactMarkdown></div>;
});

type MarkdownProps = {
  text: string;
  streaming?: boolean;
  choicesDisabled?: boolean;
  postprocess?: PostprocessConfig;
  onChoice?: (text: string, description: string) => void;
};

export const Markdown = memo(function Markdown({ text, streaming = false, choicesDisabled = false, postprocess, onChoice }: MarkdownProps) {
  const effectiveText = postprocess ? applyPostprocessRules(text, postprocess, "display") : text;
  return <div className="message-content">{splitMessageContent(effectiveText, streaming).map((part) => {
    if (part.kind === "markdown") return <MarkdownBody key={part.start} text={part.text} streaming={streaming} />;
    if (part.kind === "thinking") return <ReasoningBlock key={part.start} text={part.text} streaming={streaming && !part.closed} defaultOpen={streaming && !part.closed} />;
    if (part.kind === "pose") return <details key={part.start} className="message-pose">
      <summary>姿态与状态 <span>点击展开 / 收起</span></summary>
      <div className="message-pose-content"><MarkdownBody text={part.text} streaming={streaming} /></div>
    </details>;
    const { leadingText, choices } = parseChoices(part.text);
    const disabled = choicesDisabled || streaming || !part.closed || !onChoice;
    return <section key={part.start} className="message-choices" aria-label="可选回复">
      <div className="message-choices-heading">可选回复{!disabled && <span>点击选择操作</span>}</div>
      {leadingText && <MarkdownBody text={leadingText} streaming={streaming} />}
      <div className="message-choice-list">{choices.map((choice, index) => <button key={index} type="button" className="message-choice"
        aria-haspopup="dialog" disabled={disabled} onClick={() => { if (!disabled) onChoice?.(choice.text, choice.description); }}>
        <span className="message-choice-number">{choice.number}.</span>
        <span className="message-choice-content"><strong>【{choice.label}】</strong>{choice.description && <span>{choice.description}</span>}</span>
      </button>)}</div>
    </section>;
  })}</div>;
});
