import type { Message } from "../lib/api";
import { Dialog } from "./Dialog";

export function DeleteMessageDialog({ message, replyCount, pending, disabled, error, onConfirm, onClose }: {
  message: Message; replyCount: number; pending: boolean; disabled: boolean; error?: string;
  onConfirm: () => void; onClose: () => void;
}) {
  const user = message.role === "user";
  return <Dialog title={user ? "删除这轮对话" : "删除这条回复"} onClose={() => { if (!pending) onClose(); }}>
    <p className="text-sm leading-7">{user
      ? `删除这条用户消息${replyCount ? `及其 ${replyCount} 条回复（包含所有版本）` : ""}？后面的对话会保留。`
      : `删除当前显示的回复版本？${replyCount > 1 ? "其他回复版本会保留，必要时自动切换到最近一条可用版本。" : "对应的用户消息会保留。"}`}</p>
    <p className="text-sm text-ui-dim mt-3">删除后不再进入上下文，相关执行记录一并删除；若该轮次位于历史摘要覆盖范围内，旧摘要将自动失效并备份到历史版本。此操作无法撤销。</p>
    <blockquote className="message-delete-preview">{message.content.slice(0, 240) || "（空消息）"}{message.content.length > 240 ? "…" : ""}</blockquote>
    {error && <p className="error-banner" role="alert">{error}</p>}
    <div className="dialog-actions"><button type="button" className="btn" disabled={pending} onClick={onClose}>取消</button>
      <button type="button" className="btn danger" disabled={disabled || pending} onClick={onConfirm}>{pending ? "删除中…" : user ? "删除这轮对话" : "删除当前回复"}</button></div>
  </Dialog>;
}
