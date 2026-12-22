import { useMutation } from "@tanstack/react-query";
import { BookOpen, LoaderCircle, Plus, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { api, type ChunkArchiveCommitOut, type LoreMemoryDraftEntry, type SummaryChunk } from "../lib/api";
import { Dialog } from "./Dialog";

type EditableDraft = LoreMemoryDraftEntry & {
  included: boolean;
  keysText: string;
  secondaryKeysText: string;
};

function toDraft(entry: LoreMemoryDraftEntry): EditableDraft {
  return {
    ...entry,
    included: true,
    keysText: (entry.keys ?? []).join(", "),
    secondaryKeysText: (entry.secondary_keys ?? []).join(", "),
  };
}

function splitKeys(text: string): string[] {
  return text
    .split(/[,，、\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function ChunkArchiveDialog({
  sessionId,
  chunk,
  onCommitted,
  onClose,
}: {
  sessionId: string;
  chunk: SummaryChunk;
  onCommitted: (result: ChunkArchiveCommitOut) => void;
  onClose: () => void;
}) {
  const idPrefix = useId();
  const [drafts, setDrafts] = useState<EditableDraft[]>([]);
  const [splitTopics, setSplitTopics] = useState(false);
  const [updateOutline, setUpdateOutline] = useState(true);
  const [markArchived, setMarkArchived] = useState(true);

  const preview = useMutation({
    mutationFn: (split: boolean) => api.previewChunkArchive(sessionId, chunk.id, split),
    onSuccess: (data) => {
      setSplitTopics(Boolean(data.split_topics));
      setDrafts((data.entries ?? []).map(toDraft));
    },
  });

  const commit = useMutation({
    mutationFn: () => {
      const selectedEntries: LoreMemoryDraftEntry[] = drafts
        .filter((item) => item.included && item.content.trim())
        .map((item) => ({
          comment: item.comment.trim() || chunk.title || "阶段记忆",
          keys: splitKeys(item.keysText),
          secondary_keys: splitKeys(item.secondaryKeysText),
          content: item.content.trim(),
          constant: Boolean(item.constant),
          position: item.position ?? 1,
          order: item.order ?? 100,
        }));
      return api.commitChunkArchive(sessionId, chunk.id, {
        entries: selectedEntries,
        update_outline: updateOutline,
        mark_archived: markArchived,
      });
    },
    onSuccess: (result) => {
      onCommitted(result);
      onClose();
    },
  });

  useEffect(() => {
    preview.mutate(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, chunk.id]);

  const includedCount = drafts.filter((item) => item.included && item.content.trim()).length;
  const busy = preview.isPending || commit.isPending;

  return (
    <Dialog title={`沉淀到记忆世界书 · ${chunk.title || "阶段小总结"}`} wide onClose={() => { if (!commit.isPending) onClose(); }}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && (includedCount > 0 || updateOutline || markArchived)) {
            commit.mutate();
          }
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ui-dim">
          <span>
            默认按<strong>一章一条（1:1）</strong>提取，可自由修改触发词与正文；也可让 AI 按主题拆成多条后逐条勾选入库。
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className={`btn btn-sm ${!splitTopics ? "primary" : "subtle"}`}
              disabled={busy}
              onClick={() => preview.mutate(false)}
            >
              <BookOpen size={12} aria-hidden="true" />
              <span>一章一条（1:1）</span>
            </button>
            <button
              type="button"
              className={`btn btn-sm ${splitTopics ? "primary" : "subtle"}`}
              disabled={busy}
              onClick={() => preview.mutate(true)}
            >
              <Sparkles size={12} aria-hidden="true" />
              <span>AI 按主题拆分为多条</span>
            </button>
          </div>
        </div>

        {preview.isPending && (
          <div className="rounded-lg border border-ui-line bg-ui-bg px-3 py-6 flex items-center justify-center gap-2 text-xs text-ui-dim" role="status">
            <LoaderCircle size={15} className="animate-spin text-ui-accent" aria-hidden="true" />
            <span>正在提取记忆世界书条目与触发词…</span>
          </div>
        )}

        {preview.error && <p className="error-banner" role="alert">{preview.error.message}</p>}

        {!preview.isPending && drafts.length > 0 && (
          <ul className="space-y-3 max-h-[50vh] overflow-y-auto pr-1">
            {drafts.map((entry, idx) => (
              <li
                key={idx}
                className={`rounded-lg border border-ui-line bg-ui-bg p-3 space-y-2.5 text-xs ${!entry.included ? "opacity-55" : ""}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium text-ui-ink">
                    <input
                      type="checkbox"
                      checked={entry.included}
                      disabled={busy}
                      onChange={(event) =>
                        setDrafts((cur) =>
                          cur.map((d, pos) => (pos === idx ? { ...d, included: event.target.checked } : d)),
                        )
                      }
                    />
                    <span>条目 #{idx + 1}</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 ml-auto cursor-pointer text-ui-dim">
                    <input
                      type="checkbox"
                      checked={Boolean(entry.constant)}
                      disabled={busy}
                      onChange={(event) =>
                        setDrafts((cur) =>
                          cur.map((d, pos) => (pos === idx ? { ...d, constant: event.target.checked } : d)),
                        )
                      }
                    />
                    <span>{entry.constant ? "蓝灯（常驻）" : "绿灯（关键词触发）"}</span>
                  </label>
                  {drafts.length > 1 && (
                    <button
                      type="button"
                      className="icon-button !w-6 !h-6 text-ui-dim hover:text-red-400"
                      disabled={busy}
                      aria-label={`移除草稿条目 ${idx + 1}`}
                      onClick={() => setDrafts((cur) => cur.filter((_, pos) => pos !== idx))}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2">
                  <div className="field">
                    <label htmlFor={`${idPrefix}-title-${idx}`}>条目标题</label>
                    <input
                      id={`${idPrefix}-title-${idx}`}
                      type="text"
                      value={entry.comment}
                      disabled={busy}
                      onChange={(event) =>
                        setDrafts((cur) =>
                          cur.map((d, pos) => (pos === idx ? { ...d, comment: event.target.value } : d)),
                        )
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-keys-${idx}`}>主触发词（逗号分隔，建议专有名词/地点/事件）</label>
                    <input
                      id={`${idPrefix}-keys-${idx}`}
                      type="text"
                      placeholder="例如：古塔, 翡翠钥匙, 灰衣使者"
                      value={entry.keysText}
                      disabled={busy || Boolean(entry.constant)}
                      onChange={(event) =>
                        setDrafts((cur) =>
                          cur.map((d, pos) => (pos === idx ? { ...d, keysText: event.target.value } : d)),
                        )
                      }
                    />
                  </div>
                </div>

                <div className="field">
                  <label htmlFor={`${idPrefix}-body-${idx}`}>条目正文</label>
                  <textarea
                    id={`${idPrefix}-body-${idx}`}
                    rows={3}
                    value={entry.content}
                    disabled={busy}
                    onChange={(event) =>
                      setDrafts((cur) =>
                        cur.map((d, pos) => (pos === idx ? { ...d, content: event.target.value } : d)),
                      )
                    }
                  />
                </div>
              </li>
            ))}
          </ul>
        )}

        {!preview.isPending && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              className="btn subtle btn-sm"
              disabled={busy}
              onClick={() =>
                setDrafts((cur) => [
                  ...cur,
                  toDraft({
                    comment: `${chunk.title || "记忆"} #${cur.length + 1}`,
                    keys: [],
                    secondary_keys: [],
                    content: "",
                    constant: false,
                    position: 1,
                    order: 100,
                  }),
                ])
              }
            >
              <Plus size={12} aria-hidden="true" />
              <span>手动加一条</span>
            </button>
          </div>
        )}

        <div className="border-t border-ui-line pt-3 space-y-2 text-xs">
          <label className="flex items-center gap-2 cursor-pointer text-ui-ink">
            <input
              type="checkbox"
              checked={updateOutline}
              disabled={busy}
              onChange={(event) => setUpdateOutline(event.target.checked)}
            />
            <span>同时凝练合并进 L2 主线大纲（常驻保大局）</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-ui-ink">
            <input
              type="checkbox"
              checked={markArchived}
              disabled={busy}
              onChange={(event) => setMarkArchived(event.target.checked)}
            />
            <span>归档后将本卡片标为「已归档」（退出常驻窗口，由记忆世界书按关键词按需召回）</span>
          </label>
        </div>

        {commit.error && <p className="error-banner" role="alert">{commit.error.message}</p>}

        <div className="dialog-actions">
          <button type="button" className="btn" disabled={commit.isPending} onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={busy || (includedCount === 0 && !updateOutline && !markArchived)}
          >
            {commit.isPending
              ? "正在写入记忆世界书…"
              : includedCount > 0
                ? `确认入库（${includedCount} 条）`
                : "仅更新大纲 / 归档状态"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
