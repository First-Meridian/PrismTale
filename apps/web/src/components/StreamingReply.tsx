import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import type { Run } from "../lib/api";
import type { TurnState } from "../stores/stream";
import type { DisplayRegexRule, PostprocessConfig, RenderPreferences } from "../lib/messageContent";
import { CopyButton, Markdown, ReasoningBlock } from "./Markdown";
import { MessageStats } from "./MessageStats";

export function StreamingReply({ turn, run, busy, userMessageId, postprocess, displayRegexRules, renderPrefs, userName, charName, children }: {
  turn: TurnState; run?: Run; busy: boolean; userMessageId?: string; postprocess?: PostprocessConfig; displayRegexRules?: readonly DisplayRegexRule[]; renderPrefs?: RenderPreferences; userName?: string; charName?: string; children?: ReactNode;
}) {
  const preview = Boolean(turn.previewText && !turn.committedReplyId);
  const text = preview ? turn.previewText : turn.text;
  const reasoning = !turn.committedReplyId ? turn.reasoningText : "";
  const stopped = !busy && !turn.committedReplyId;
  const status = stopped && (turn.error || run?.error) ? "生成失败 · 未提交"
    : stopped && (turn.phase === "cancelled" || run?.status === "cancelled") ? "已停止 · 未提交"
    : stopped && preview ? "生成预览 · 未提交"
    : run?.status === "stopping" || turn.phase === "stopping" ? "正在停止"
    : turn.committedReplyId ? "回复已保存"
    : run?.status === "preparing" || turn.phase === "preparing" ? "准备请求"
    : turn.phase === "thinking" && !text ? "正在思考"
    : turn.phase === "requesting_model" ? "等待模型回复"
    : turn.phase === "writing_reply" ? "正在保存回复"
    : preview ? "正在生成 · 尚未提交" : "正在回复";
  return <article data-user-turn-id={userMessageId ?? run?.user_message_id ?? undefined} className="message message-assistant" aria-label={children ? "新回复版本" : preview ? "回复预览" : "正在回复"}>
    <div className="message-label">{busy && <LoaderCircle size={14} className="animate-spin" />}{run?.kind === "summary" ? "生成摘要" : "PrismTale"}
      <span className="text-ui-dim font-normal" role="status">{status}</span>
    </div>
    <div className={`message-body ${children && !text && !reasoning ? "message-version-pending" : ""}`}>
      {reasoning && <ReasoningBlock text={reasoning} streaming={busy && !text} defaultOpen={!text} />}
      {text ? <Markdown text={text} streaming postprocess={postprocess} displayRegexRules={displayRegexRules} renderPrefs={renderPrefs} messageDepth={0} userName={userName} charName={charName} />
        : reasoning ? (busy ? <div className="thinking-dots" role="status" aria-label="思考中"><i /><i /><i /></div> : null)
        : children ? <p role="status">{stopped ? "本次未生成正式回复，可切换查看旧版本。" : turn.committedReplyId ? "正在加载已保存的新版本…" : "等待模型生成新版本…"}</p>
        : <div className="thinking-dots" role="status" aria-label="正在等待模型回复"><i /><i /><i /></div>}
    </div>
    {text && <MessageStats text={text} />}
    {!busy && preview && <div className="message-actions"><span className="text-xs text-ui-dim">这部分内容未保存为正式回复。</span><CopyButton text={text} /></div>}
    {children}
  </article>;
}
