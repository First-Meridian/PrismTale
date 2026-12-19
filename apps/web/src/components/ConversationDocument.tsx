import { useQuery } from "@tanstack/react-query";
import { FileText, RefreshCw, X } from "lucide-react";
import { useMemo, useState } from "react";
import { api, type Message } from "../lib/api";
import { messageStats } from "../lib/messageStats";
import { CopyButton, Markdown } from "./Markdown";
import { MessageStats } from "./MessageStats";
import { ReplyNormalizationNote } from "./ReplyNormalizationNote";
import { DeferredMessageBody } from "./DeferredMessageBody";

export function ConversationDocument({ sessionId, busy, messages, onClose, onChoice, choicesDisabled }: {
  sessionId: string; busy: boolean; messages: Message[]; onClose: () => void;
  onChoice?: (text: string, description: string) => void; choicesDisabled?: boolean;
}) {
  const [view, setView] = useState<"conversation" | "raw">("conversation");
  const doc = useQuery({ queryKey: ["document", sessionId], queryFn: () => api.getSessionDocument(sessionId) });
  const totalTokens = useMemo(() => doc.data === undefined ? null : messageStats(doc.data).tokens, [doc.data]);
  const entries = useMemo(() => new Map(messages.map((message) => [message.id, message])), [messages]);
  const { records, error } = useMemo(() => {
    let records: { id: string; role: string; content: string; reply_to?: string }[] = [];
    try {
      const parsed = doc.data ? JSON.parse(doc.data) : { messages: [] };
      if (!Array.isArray(parsed.messages)) throw new Error("Invalid context");
      records = parsed.messages;
      return { records, error: "" };
    } catch { return { records, error: "上下文格式无法解析，请切换原文查看。" }; }
  }, [doc.data]);
  const visible = useMemo(() => {
    const order = new Map(records.map((record, index) => [record.id, index]));
    const selectedOnly = records.filter((record) => entries.get(record.id)?.selected !== false);
    const latestAssistantByTurn = new Map<string, string>();
    for (const record of selectedOnly) {
      if (record.role === "assistant" && record.reply_to) {
        latestAssistantByTurn.set(record.reply_to, record.id);
      }
    }
    return selectedOnly
      .filter((record) => record.role !== "assistant" || !record.reply_to || latestAssistantByTurn.get(record.reply_to) === record.id)
      .sort((a, b) => {
        const aSeq = order.get(a.reply_to ?? a.id) ?? 0;
        const bSeq = order.get(b.reply_to ?? b.id) ?? 0;
        return aSeq - bSeq || Number(a.role !== "user") - Number(b.role !== "user");
      });
  }, [records, entries]);
  return <aside className="conversation-document" aria-label="上下文消息">
    <header><FileText size={16} /><h2>上下文消息</h2><button className="icon-button ml-auto" aria-label="刷新上下文" onClick={() => void doc.refetch()}><RefreshCw size={14} className={doc.isFetching ? "animate-spin" : ""} /></button><button className="icon-button" aria-label="关闭上下文" onClick={onClose}><X size={17} /></button></header>
    <div className="document-tabs" role="tablist" aria-label="上下文视图">
      <button role="tab" aria-selected={view === "conversation"} onClick={() => setView("conversation")}>对话视图</button>
      <button role="tab" aria-selected={view === "raw"} onClick={() => setView("raw")}>JSON 数据</button>
    </div>
    <div className="document-info"><span>{records.length} 条记录 · {busy ? "自动更新中" : "已保存内容"}</span>
      <span aria-label="上下文总 token 估值" title="按当前有效消息、摘要及 JSON 结构估算，不含尚未发送的输入、预设和工具定义。">
        上下文总计 {totalTokens === null ? "—" : `≈ ${totalTokens.toLocaleString()} tokens`}
      </span>
      {doc.data && <CopyButton text={doc.data} label="复制原文" />}</div>
    <p className="document-hint">当前有效发送历史（助手回复中的 &lt;pose&gt; 与 &lt;choices&gt; 已自动剥离）；如需修改内容请直接在聊天窗口点击消息下方的「编辑」，每轮实际发送快照可在执行过程查看。</p>
    <div className="document-content" role="tabpanel">
      {doc.isLoading && <p role="status">正在加载上下文…</p>}
      {doc.error && <p className="error-banner">{doc.error.message}</p>}
      {error && <p className="error-banner">{error}</p>}
      {view === "raw" ? <pre className="document-raw">{doc.data || "尚无消息。"}</pre> : visible.map((record, index) => <article key={record.id} className="document-record">
        <div className="document-record-heading"><strong>{record.role === "user" ? "用户" : record.role === "assistant" ? "助手" : record.role}</strong>
          {Boolean(entries.get(record.id)?.context_revision) && <span className="badge">上下文已修改</span>}
        </div>
        <code>{record.id}</code>
        <DeferredMessageBody text={record.content} eager={index < 3}>
          {record.role === "assistant" ? <Markdown text={record.content || "（剥离标签后无正文）"} onChoice={onChoice} choicesDisabled={busy || choicesDisabled} /> : <p className="whitespace-pre-wrap break-words">{record.content}</p>}
        </DeferredMessageBody>
        <MessageStats text={record.content} />
        {record.role === "assistant" && <ReplyNormalizationNote meta={entries.get(record.id)?.meta} />}
      </article>)}
      {view === "conversation" && !doc.isLoading && !doc.error && !records.length && <p className="text-loom-dim">暂无有效上下文。</p>}
    </div>
  </aside>;
}
