import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, type DocumentMessagePatch, type Message } from "../lib/api";
import { clearDraft, readDraft, writeDraft } from "../lib/drafts";
import { detectUnclosedTags, repairUnclosedTags, stripAssistantUiTags, type PostprocessConfig } from "../lib/messageContent";
import { MessageStats } from "./MessageStats";

export function DocumentMessageEditor({ sessionId, messageId, content, disabled, postprocess, onClose }: {
  sessionId: string; messageId: string; content: string; disabled: boolean; postprocess?: PostprocessConfig; onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const draftKey = `app-document-edit-${sessionId}-${messageId}`;
  const [draft, setDraft] = useState<DocumentMessagePatch>(() => {
    const saved = readDraft<DocumentMessagePatch>(draftKey);
    return saved && typeof saved.content === "string" && typeof saved.expected_content === "string"
      ? saved : { content, expected_content: content };
  });
  const [draftError, setDraftError] = useState<string | null>(null);
  useEffect(() => {
    if (draft.content !== draft.expected_content) setDraftError(writeDraft(draftKey, draft));
    else { clearDraft(draftKey); setDraftError(null); }
  }, [draftKey, draft]);
  const save = useMutation({
    mutationKey: ["document-edit", sessionId],
    mutationFn: () => api.editDocumentMessage(sessionId, messageId, draft),
    onMutate: async () => {
      await Promise.all([queryClient.cancelQueries({ queryKey: ["document", sessionId] }),
        queryClient.cancelQueries({ queryKey: ["messages", sessionId] })]);
    },
    onSuccess: async (saved) => {
      // A refetch may have started while saving; cancel it before publishing the revision.
      await Promise.all([queryClient.cancelQueries({ queryKey: ["document", sessionId] }),
        queryClient.cancelQueries({ queryKey: ["messages", sessionId] })]);
      clearDraft(draftKey);
      queryClient.setQueryData<string>(["document", sessionId], (current) => {
        if (!current) return current;
        const context = JSON.parse(current);
        context.messages = context.messages.map((record: { id: string; role?: string; content: string }) => {
          if (record.id !== saved.id) return record;
          const nextRole = saved.role ?? record.role;
          return { ...record, content: nextRole === "assistant" ? stripAssistantUiTags(saved.content, postprocess) : saved.content };
        });
        return JSON.stringify(context);
      });
      queryClient.setQueryData<{ items: Message[] }>(["messages", sessionId], (current) => current && ({ ...current,
        items: current.items.map((message) => message.id === saved.id
          ? { ...message, content: saved.content, context_revision: saved.revision } : message),
      }));
      void queryClient.invalidateQueries({ queryKey: ["messages", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["document", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["context", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["session", sessionId] });
      onClose();
    },
  });
  const stale = content !== draft.expected_content;
  const unclosedTags = detectUnclosedTags(draft.content);
  const canSubmit = !disabled && !save.isPending && !stale && Boolean(draft.content.trim()) && draft.content !== draft.expected_content;
  const discard = () => { clearDraft(draftKey); onClose(); };
  return <form className="document-editor" onSubmit={(event) => {
    event.preventDefault();
    if (canSubmit) save.mutate();
  }}>
    <label className="field">消息正文<textarea autoFocus rows={18} value={draft.content} disabled={disabled || save.isPending}
      onChange={(event) => { setDraft({ ...draft, content: event.target.value }); save.reset(); }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
          event.preventDefault();
          if (canSubmit) save.mutate();
        } else if (event.key === "Escape" && !save.isPending) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }} /></label>
    <MessageStats text={draft.content} />
    {unclosedTags.length > 0 && (
      <div className="warning-banner flex flex-wrap items-center justify-between gap-2">
        <span>检测到未闭合标签：{unclosedTags.map((tag) => `<${tag}>`).join("、")}</span>
        <button
          type="button"
          className="btn subtle text-xs"
          disabled={disabled || save.isPending}
          onClick={() => {
            setDraft({ ...draft, content: repairUnclosedTags(draft.content) });
            save.reset();
          }}
        >
          一键补全闭合标签
        </button>
      </div>
    )}
    <p className="text-xs text-ui-dim">保存后同步更新聊天窗口与后续发送上下文；助手消息中的 &lt;pose&gt; 与 &lt;choices&gt; 会保留在界面，但发送给模型时自动剥离。</p>
    <p className="text-xs text-ui-dim">草稿自动保存在当前浏览器，暂存关闭后可再次打开继续编辑（Ctrl + Enter 保存）。</p>
    {disabled && <p className="text-xs text-ui-dim">本轮执行结束后可以保存修改。</p>}
    {stale && <p className="error-banner">上下文已有更新。草稿已保留，请复制需要的内容后放弃此草稿，再重新编辑。</p>}
    {save.error && <p className="error-banner" role="alert">{save.error.message}</p>}
    {draftError && <p className="error-banner">{draftError}</p>}
    <div className="dialog-actions flex-wrap">
      <button type="button" className="text-button mr-auto" disabled={save.isPending} onClick={discard}>放弃草稿</button>
      <button type="button" className="btn" disabled={save.isPending} onClick={onClose}>暂存并关闭</button>
      <button type="submit" className="btn primary" disabled={!canSubmit}>{save.isPending ? "保存中…" : "保存修改"}</button>
    </div>
  </form>;
}
