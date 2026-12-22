import { ChevronLeft, ChevronRight, Eye, EyeOff, FastForward, GitBranch, MoreHorizontal, Pencil, RefreshCw, SlidersHorizontal, Trash2 } from "lucide-react";
import { memo, useState } from "react";
import type { GreetingOption, Message } from "../lib/api";
import { appendGuidanceSnippet, type GuidanceSnippetItem } from "../lib/guidanceSnippets";
import type { DisplayRegexRule, PostprocessConfig, RenderPreferences } from "../lib/messageContent";
import type { RegenerationView } from "../lib/regeneration";
import { GuidanceSnippetBar } from "./GuidanceSnippetBar";
import { CopyButton, Markdown, ReasoningBlock, type ChatMessageSummaryItem } from "./Markdown";
import { MessageStats } from "./MessageStats";
import { ReplyNormalizationNote } from "./ReplyNormalizationNote";
import { StreamingReply } from "./StreamingReply";
import { DeferredMessageBody } from "./DeferredMessageBody";

type GuidanceMeta = {
  kind?: string;
  text?: string;
  include_draft?: boolean;
  based_on_message_id?: string;
  based_on_version?: number;
};

function readGuidance(meta: Record<string, unknown> | undefined, variants: Message[]) {
  const raw = meta?.guidance;
  if (!raw || typeof raw !== "object") return null;
  const info = raw as GuidanceMeta;
  const text = typeof info.text === "string" ? info.text.trim() : "";
  if (!text) return null;
  if (info.kind === "user_direction") {
    return { badge: "按本轮指导生成", summary: "本轮回复指导", text };
  }
  if (info.kind === "revision") {
    const idx = info.based_on_message_id ? variants.findIndex((item) => item.id === info.based_on_message_id) : -1;
    const version = idx >= 0 ? idx + 1 : typeof info.based_on_version === "number" && info.based_on_version > 0 ? info.based_on_version : null;
    const badge = version ? `基于第 ${version} 版修改` : "基于原稿修改";
    return { badge, summary: `${badge}建议`, text };
  }
  if (info.kind === "rewrite") {
    return { badge: "按修改建议重写", summary: "修改重写要求（未参考原稿）", text };
  }
  if (info.kind === "continue") {
    return { badge: "续写版本", summary: "续写说明", text };
  }
  return null;
}

export type GuidanceSnippetOption = GuidanceSnippetItem;

export const MessageVersions = memo(function MessageVersions({ variants, busy, onSelect, onRegenerate, onContinue, onToggleExclude, onDelete, onEdit, onChoice, choicesDisabled, onBranch, regeneration, guidanceSnippets, onSaveSnippet, postprocess, displayRegexRules, renderPrefs, messageDepth = 0, userName, charName, eagerBody = true, isLatest = false, greetingOptions, canSwitchGreeting = false, onSwitchGreeting, sessionVariables, onUpdateVariables, chatMessagesSummary }: {
  variants: Message[]; busy: boolean;
  onSelect: (id: string) => void;
  onRegenerate: (id: string, options?: { instruction: string; includeDraft: boolean }) => void;
  onContinue?: (id: string) => void;
  onToggleExclude?: (message: Message) => void;
  onDelete: (message: Message) => void;
  onEdit?: (message: Message) => void;
  onChoice: (text: string, description: string) => void; choicesDisabled: boolean;
  onBranch: (id: string) => void;
  regeneration?: RegenerationView;
  guidanceSnippets?: GuidanceSnippetOption[];
  onSaveSnippet?: (content: string) => void;
  postprocess?: PostprocessConfig;
  displayRegexRules?: readonly DisplayRegexRule[];
  renderPrefs?: RenderPreferences;
  messageDepth?: number;
  userName?: string;
  charName?: string;
  eagerBody?: boolean;
  isLatest?: boolean;
  greetingOptions?: GreetingOption[];
  canSwitchGreeting?: boolean;
  onSwitchGreeting?: (cardId: string | null, index: number | null) => void;
  sessionVariables?: Record<string, unknown>;
  onUpdateVariables?: (variables: Record<string, unknown>, merge: boolean) => Promise<Record<string, unknown>> | void;
  chatMessagesSummary?: readonly ChatMessageSummaryItem[];
}) {
  const selected = variants.find((message) => message.selected) ?? variants[0];
  const saved = regeneration && variants.find((message) => message.id === regeneration.committedReplyId);
  const pendingId = regeneration && !saved ? `pending:${regeneration.key}` : undefined;
  const defaultId = saved?.id ?? pendingId ?? selected.id;
  const [view, setView] = useState({ defaultId, shownId: defaultId, revisingId: "", instruction: "", includeDraft: true });
  const shownId = view.defaultId === defaultId ? view.shownId : defaultId;
  const setShownId = (id: string) => setView({ ...view, defaultId, shownId: id, revisingId: "" });
  const index = pendingId === shownId ? variants.length : Math.max(0, variants.findIndex((message) => message.id === shownId));
  const total = variants.length + Number(Boolean(pendingId));
  const controls = total > 1 && <div className="version-controls"><button type="button" className="icon-button" aria-label="上一版回复" disabled={index === 0} onClick={() => { if (index > 0) setShownId(variants[index - 1].id); }}><ChevronLeft size={15} /></button>
    <span>{index + 1} / {total}</span><button type="button" className="icon-button" aria-label="下一版回复" disabled={index === total - 1} onClick={() => { if (index < total - 1) setShownId(variants[index + 1]?.id ?? pendingId!); }}><ChevronRight size={15} /></button></div>;
  if (pendingId && shownId === pendingId && regeneration) return <StreamingReply
    turn={{ ...regeneration.turn, committedReplyId: regeneration.committedReplyId }} run={regeneration.run} busy={regeneration.busy} userMessageId={regeneration.userMessageId} postprocess={postprocess} displayRegexRules={displayRegexRules} renderPrefs={renderPrefs} userName={userName} charName={charName}>
    <div className="message-actions flex-wrap">{controls}<span className="text-xs text-ui-dim">{regeneration.turn.kind === "continue" ? (regeneration.committedReplyId ? "续写版本 · 已保存" : "续写中 · 将生成新版本") : `新版本 · ${regeneration.committedReplyId ? "已保存" : "尚未保存"}`}</span></div>
  </StreamingReply>;
  const message = variants[index];
  const isGreeting = Boolean(message.meta.greeting) && !message.reply_to_id;
  const reasoning = typeof message.meta.reasoning === "string" ? message.meta.reasoning : "";
  const status = String(message.meta.status ?? (message.meta.cancelled ? "cancelled" : "done"));
  const guidance = readGuidance(message.meta, variants);
  const hasDraft = Boolean(message.content.trim());
  const revising = view.revisingId === message.id;
  const effectiveIncludeDraft = view.includeDraft && hasDraft;
  const greetingList = isGreeting ? (greetingOptions ?? []) : [];
  const currentGreetingIdx = isGreeting
    ? greetingList.findIndex(
        (opt) => opt.card_id === String(message.meta.card_id ?? "") && opt.index === Number(message.meta.greeting_index ?? -1),
      )
    : -1;
  const submitRevision = () => {
    const trimmed = view.instruction.trim();
    if (busy || !trimmed) return;
    setView({ ...view, defaultId: "", shownId: "", revisingId: "", instruction: "" });
    onRegenerate(message.id, { instruction: trimmed, includeDraft: effectiveIncludeDraft });
  };
  return <article data-user-turn-id={message.reply_to_id ?? undefined} className={`message message-assistant ${message.excluded ? "message-excluded" : ""} ${isLatest ? "message-latest" : ""}`}>
    <div className="message-label">
      {isGreeting ? (
        <>
          <span>{String(message.meta.card_name || "角色")}</span>
          <span className="badge">开场白</span>
        </>
      ) : (
        <>
          {String(message.meta.provider_name || "助手")}
          <span className="text-ui-dim font-normal">{String(message.meta.model || "历史模型")}</span>
        </>
      )}
      {status !== "done" && <span className="badge">{status === "cancelled" ? "已停止" : status === "interrupted" ? "已中断" : "失败"}</span>}
      {guidance && <span className="badge">{guidance.badge}</span>}
      {message.excluded && <span className="badge">已隐藏 · 未纳入上下文</span>}
      {Boolean(message.context_revision) && <span className="badge">已编辑</span>}
    </div>
    <div className="message-body">
      {reasoning.trim() && (
        <ReasoningBlock
          text={reasoning}
          displayRegexRules={displayRegexRules}
          messageDepth={messageDepth}
          userName={userName}
          charName={charName}
        />
      )}
      <DeferredMessageBody key={message.id} text={message.content} eager={eagerBody}>
        <Markdown
          text={message.content || "（未返回正文）"}
          postprocess={postprocess}
          displayRegexRules={displayRegexRules}
          renderPrefs={renderPrefs}
          messageDepth={messageDepth}
          messageId={message.id}
          userName={userName}
          charName={charName}
          onChoice={onChoice}
          choicesDisabled={busy || choicesDisabled}
          sessionVariables={sessionVariables}
          onUpdateVariables={onUpdateVariables}
          chatMessagesSummary={chatMessagesSummary}
        />
      </DeferredMessageBody>
    </div>
    <MessageStats
      text={message.content}
      latencyMs={typeof message.meta.latency_ms === "number" ? message.meta.latency_ms : null}
      createdAt={message.created_at}
    />
    <ReplyNormalizationNote meta={message.meta} />
    {guidance && <details className="message-guidance-note" aria-label="回复指导说明">
      <summary><span className="badge">{guidance.summary}</span><span className="message-guidance-preview">{guidance.text}</span></summary>
      <p>{guidance.text}</p>
    </details>}
    {Boolean(message.meta.error) && <p className="error-banner">{String(message.meta.error)}</p>}
    <div className="message-actions flex-wrap">
      {isGreeting && canSwitchGreeting && onSwitchGreeting && greetingList.length > 0 && (
        <div className="version-controls greeting-switcher" role="group" aria-label="切换开场白">
          <button
            type="button"
            className="icon-button"
            aria-label="上一条开场白"
            disabled={busy || greetingList.length <= 1}
            onClick={() => {
              const prev = greetingList[(currentGreetingIdx <= 0 ? greetingList.length - 1 : currentGreetingIdx - 1)];
              if (prev) onSwitchGreeting(prev.card_id, prev.index);
            }}
          >
            <ChevronLeft size={15} />
          </button>
          <span>
            {currentGreetingIdx >= 0 ? `${currentGreetingIdx + 1} / ${greetingList.length}` : `开场白`}
            {currentGreetingIdx >= 0 ? ` · ${greetingList[currentGreetingIdx].label}` : ""}
          </span>
          <button
            type="button"
            className="icon-button"
            aria-label="下一条开场白"
            disabled={busy || greetingList.length <= 1}
            onClick={() => {
              const next = greetingList[(currentGreetingIdx + 1) % greetingList.length];
              if (next) onSwitchGreeting(next.card_id, next.index);
            }}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      )}
      {!isGreeting && controls}
      {!isGreeting && (message.selected ? (total > 1 ? <span className="badge text-[10px]">当前版本</span> : null) : <button className="copy-button composer-direction-active" disabled={busy || !message.content || ["error", "blocked", "interrupted", "cancelled"].includes(status)} onClick={() => onSelect(message.id)}>设为后续上下文版本</button>)}
      <CopyButton text={message.content} />
      {onEdit && <button type="button" className="copy-button" disabled={busy || !message.content} onClick={() => {
        if (!busy && message.content) onEdit(message);
      }}><Pencil size={13} />编辑</button>}
      {onContinue && message.content.trim() && <button type="button" className="copy-button" disabled={busy} title="从此回复末尾无缝续写并生成新版本" onClick={() => {
        if (busy) return;
        setView({ ...view, defaultId: "", shownId: "", revisingId: "" });
        onContinue(message.id);
      }}><FastForward size={13} />续写</button>}
      {!isGreeting && <button className="copy-button" disabled={busy} onClick={() => {
        if (busy) return;
        setView({ ...view, defaultId: "", shownId: "", revisingId: "" });
        onRegenerate(message.id);
      }}><RefreshCw size={13} />重新生成</button>}
      <details className="dropdown message-more-menu">
        <summary className="copy-button" aria-label="更多回复操作" title="更多操作"><MoreHorizontal size={14} /></summary>
        <div className="dropdown-menu dropdown-menu-left">
          {!isGreeting && <button type="button" disabled={busy} aria-expanded={revising} onClick={(e) => {
            e?.currentTarget?.closest?.("details")?.removeAttribute("open");
            if (busy) return;
            setView(revising
              ? { ...view, defaultId, shownId, revisingId: "" }
              : { defaultId, shownId, revisingId: message.id, instruction: "", includeDraft: hasDraft });
          }}><SlidersHorizontal size={13} />修改重写</button>}
          {!isGreeting && onToggleExclude && <button type="button" disabled={busy} title={message.excluded ? "恢复该楼层参与后续上下文" : "隐藏该楼层，后续发送不纳入上下文（不删除记录）"} onClick={(e) => {
            e?.currentTarget?.closest?.("details")?.removeAttribute("open");
            if (!busy) onToggleExclude(message);
          }}>{message.excluded ? <Eye size={13} /> : <EyeOff size={13} />}{message.excluded ? "恢复上下文" : "隐藏上下文"}</button>}
          {!isGreeting && <button type="button" disabled={busy || status !== "done" || !message.content.trim() || !message.reply_to_id}
            title="复制此前对话，并从当前显示的回复版本继续" onClick={(e) => {
              e?.currentTarget?.closest?.("details")?.removeAttribute("open");
              if (!busy && status === "done" && message.content.trim() && message.reply_to_id) onBranch(message.id);
            }}><GitBranch size={13} />从此回复开启分支</button>}
          {isGreeting && canSwitchGreeting && onSwitchGreeting ? (
            <button type="button" className="text-red-400" disabled={busy} onClick={(e) => {
              e?.currentTarget?.closest?.("details")?.removeAttribute("open");
              onSwitchGreeting(null, null);
            }}>
              <Trash2 size={13} />移除开场白
            </button>
          ) : (
            <button type="button" className="text-red-400" disabled={busy} onClick={(e) => {
              e?.currentTarget?.closest?.("details")?.removeAttribute("open");
              if (!busy) onDelete(message);
            }}><Trash2 size={13} />删除回复</button>
          )}
        </div>
      </details>
    </div>
    {revising && <div className="message-revise-panel">
      <div className="message-revise-heading">
        <span>{effectiveIncludeDraft ? `基于第 ${index + 1} 版回复修改重写` : "不参考当前回复，按新要求重写"}</span>
        <div className="flex flex-wrap items-center gap-2">
          <small>Ctrl + Enter 提交 · 仅本次生成生效</small>
          {onSaveSnippet && Boolean(view.instruction.trim()) && <button type="button" className="text-button text-xs" onClick={() => onSaveSnippet(view.instruction)}>存为常用</button>}
          {Boolean(view.instruction) && <button type="button" className="text-button text-xs" onClick={() => setView({ ...view, defaultId, shownId, instruction: "" })}>清空</button>}
        </div>
      </div>
      {guidanceSnippets && guidanceSnippets.length > 0 && <GuidanceSnippetBar
        snippets={guidanceSnippets}
        disabled={busy}
        prefixLabel="常用词："
        ariaLabel="常用指导词快捷选择"
        onSelect={(content) => setView({ ...view, defaultId, shownId, instruction: appendGuidanceSnippet(view.instruction, content) })}
      />}
      <textarea
        rows={3}
        aria-label="修改建议"
        placeholder="输入修改建议，例如：保留首段心理描写，把结尾节奏放慢…"
        value={view.instruction}
        disabled={busy}
        onChange={(event) => setView({ ...view, defaultId, shownId, instruction: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submitRevision();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setView({ ...view, defaultId, shownId, revisingId: "" });
          }
        }}
      />
      <div className="message-revise-footer">
        <label className="flex items-center gap-2 text-xs text-ui-dim">
          <input
            type="checkbox"
            checked={effectiveIncludeDraft}
            disabled={!hasDraft || busy}
            onChange={(event) => setView({ ...view, defaultId, shownId, includeDraft: event.target.checked })}
          />
          <span>参考当前回复内容修改{!hasDraft ? "（当前回复无正文可参考）" : ""}</span>
        </label>
        <div className="flex items-center gap-2">
          <button type="button" className="btn subtle" onClick={() => setView({ ...view, defaultId, shownId, revisingId: "" })}>取消</button>
          <button type="button" className="btn primary" disabled={busy || !view.instruction.trim()} onClick={submitRevision}>按建议重新生成</button>
        </div>
      </div>
    </div>}
  </article>;
});
