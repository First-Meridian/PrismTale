import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { Dialog } from "./Dialog";

export function SessionReplaceDialog({
  sessionId,
  hasFrozenPreset,
  busy,
  onClose,
}: {
  sessionId: string;
  hasFrozenPreset: boolean;
  busy: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [findText, setFindText] = useState("");
  const [debouncedFind, setDebouncedFind] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(true);
  const [includePreset, setIncludePreset] = useState(false);
  const [includeSummary, setIncludeSummary] = useState(true);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set());
  const [successNote, setSuccessNote] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedFind(findText);
    }, 250);
    return () => clearTimeout(timer);
  }, [findText]);

  useEffect(() => {
    setExcludedIds(new Set());
  }, [debouncedFind, caseSensitive, includePreset]);

  const preview = useQuery({
    queryKey: ["session-replace-preview", sessionId, debouncedFind, caseSensitive, includePreset],
    queryFn: () =>
      api.previewSessionReplace(sessionId, {
        find_text: debouncedFind,
        case_sensitive: caseSensitive,
        include_preset: includePreset && hasFrozenPreset,
      }),
    enabled: debouncedFind.length > 0,
  });

  const messageMatches = preview.data?.message_matches ?? [];
  const presetMatches = preview.data?.preset_matches ?? [];
  const summaryOccurrences = preview.data?.summary_occurrences ?? 0;
  const summaryExcerpts = preview.data?.summary_excerpts ?? [];

  const selectedMessageMatches = messageMatches.filter((item) => !excludedIds.has(item.message_id));
  const selectedMessageOccurrences = selectedMessageMatches.reduce((sum, item) => sum + item.occurrences, 0);
  const effectiveSummaryOccurrences = includeSummary ? summaryOccurrences : 0;
  const effectivePresetOccurrences = includePreset && hasFrozenPreset
    ? presetMatches.reduce((sum, item) => sum + item.occurrences, 0)
    : 0;
  const totalSelectedOccurrences =
    selectedMessageOccurrences + effectiveSummaryOccurrences + effectivePresetOccurrences;

  const isSameLiteral = caseSensitive && findText === replaceText;
  const isSyncedWithInput = findText === debouncedFind && !preview.isFetching;

  const apply = useMutation({
    mutationFn: () =>
      api.applySessionReplace(sessionId, {
        find_text: findText,
        replace_text: replaceText,
        case_sensitive: caseSensitive,
        message_ids: selectedMessageMatches.map((item) => item.message_id),
        include_summary: includeSummary,
        include_preset: includePreset && hasFrozenPreset,
      }),
    onSuccess: (result) => {
      const details = [
        result.message_occurrences > 0
          ? `消息 ${result.replaced_messages} 条（${result.message_occurrences} 处）`
          : null,
        result.summary_occurrences > 0 ? `历史摘要 ${result.summary_occurrences} 处` : null,
        result.preset_occurrences > 0 ? `冻结预设 ${result.preset_occurrences} 处` : null,
      ].filter(Boolean);
      setSuccessNote(
        result.total_occurrences > 0
          ? `已完成替换：共替换 ${result.total_occurrences} 处${details.length ? `（${details.join("，")}）` : ""}。`
          : "未发生任何替换。",
      );
      setExcludedIds(new Set());
      void queryClient.invalidateQueries({ queryKey: ["messages", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["document", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["context", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["session", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["session-preset", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["preset-sync", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["session-replace-preview", sessionId] });
    },
  });

  const canApply =
    !busy &&
    !apply.isPending &&
    Boolean(findText) &&
    isSyncedWithInput &&
    totalSelectedOccurrences > 0 &&
    !isSameLiteral;

  const toggleMessage = (messageId: string) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
  };

  return (
    <Dialog
      title="批量查找与替换"
      wide
      onClose={() => {
        if (!apply.isPending) onClose();
      }}
    >
      <div className="space-y-4 text-sm">
        <p className="text-xs text-loom-dim leading-6">
          对当前对话做字面量原地静默替换（不给消息打“已编辑”标签），默认覆盖所有消息版本与历史压缩摘要，可在下方预览并单独取消不想修改的条目。
        </p>

        <div className="replace-grid">
          <label className="field">
            查找内容
            <textarea
              autoFocus
              rows={2}
              aria-label="查找内容"
              placeholder="输入要查找的词句，例如：塞西莉亚"
              value={findText}
              disabled={apply.isPending}
              onChange={(event) => {
                setFindText(event.target.value);
                setSuccessNote(null);
                apply.reset();
              }}
            />
          </label>
          <label className="field">
            替换为
            <textarea
              rows={2}
              aria-label="替换为"
              placeholder="输入替换后的词句（留空则删除匹配内容）"
              value={replaceText}
              disabled={apply.isPending}
              onChange={(event) => {
                setReplaceText(event.target.value);
                setSuccessNote(null);
                apply.reset();
              }}
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-loom-dim">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={caseSensitive}
              disabled={apply.isPending}
              onChange={(event) => {
                setCaseSensitive(event.target.checked);
                setSuccessNote(null);
              }}
            />
            <span>区分大小写</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={includeSummary}
              disabled={apply.isPending}
              onChange={(event) => setIncludeSummary(event.target.checked)}
            />
            <span>包含历史压缩摘要</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={includePreset && hasFrozenPreset}
              disabled={apply.isPending || !hasFrozenPreset}
              onChange={(event) => {
                setIncludePreset(event.target.checked);
                setSuccessNote(null);
              }}
            />
            <span>同时替换本对话冻结预设中的匹配词{!hasFrozenPreset ? "（当前对话无冻结预设）" : ""}</span>
          </label>
          {debouncedFind && (
            <button
              type="button"
              className="copy-button ml-auto"
              disabled={preview.isFetching || apply.isPending}
              onClick={() => {
                setDebouncedFind(findText);
                void preview.refetch();
              }}
            >
              <RefreshCw size={12} className={preview.isFetching ? "animate-spin" : ""} />
              刷新预览
            </button>
          )}
        </div>

        {successNote && <p className="replace-success-banner" role="status">{successNote}</p>}
        {isSameLiteral && Boolean(findText) && (
          <p className="warning-banner">查找内容与替换内容完全一致，无需替换。</p>
        )}
        {preview.error && <p className="error-banner">{preview.error.message}</p>}
        {apply.error && <p className="error-banner" role="alert">{apply.error.message}</p>}

        {Boolean(findText) && (
          <div className="replace-preview-box">
            {!isSyncedWithInput || preview.isLoading ? (
              <p className="flex items-center gap-2 text-xs text-loom-dim py-3">
                <LoaderCircle size={14} className="animate-spin" />
                正在统计匹配项…
              </p>
            ) : (preview.data?.total_occurrences ?? 0) === 0 ? (
              <p className="text-xs text-loom-dim py-3">当前范围内未找到「{debouncedFind}」。</p>
            ) : (
              <>
                <div className="replace-preview-toolbar">
                  <span>
                    已勾选 <strong>{totalSelectedOccurrences}</strong> 处替换（消息 {selectedMessageMatches.length} / {messageMatches.length} 条
                    {summaryOccurrences > 0 ? ` · 摘要 ${effectiveSummaryOccurrences} 处` : ""}
                    {presetMatches.length > 0 ? ` · 冻结预设 ${effectivePresetOccurrences} 处` : ""}）
                  </span>
                  {messageMatches.length > 1 && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className="text-button text-xs"
                        disabled={excludedIds.size === 0 || apply.isPending}
                        onClick={() => setExcludedIds(new Set())}
                      >
                        全选消息
                      </button>
                      <button
                        type="button"
                        className="text-button text-xs"
                        disabled={excludedIds.size === messageMatches.length || apply.isPending}
                        onClick={() => setExcludedIds(new Set(messageMatches.map((item) => item.message_id)))}
                      >
                        取消全选
                      </button>
                    </div>
                  )}
                </div>

                <div className="replace-match-list">
                  {summaryOccurrences > 0 && (
                    <div className={`replace-match-row ${!includeSummary ? "opacity-55" : ""}`}>
                      <label className="replace-match-header">
                        <input
                          type="checkbox"
                          checked={includeSummary}
                          disabled={apply.isPending}
                          onChange={(event) => setIncludeSummary(event.target.checked)}
                        />
                        <span className="badge">历史压缩摘要</span>
                        <span className="text-xs text-loom-dim ml-auto">{summaryOccurrences} 处</span>
                      </label>
                      <ul className="replace-excerpts">
                        {summaryExcerpts.map((ex, idx) => (
                          <li key={idx}>
                            <span>{ex.before}</span>
                            <mark className="replace-hit">{ex.match}</mark>
                            <span className="replace-arrow">→</span>
                            {replaceText ? (
                              <ins className="replace-next">{replaceText}</ins>
                            ) : (
                              <span className="replace-del">删除</span>
                            )}
                            <span>{ex.after}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {includePreset && hasFrozenPreset && presetMatches.map((item) => (
                    <div key={item.target_id} className="replace-match-row">
                      <div className="replace-match-header">
                        <span className="badge">{item.label}</span>
                        <span className="text-xs text-loom-dim ml-auto">{item.occurrences} 处</span>
                      </div>
                      <ul className="replace-excerpts">
                        {(item.excerpts ?? []).map((ex, idx) => (
                          <li key={idx}>
                            <span>{ex.before}</span>
                            <mark className="replace-hit">{ex.match}</mark>
                            <span className="replace-arrow">→</span>
                            {replaceText ? (
                              <ins className="replace-next">{replaceText}</ins>
                            ) : (
                              <span className="replace-del">删除</span>
                            )}
                            <span>{ex.after}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}

                  {messageMatches.map((item) => {
                    const checked = !excludedIds.has(item.message_id);
                    return (
                      <div key={item.message_id} className={`replace-match-row ${!checked ? "opacity-55" : ""}`}>
                        <label className="replace-match-header">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={apply.isPending}
                            onChange={() => toggleMessage(item.message_id)}
                          />
                          <strong>{item.role === "user" ? "用户" : item.role === "assistant" ? "助手" : item.role}</strong>
                          <small className="text-loom-dim">#{item.seq}</small>
                          {!item.selected && <span className="badge">未选中历史版本</span>}
                          <span className="text-xs text-loom-dim ml-auto">{item.occurrences} 处</span>
                        </label>
                        <ul className="replace-excerpts">
                          {(item.excerpts ?? []).map((ex, idx) => (
                            <li key={idx}>
                              <span>{ex.before}</span>
                              <mark className="replace-hit">{ex.match}</mark>
                              <span className="replace-arrow">→</span>
                              {replaceText ? (
                                <ins className="replace-next">{replaceText}</ins>
                              ) : (
                                <span className="replace-del">删除</span>
                              )}
                              <span>{ex.after}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <div className="dialog-actions flex-wrap">
        <button type="button" className="btn" disabled={apply.isPending} onClick={onClose}>
          关闭
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!canApply}
          onClick={() => apply.mutate()}
        >
          {apply.isPending
            ? "正在替换…"
            : totalSelectedOccurrences > 0 && !isSameLiteral
              ? `确认替换（${totalSelectedOccurrences} 处）`
              : "执行替换"}
        </button>
      </div>
    </Dialog>
  );
}
