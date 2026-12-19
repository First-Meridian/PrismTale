import { Check, FileText, LoaderCircle } from "lucide-react";
import type { Run } from "../lib/api";
import type { TurnState } from "../stores/stream";

export function DocumentProgress({ turn, run, busy }: { turn: TurnState; run?: Run; busy: boolean }) {
  const matchesRun = Boolean(run && turn.requestId === run.id);
  const local = turn.running || matchesRun || Boolean(turn.requestId && !run) || Boolean(turn.error && !busy);
  const written = Boolean((local && turn.inputSaved) || ((!local || matchesRun) && run?.user_message_id));
  const reused = local && turn.inputSaved?.reused;
  const regenerating = (local && (turn.kind === "regenerate" || turn.regenerating)) || run?.kind === "regenerate";
  const phase = local ? turn.phase : run?.status;
  const error = (local && turn.error) || ((!local || matchesRun) && run?.error);
  const status = error ? (written ? "消息已保留，本轮未完成" : "尚未收到保存成功确认")
    : phase === "cancelled" ? "本轮已停止"
    : phase === "stopping" ? "正在停止"
    : phase === "done" ? ((local ? turn.committedReplyId : run?.message_id) ? "回复已保存，本轮完成" : "本轮已完成")
    : phase === "context_preparing" ? "正在组装上下文工具消息"
    : phase === "streaming_reply" ? "正在生成回复，预览尚未提交"
    : phase === "writing_reply" ? "正在保存提交的回复"
    : written ? "正在请求模型生成回复" : regenerating ? "正在准备重新生成" : "正在保存用户消息";

  return <div className="tool-card space-y-2 text-xs" role="status" aria-live="polite" aria-label="对话执行进度">
    <div className="flex items-center gap-2"><FileText size={15} /><span>执行进度</span></div>
    <div className="flex items-center gap-2 text-loom-dim">
      {written ? <Check size={14} className="text-loom-accent" /> : busy ? <LoaderCircle size={14} className="animate-spin" /> : null}
      <span>{written ? reused ? "已使用原有的用户消息" : "用户消息已保存" : regenerating ? "使用本轮已有的用户消息" : busy ? "等待后端确认保存" : "用户消息尚未确认保存"}</span>
    </div>
    <p className={error ? "text-red-400" : "text-loom-dim"}>{status}</p>
  </div>;
}
