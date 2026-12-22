import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileText,
  History,
  Layers,
  LoaderCircle,
  Lock,
  LockOpen,
  MoreHorizontal,
  Navigation,
  Pencil,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  api,
  type ContextPreview,
  type ContextSettings,
  type Message,
  type Run,
  type Session,
  type SummaryChunk,
} from "../lib/api";
import {
  DEFAULT_SUMMARY_INJECT_TEMPLATE,
  FALLBACK_SUMMARY_TEMPLATES,
  SUMMARY_SNAPSHOT_REASON_LABELS,
  SUMMARY_TEMPLATE_META,
  formatInjectPositionLabel,
  formatSnapshotTime,
  type SummaryInjectPosition,
  type SummaryInjectRole,
  type SummaryMode,
  type SummaryProtocol,
} from "../lib/summaryTemplates";
import { ChunkArchiveDialog } from "./ChunkArchiveDialog";
import { Dialog } from "./Dialog";
import { Select } from "./Select";

type SettingsModalTab = "general" | "strategy" | "injection" | "model" | "history";

type EditableContext = {
  max_turns: number | null;
  context_window: number | null;
  output_reserve: number | null;
  summary: string;
  summary_through_seq: number;
  summary_locked: boolean;
  summary_mode: SummaryMode | null;
  summary_protocol: SummaryProtocol | null;
  summary_auto_retry_limit: number | null;
  summary_chunk_turns: number | null;
  summary_context_chunks: number | null;
  summary_active_chunks: number | null;
  summary_auto_archive: boolean | null;
  summary_memory_token_budget: number | null;
  auto_summarize: boolean | null;
  auto_summarize_turns: number | null;
  auto_summarize_token_ratio: number | null;
  summary_keep_turns: number | null;
  summary_inject_position: SummaryInjectPosition | null;
  summary_inject_depth: number | null;
  summary_inject_role: SummaryInjectRole | null;
  summary_inject_template: string;
  summary_scan_lorebooks: boolean | null;
  summary_provider_id: string | null;
  summary_model: string | null;
  summary_prompt: string;
  summary_max_tokens: number | null;
  summary_temperature: number | null;
};

function toEditable(ctx?: ContextSettings | null): EditableContext {
  return {
    max_turns: ctx?.max_turns ?? null,
    context_window: ctx?.context_window ?? null,
    output_reserve: ctx?.output_reserve ?? null,
    summary: ctx?.summary ?? "",
    summary_through_seq: ctx?.summary_through_seq ?? 0,
    summary_locked: Boolean(ctx?.summary_locked),
    summary_mode: (ctx?.summary_mode ?? null) as SummaryMode | null,
    summary_protocol: (ctx?.summary_protocol ?? null) as SummaryProtocol | null,
    summary_auto_retry_limit: ctx?.summary_auto_retry_limit ?? null,
    summary_chunk_turns: ctx?.summary_chunk_turns ?? null,
    summary_context_chunks: ctx?.summary_context_chunks ?? null,
    summary_active_chunks: ctx?.summary_active_chunks ?? null,
    summary_auto_archive: ctx?.summary_auto_archive ?? null,
    summary_memory_token_budget: ctx?.summary_memory_token_budget ?? null,
    auto_summarize: ctx?.auto_summarize ?? null,
    auto_summarize_turns: ctx?.auto_summarize_turns ?? null,
    auto_summarize_token_ratio: ctx?.auto_summarize_token_ratio ?? null,
    summary_keep_turns: ctx?.summary_keep_turns ?? null,
    summary_inject_position: (ctx?.summary_inject_position ?? null) as SummaryInjectPosition | null,
    summary_inject_depth: ctx?.summary_inject_depth ?? null,
    summary_inject_role: (ctx?.summary_inject_role ?? null) as SummaryInjectRole | null,
    summary_inject_template: ctx?.summary_inject_template ?? "",
    summary_scan_lorebooks: ctx?.summary_scan_lorebooks ?? null,
    summary_provider_id: ctx?.summary_provider_id ?? null,
    summary_model: ctx?.summary_model ?? null,
    summary_prompt: ctx?.summary_prompt ?? "",
    summary_max_tokens: ctx?.summary_max_tokens ?? null,
    summary_temperature: ctx?.summary_temperature ?? null,
  };
}

function triStateValue(v: boolean | null): "inherit" | "on" | "off" {
  if (v === true) return "on";
  if (v === false) return "off";
  return "inherit";
}

function parseTriState(v: string): boolean | null {
  if (v === "on") return true;
  if (v === "off") return false;
  return null;
}

function closeClosestDropdown(event: React.MouseEvent<HTMLElement>) {
  event.currentTarget.closest("details")?.removeAttribute("open");
}

export function ContextPanel({
  session,
  messages,
  estimate,
  busy,
  summaryRun,
  latestSummaryRun,
  onClose,
  inline = false,
}: {
  session: Session;
  messages: Message[];
  estimate?: ContextPreview;
  busy: boolean;
  summaryRun?: Run;
  latestSummaryRun?: Run;
  onClose: () => void;
  inline?: boolean;
}) {
  const idPrefix = useId();
  const queryClient = useQueryClient();
  const providersQuery = useQuery({ queryKey: ["providers"], queryFn: api.listProviders });
  const prefsQuery = useQuery({ queryKey: ["settings", "preferences"], queryFn: api.getPreferences });

  const serverEditable = useMemo(() => toEditable(session.context), [session.context]);
  const serverSerialized = useMemo(() => JSON.stringify(serverEditable), [serverEditable]);
  const [settings, setSettings] = useState<EditableContext>(serverEditable);
  const [hasRemoteUpdate, setHasRemoteUpdate] = useState(false);
  const [statusNotice, setStatusNotice] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [modalTab, setModalTab] = useState<SettingsModalTab>("general");
  const [expandedChunks, setExpandedChunks] = useState<Record<string, boolean>>({});
  const [outlineExpanded, setOutlineExpanded] = useState(false);
  const [editingChunk, setEditingChunk] = useState<SummaryChunk | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [editingBody, setEditingBody] = useState("");
  const [archivingChunk, setArchivingChunk] = useState<SummaryChunk | null>(null);
  const lastServerRef = useRef({ sessionId: session.id, serialized: serverSerialized });
  const lastBatchRef = useRef<{ runId: string | null; done: number }>({ runId: null, done: 0 });

  useEffect(() => {
    const runId = summaryRun?.id ?? null;
    const done = summaryRun?.batch_done ?? 0;
    if (!runId) {
      lastBatchRef.current = { runId: null, done: 0 };
      return;
    }
    const prev = lastBatchRef.current;
    if (prev.runId === runId && done > prev.done) {
      void queryClient.invalidateQueries({ queryKey: ["session", session.id] });
      void queryClient.invalidateQueries({ queryKey: ["context", session.id] });
      void queryClient.invalidateQueries({ queryKey: ["session-lorebooks", session.id] });
    }
    lastBatchRef.current = { runId, done };
  }, [queryClient, session.id, summaryRun?.id, summaryRun?.batch_done]);

  useEffect(() => {
    const prev = lastServerRef.current;
    if (prev.sessionId !== session.id) {
      lastServerRef.current = { sessionId: session.id, serialized: serverSerialized };
      setSettings(serverEditable);
      setHasRemoteUpdate(false);
      setStatusNotice("");
      setSettingsOpen(false);
      setModalTab("general");
      setExpandedChunks({});
      setOutlineExpanded(false);
      setEditingChunk(null);
      setArchivingChunk(null);
      return;
    }
    if (prev.serialized !== serverSerialized) {
      const wasClean = JSON.stringify(settings) === prev.serialized;
      lastServerRef.current = { sessionId: session.id, serialized: serverSerialized };
      if (wasClean) {
        setSettings(serverEditable);
        setHasRemoteUpdate(false);
      } else {
        setHasRemoteUpdate(true);
      }
    }
  }, [session.id, serverEditable, serverSerialized, settings]);

  const users = messages.filter((message) => message.role === "user");
  const summaryHistory = session.context?.summary_history ?? [];
  const summaryChunks = session.context?.summary_chunks ?? [];
  const memoryLorebookId = session.context?.summary_memory_lorebook_id ?? null;
  const enabledProviders = useMemo(
    () => (providersQuery.data?.items ?? []).filter((item) => item.enabled !== false),
    [providersQuery.data?.items],
  );
  const templates = prefsQuery.data?.summary_prompt_templates ?? FALLBACK_SUMMARY_TEMPLATES;

  const invalidate = (includeLorebooks = false) => {
    void queryClient.invalidateQueries({ queryKey: ["session", session.id] });
    void queryClient.invalidateQueries({ queryKey: ["context", session.id] });
    void queryClient.invalidateQueries({ queryKey: ["runs", session.id] });
    void queryClient.invalidateQueries({ queryKey: ["document", session.id] });
    void queryClient.invalidateQueries({ queryKey: ["logs", session.id] });
    if (includeLorebooks) {
      void queryClient.invalidateQueries({ queryKey: ["session-lorebooks", session.id] });
      void queryClient.invalidateQueries({ queryKey: ["lorebooks"] });
    }
  };

  const changed = JSON.stringify(settings) !== serverSerialized;
  const globalSummaryMode = (prefsQuery.data?.summary_mode ?? "rolling") as SummaryMode;
  const effectiveSummaryMode: SummaryMode = settings.summary_mode ?? globalSummaryMode;
  const globalSummaryProtocol = (prefsQuery.data?.summary_protocol ?? "tool") as SummaryProtocol;
  const effectiveSummaryProtocol: SummaryProtocol = settings.summary_protocol ?? globalSummaryProtocol;
  const effectiveKeepTurns =
    settings.summary_keep_turns ?? settings.max_turns ?? prefsQuery.data?.summary_keep_turns ?? 6;
  const effectiveChunkTurns = settings.summary_chunk_turns ?? prefsQuery.data?.summary_chunk_turns ?? 8;
  const effectiveContextChunks = settings.summary_context_chunks ?? prefsQuery.data?.summary_context_chunks ?? 2;
  const effectiveActiveChunks = settings.summary_active_chunks ?? prefsQuery.data?.summary_active_chunks ?? 4;
  const globalAutoArchive = Boolean(prefsQuery.data?.summary_auto_archive);

  const effectiveThroughSeq = Math.max(
    settings.summary.trim() ? settings.summary_through_seq : 0,
    ...summaryChunks.map((chunk) => chunk.to_seq ?? 0),
  );
  const afterPrevCount = users.filter((u) => u.seq > effectiveThroughSeq).length;
  const layeredAvailableTurns = Math.max(0, afterPrevCount - effectiveKeepTurns);
  const catchUpChunks =
    effectiveSummaryMode === "layered"
      ? Math.floor(layeredAvailableTurns / Math.max(1, effectiveChunkTurns))
      : 0;
  const activeChunkCount = summaryChunks.filter((c) => c.status !== "archived").length;
  const archivedChunkCount = summaryChunks.length - activeChunkCount;
  const dirtyChunkCount = summaryChunks.filter((c) => c.dirty).length;
  const showLayeredUI = effectiveSummaryMode === "layered" || summaryChunks.length > 0;

  const save = useMutation({
    mutationFn: () => api.updateSession(session.id, { context: settings }),
    onSuccess: (updated) => {
      const next = toEditable(updated.context);
      lastServerRef.current = { sessionId: session.id, serialized: JSON.stringify(next) };
      setSettings(next);
      setHasRemoteUpdate(false);
      setStatusNotice("已保存窗口与摘要配置。");
      invalidate();
      if (inline) {
        setSettingsOpen(false);
      } else {
        onClose();
      }
    },
  });

  const summary = useMutation({
    mutationFn: async (actionOverride?: "chunk" | "chunk_all") => {
      if (changed) {
        const updated = await api.updateSession(session.id, { context: settings });
        const next = toEditable(updated.context);
        lastServerRef.current = { sessionId: session.id, serialized: JSON.stringify(next) };
        setSettings(next);
      }
      if (effectiveSummaryMode === "layered") {
        return api.summarize(session.id, {
          keep_turns: effectiveKeepTurns,
          chunk_turns: effectiveChunkTurns,
          action: actionOverride === "chunk_all" ? "chunk_all" : "chunk",
        });
      }
      return api.summarize(session.id, effectiveKeepTurns);
    },
    onSuccess: (_run, actionOverride) => {
      setStatusNotice(
        effectiveSummaryMode === "layered"
          ? actionOverride === "chunk_all"
            ? "已启动后台连续补齐任务，将依次生成阶段小总结并实时入库。"
            : "已启动后台阶段小总结，你可以继续聊天。"
          : "已启动后台摘要，你可以继续聊天。",
      );
      setHasRemoteUpdate(false);
      invalidate(effectiveSummaryMode === "layered");
      if (!inline) onClose();
    },
  });

  const toggleLock = useMutation({
    mutationFn: () =>
      api.updateSession(session.id, {
        context: { ...serverEditable, summary_locked: !serverEditable.summary_locked },
      }),
    onSuccess: (updated) => {
      const next = toEditable(updated.context);
      lastServerRef.current = { sessionId: session.id, serialized: JSON.stringify(next) };
      setSettings((cur) => ({ ...cur, summary_locked: next.summary_locked }));
      setHasRemoteUpdate(false);
      setStatusNotice(next.summary_locked ? "已锁定摘要（暂停自动更新）。" : "已解锁摘要。");
      invalidate();
    },
  });

  const stopSummary = useMutation({
    mutationFn: () => api.stopSummary(session.id),
    onSuccess: () => {
      setStatusNotice("正在停止后台摘要任务…");
      invalidate();
    },
  });

  const recomputeChunk = useMutation({
    mutationFn: async (chunkId: string) => {
      if (changed) {
        const updated = await api.updateSession(session.id, { context: settings });
        const next = toEditable(updated.context);
        lastServerRef.current = { sessionId: session.id, serialized: JSON.stringify(next) };
        setSettings(next);
      }
      return api.recomputeSummaryChunk(session.id, chunkId);
    },
    onSuccess: () => {
      setStatusNotice("已启动该卡片的后台重算任务。");
      setHasRemoteUpdate(false);
      invalidate();
    },
  });

  const patchChunk = useMutation({
    mutationFn: ({
      chunkId,
      body,
    }: {
      chunkId: string;
      body: { title?: string; summary?: string; status?: "active" | "archived"; dirty?: boolean };
    }) => api.patchSummaryChunk(session.id, chunkId, body),
    onSuccess: (_updated, variables) => {
      if (editingChunk && variables.chunkId === editingChunk.id) setEditingChunk(null);
      setStatusNotice(
        variables.body.status === "archived"
          ? "已设为归档（不再全文常驻注入）。"
          : variables.body.status === "active"
            ? "已恢复为活跃注入状态。"
            : "已保存该阶段小总结卡片。",
      );
      invalidate();
    },
  });

  const deleteChunk = useMutation({
    mutationFn: (chunkId: string) => api.deleteSummaryChunk(session.id, chunkId, false),
    onSuccess: (_updated, chunkId) => {
      if (editingChunk && chunkId === editingChunk.id) setEditingChunk(null);
      setStatusNotice("已删除该阶段小总结卡片。");
      invalidate(true);
    },
  });

  const restoreSnapshot = useMutation({
    mutationFn: (snapshotId: string) => api.restoreSummarySnapshot(session.id, snapshotId),
    onSuccess: (result) => {
      const next = toEditable(result.session.context);
      lastServerRef.current = { sessionId: session.id, serialized: JSON.stringify(next) };
      setSettings(next);
      setHasRemoteUpdate(false);
      setStatusNotice(
        result.range_reset
          ? "已恢复摘要正文；原覆盖轮次已不存在，覆盖范围已重置为“仅补充背景”。"
          : "已恢复选定的历史摘要版本。",
      );
      invalidate();
    },
  });

  const deleteSnapshot = useMutation({
    mutationFn: (snapshotId: string) => api.deleteSummarySnapshot(session.id, snapshotId),
    onSuccess: () => {
      setStatusNotice("已删除该条历史摘要快照。");
      invalidate();
    },
  });

  const summaryRunning = Boolean(summaryRun) || summary.isPending || recomputeChunk.isPending;
  const updating =
    busy
    || save.isPending
    || toggleLock.isPending
    || patchChunk.isPending
    || deleteChunk.isPending
    || restoreSnapshot.isPending
    || deleteSnapshot.isPending;

  const maxTurnsValid = settings.max_turns == null || (Number.isSafeInteger(settings.max_turns) && settings.max_turns >= 1);
  const contextWindowValid =
    settings.context_window == null || (Number.isSafeInteger(settings.context_window) && settings.context_window >= 128);
  const outputReserveValid =
    settings.output_reserve == null || (Number.isSafeInteger(settings.output_reserve) && settings.output_reserve >= 1);
  const reserveFitsWindow =
    !(settings.context_window && settings.output_reserve && settings.output_reserve >= settings.context_window);
  const keepTurnsValid =
    settings.summary_keep_turns == null
    || (Number.isSafeInteger(settings.summary_keep_turns) && settings.summary_keep_turns >= 1 && settings.summary_keep_turns <= 10000);
  const chunkTurnsValid =
    settings.summary_chunk_turns == null
    || (Number.isSafeInteger(settings.summary_chunk_turns) && settings.summary_chunk_turns >= 1 && settings.summary_chunk_turns <= 200);
  const contextChunksValid =
    settings.summary_context_chunks == null
    || (Number.isSafeInteger(settings.summary_context_chunks) && settings.summary_context_chunks >= 0 && settings.summary_context_chunks <= 20);
  const activeChunksValid =
    settings.summary_active_chunks == null
    || (Number.isSafeInteger(settings.summary_active_chunks) && settings.summary_active_chunks >= 1 && settings.summary_active_chunks <= 50);
  const memoryBudgetValid =
    settings.summary_memory_token_budget == null
    || (Number.isSafeInteger(settings.summary_memory_token_budget) && settings.summary_memory_token_budget >= 0 && settings.summary_memory_token_budget <= 50000);
  const autoRetryLimitValid =
    settings.summary_auto_retry_limit == null
    || (Number.isSafeInteger(settings.summary_auto_retry_limit) && settings.summary_auto_retry_limit >= 0 && settings.summary_auto_retry_limit <= 10);
  const autoTurnsValid =
    settings.auto_summarize_turns == null
    || (Number.isSafeInteger(settings.auto_summarize_turns) && settings.auto_summarize_turns >= 1 && settings.auto_summarize_turns <= 500);
  const autoRatioValid =
    settings.auto_summarize_token_ratio == null
    || (Number.isFinite(settings.auto_summarize_token_ratio) && settings.auto_summarize_token_ratio >= 0.2 && settings.auto_summarize_token_ratio <= 0.95);
  const injectDepthValid =
    settings.summary_inject_depth == null
    || (Number.isSafeInteger(settings.summary_inject_depth) && settings.summary_inject_depth >= 0 && settings.summary_inject_depth <= 999);
  const summaryMaxTokensValid =
    settings.summary_max_tokens == null
    || (Number.isSafeInteger(settings.summary_max_tokens) && settings.summary_max_tokens >= 128 && settings.summary_max_tokens <= 32768);
  const summaryTempValid =
    settings.summary_temperature == null
    || (Number.isFinite(settings.summary_temperature) && settings.summary_temperature >= 0 && settings.summary_temperature <= 2);
  const valid =
    maxTurnsValid
    && contextWindowValid
    && outputReserveValid
    && reserveFitsWindow
    && keepTurnsValid
    && chunkTurnsValid
    && contextChunksValid
    && activeChunksValid
    && memoryBudgetValid
    && autoRetryLimitValid
    && autoTurnsValid
    && autoRatioValid
    && injectDepthValid
    && summaryMaxTokensValid
    && summaryTempValid;

  const globalProvider = enabledProviders.find((p) => p.id === prefsQuery.data?.summary_provider_id);
  const sessionProvider = enabledProviders.find((p) => p.id === session.provider_id);
  const effectiveProviderId =
    settings.summary_provider_id || prefsQuery.data?.summary_provider_id || session.provider_id || "";
  const effectiveProvider = enabledProviders.find((p) => p.id === effectiveProviderId);

  const inheritedProviderLabel = globalProvider
    ? `全局默认 · ${globalProvider.name}`
    : sessionProvider
      ? `当前会话 · ${sessionProvider.name}`
      : "沿用当前会话供应商";

  const inheritedModelLabel = (() => {
    if (settings.summary_provider_id) {
      if (settings.summary_provider_id === prefsQuery.data?.summary_provider_id && prefsQuery.data?.summary_model) {
        return prefsQuery.data.summary_model;
      }
      return effectiveProvider?.default_model || effectiveProvider?.models?.[0] || "该供应商默认模型";
    }
    if (prefsQuery.data?.summary_model) return `全局默认 · ${prefsQuery.data.summary_model}`;
    if (prefsQuery.data?.summary_provider_id) {
      return globalProvider?.default_model || globalProvider?.models?.[0] || "全局供应商默认模型";
    }
    return `当前会话 · ${session.model}`;
  })();

  const globalAutoEnabled = Boolean(prefsQuery.data?.auto_summarize);
  const effectiveAutoEnabled = settings.auto_summarize ?? globalAutoEnabled;
  const effectiveInjectPosition =
    settings.summary_inject_position ?? (prefsQuery.data?.summary_inject_position as SummaryInjectPosition | undefined) ?? "history_top";
  const effectiveInjectDepth = settings.summary_inject_depth ?? prefsQuery.data?.summary_inject_depth ?? 4;
  const effectiveInjectRole =
    settings.summary_inject_role ?? (prefsQuery.data?.summary_inject_role as SummaryInjectRole | undefined) ?? "system";

  const errorMessage =
    save.error?.message
    || summary.error?.message
    || toggleLock.error?.message
    || stopSummary.error?.message
    || recomputeChunk.error?.message
    || patchChunk.error?.message
    || deleteChunk.error?.message
    || restoreSnapshot.error?.message
    || deleteSnapshot.error?.message;

  const formatChunkRange = (chunk: SummaryChunk): string => {
    const fromIdx = users.findIndex((u) => u.seq === chunk.from_seq);
    const toIdx = users.findIndex((u) => u.seq === chunk.to_seq);
    if (fromIdx >= 0 && toIdx >= 0) {
      return fromIdx === toIdx
        ? `第 ${fromIdx + 1} 轮`
        : `第 ${fromIdx + 1}–${toIdx + 1} 轮`;
    }
    return `seq #${chunk.from_seq}–#${chunk.to_seq}`;
  };

  const rollingThroughLabel = (() => {
    if (!settings.summary_through_seq) return "仅补充背景";
    const idx = users.findIndex((u) => u.seq === settings.summary_through_seq);
    return idx >= 0 ? `覆盖至第 ${idx + 1} 轮` : `覆盖至 #${settings.summary_through_seq}`;
  })();

  const openModal = (tab: SettingsModalTab = "general") => {
    setModalTab(tab);
    setSettingsOpen(true);
  };

  const closeModal = () => {
    if (save.isPending) return;
    setSettings(serverEditable);
    setHasRemoteUpdate(false);
    if (inline) {
      setSettingsOpen(false);
    } else {
      onClose();
    }
  };

  const canGenerate =
    !summaryRunning
    && !save.isPending
    && valid
    && !settings.summary_locked
    && (effectiveSummaryMode === "layered" ? layeredAvailableTurns > 0 : users.length > effectiveKeepTurns);

  const meterRatio =
    estimate && estimate.context_window
      ? Math.min(100, Math.round(((estimate.input_tokens_estimate + estimate.output_reserve) / estimate.context_window) * 100))
      : null;

  const retryExhausted =
    !summaryRun
    && latestSummaryRun?.status === "error"
    && (latestSummaryRun.retry_attempt ?? 0) > 0
    && latestSummaryRun.retry_limit != null
    && latestSummaryRun.retry_attempt! >= latestSummaryRun.retry_limit;

  const isBatchRun = Boolean(summaryRun?.batch_total && summaryRun.batch_total > 1);
  const batchCurrent = isBatchRun
    ? Math.min((summaryRun?.batch_done ?? 0) + 1, summaryRun!.batch_total!)
    : 0;
  const batchPercent = isBatchRun
    ? Math.min(100, Math.round(((summaryRun?.batch_done ?? 0) / summaryRun!.batch_total!) * 100))
    : 0;

  const handleSettingsSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!updating && changed && valid) {
      save.mutate();
    }
  };

  const hasGeneralOverride = Boolean(
    settings.max_turns !== null
    || settings.context_window !== null
    || settings.output_reserve !== null
    || settings.summary_mode !== null
    || settings.summary_locked,
  );
  const hasStrategyOverride = Boolean(
    settings.summary_chunk_turns !== null
    || settings.summary_context_chunks !== null
    || settings.summary_active_chunks !== null
    || settings.summary_memory_token_budget !== null
    || settings.summary_auto_archive !== null
    || settings.auto_summarize !== null
    || settings.summary_keep_turns !== null
    || settings.summary_auto_retry_limit !== null
    || settings.auto_summarize_turns !== null
    || settings.auto_summarize_token_ratio !== null,
  );
  const hasInjectionOverride = Boolean(
    settings.summary_inject_position !== null
    || settings.summary_inject_depth !== null
    || settings.summary_inject_role !== null
    || settings.summary_inject_template.trim()
    || settings.summary_scan_lorebooks !== null,
  );
  const hasModelOverride = Boolean(
    settings.summary_protocol !== null
    || settings.summary_provider_id
    || settings.summary_model
    || settings.summary_max_tokens !== null
    || settings.summary_temperature !== null
    || settings.summary_prompt.trim(),
  );

  const renderTriSeg = (
    value: boolean | null,
    onChange: (next: boolean | null) => void,
    inheritHint: string,
    ariaLabel: string,
  ) => (
    <div className="ctx-seg" role="group" aria-label={ariaLabel}>
      {(
        [
          { key: "inherit", label: `默认（${inheritHint}）` },
          { key: "on", label: "开启" },
          { key: "off", label: "关闭" },
        ] as const
      ).map((opt) => {
        const active = triStateValue(value) === opt.key;
        return (
          <button
            key={opt.key}
            type="button"
            className={active ? "is-active" : ""}
            aria-pressed={active}
            disabled={updating}
            onClick={() => {
              setStatusNotice("");
              onChange(parseTriState(opt.key));
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );

  const settingsForm = (
    <form className="ctx-modal-form" onSubmit={handleSettingsSubmit} noValidate>
      <div className="ctx-modal-shell">
        <nav className="ctx-modal-nav" role="tablist" aria-label="窗口与摘要配置分区">
          {(
            [
              { id: "general", label: "窗口与大纲", icon: FileText, dot: hasGeneralOverride },
              { id: "strategy", label: "切片与自动", icon: Layers, dot: hasStrategyOverride },
              { id: "injection", label: "注入与联动", icon: Navigation, dot: hasInjectionOverride },
              { id: "model", label: "模型与提示词", icon: Cpu, dot: hasModelOverride },
              { id: "history", label: "历史版本", icon: History, count: summaryHistory.length },
            ] as { id: SettingsModalTab; label: string; icon: typeof FileText; dot?: boolean; count?: number }[]
          ).map((tab) => {
            const Icon = tab.icon;
            const active = modalTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ctx-modal-nav-item ${active ? "is-active" : ""}`}
                onClick={() => setModalTab(tab.id)}
              >
                <Icon size={15} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{tab.label}</span>
                {tab.count ? (
                  <span className="ctx-nav-count">{tab.count}</span>
                ) : tab.dot ? (
                  <span className="ctx-nav-dot" title="本会话已自定义" />
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="ctx-modal-pane" role="tabpanel">
          {hasRemoteUpdate && (
            <div className="warning-banner !mt-0 mb-4 flex flex-wrap items-center justify-between gap-2" role="status">
              <span className="text-xs">服务端配置或摘要已更新，你当前有未保存草稿。</span>
              <button
                type="button"
                className="ctx-tool-btn"
                onClick={() => {
                  setSettings(serverEditable);
                  setHasRemoteUpdate(false);
                  setStatusNotice("已同步服务端最新配置。");
                }}
              >
                同步最新
              </button>
            </div>
          )}

          {!valid && (
            <p className="error-banner !mt-0 mb-4" role="alert">
              请检查高亮输入框的数值范围：轮数与预留输出需为正整数；上下文上限 ≥ 128 且大于预留输出；切片 1–200、参考卡 0–20、活跃上限 1–50、记忆预算 0–50000、重试 0–10；深度 0–999；输出上限 128–32768、温度 0–2。
            </p>
          )}

          {modalTab === "general" && (
            <div>
              <header className="ctx-pane-header">
                <div>
                  <h3 className="ctx-pane-title">窗口与大纲</h3>
                  <p className="ctx-pane-desc">管理当前会话的上下文预算、摘要模式与常驻大纲正文。</p>
                </div>
                {estimate && (
                  <span className={`ctx-pill font-mono ${estimate.exceeds_limit ? "is-warn" : ""}`}>
                    ≈ {estimate.input_tokens_estimate.toLocaleString()} + {estimate.output_reserve.toLocaleString()} tok
                  </span>
                )}
              </header>

              <div className="ctx-group">
                <div className="ctx-group-heading">上下文预算</div>
                <div className="grid gap-3.5 sm:grid-cols-3">
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-max-turns`}>最近轮数</label>
                      <span className="ctx-field-hint">留空全部</span>
                    </div>
                    <input
                      id={`${idPrefix}-max-turns`}
                      name="max_turns"
                      type="number"
                      min={1}
                      step={1}
                      placeholder="全部历史"
                      aria-invalid={!maxTurnsValid}
                      value={settings.max_turns ?? ""}
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({ ...settings, max_turns: event.target.value ? Number(event.target.value) : null });
                      }}
                    />
                  </div>
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-ctx-window`}>上下文上限</label>
                      <span className="ctx-field-hint">tokens</span>
                    </div>
                    <input
                      id={`${idPrefix}-ctx-window`}
                      name="context_window"
                      type="number"
                      min={128}
                      step={1}
                      placeholder="不设限"
                      aria-invalid={!contextWindowValid || !reserveFitsWindow}
                      value={settings.context_window ?? ""}
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({ ...settings, context_window: event.target.value ? Number(event.target.value) : null });
                      }}
                    />
                  </div>
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-out-reserve`}>预留输出</label>
                      <span className="ctx-field-hint">tokens</span>
                    </div>
                    <input
                      id={`${idPrefix}-out-reserve`}
                      name="output_reserve"
                      type="number"
                      min={1}
                      step={1}
                      placeholder="沿用预设"
                      aria-invalid={!outputReserveValid || !reserveFitsWindow}
                      value={settings.output_reserve ?? ""}
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({ ...settings, output_reserve: event.target.value ? Number(event.target.value) : null });
                      }}
                    />
                  </div>
                </div>
              </div>

              <div className="ctx-group">
                <div className="ctx-group-heading">摘要模式与保护</div>
                <div className="ctx-setting-row">
                  <div className="ctx-setting-copy">
                    <span className="ctx-setting-title">摘要模式</span>
                    <span className="ctx-setting-sub">
                      分层模式按固定轮数生成 L1 卡片并支持记忆世界书沉淀
                    </span>
                  </div>
                  <div className="ctx-seg" role="group" aria-label="摘要模式">
                    {(
                      [
                        { value: null, label: `默认（${globalSummaryMode === "layered" ? "分层" : "滚动"}）` },
                        { value: "rolling" as SummaryMode, label: "滚动" },
                        { value: "layered" as SummaryMode, label: "分层" },
                      ]
                    ).map((opt) => {
                      const active = settings.summary_mode === opt.value;
                      return (
                        <button
                          key={String(opt.value)}
                          type="button"
                          className={active ? "is-active" : ""}
                          aria-pressed={active}
                          disabled={updating}
                          onClick={() => {
                            setStatusNotice("");
                            setSettings({ ...settings, summary_mode: opt.value });
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="ctx-setting-row">
                  <div className="ctx-setting-copy">
                    <span className="ctx-setting-title">锁定摘要</span>
                    <span className="ctx-setting-sub">开启后暂停后台自动摘要、失败重试与手动覆写</span>
                  </div>
                  <input
                    type="checkbox"
                    role="switch"
                    className="ui-switch"
                    aria-label="锁定摘要"
                    checked={settings.summary_locked}
                    disabled={updating}
                    onChange={(event) => {
                      setStatusNotice("");
                      setSettings({ ...settings, summary_locked: event.target.checked });
                    }}
                  />
                </div>
              </div>

              <div className="ctx-group">
                <div className="ctx-group-heading">
                  <span>{showLayeredUI ? "主线大纲（L2 常驻摘要）" : "较早历史摘要"}</span>
                  <span className="font-mono font-normal">{settings.summary.length} 字</span>
                </div>
                {!showLayeredUI && (
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-summary-range`}>替代历史范围</label>
                      <span className="ctx-field-hint">选择摘要覆盖到哪一轮</span>
                    </div>
                    <Select
                      id={`${idPrefix}-summary-range`}
                      label="摘要覆盖到"
                      value={String(settings.summary_through_seq)}
                      disabled={updating}
                      onChange={(value) => {
                        setStatusNotice("");
                        setSettings({ ...settings, summary_through_seq: Number(value) });
                      }}
                      options={[
                        { value: "0", label: "不替代历史，仅补充背景" },
                        ...users.map((message, index) => ({
                          value: String(message.seq),
                          label: `到第 ${index + 1} 轮`,
                          description: message.content.slice(0, 60),
                        })),
                      ]}
                    />
                  </div>
                )}
                <div className="field">
                  <textarea
                    id={`${idPrefix}-summary`}
                    name="summary"
                    rows={6}
                    aria-label={showLayeredUI ? "主线大纲（L2 常驻摘要）" : "较早历史摘要"}
                    disabled={updating}
                    placeholder={showLayeredUI ? "长期主线大纲（沉淀归档卡片时自动凝练，也可手动补充）…" : "输入或生成较早对话摘要…"}
                    value={settings.summary}
                    onChange={(event) => {
                      setStatusNotice("");
                      setSettings({ ...settings, summary: event.target.value });
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {modalTab === "strategy" && (
            <div>
              <header className="ctx-pane-header">
                <div>
                  <h3 className="ctx-pane-title">切片与自动触发</h3>
                  <p className="ctx-pane-desc">留空项将自动沿用系统全局默认配置。</p>
                </div>
              </header>

              <div className="ctx-group">
                <div className="ctx-group-heading">分层切片与记忆世界书</div>
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-chunk-turns`}>每片轮数</label>
                      <span className="ctx-field-hint">1–200</span>
                    </div>
                    <input
                      id={`${idPrefix}-chunk-turns`}
                      name="summary_chunk_turns"
                      type="number"
                      min={1}
                      max={200}
                      step={1}
                      placeholder={`默认 ${prefsQuery.data?.summary_chunk_turns ?? 8}`}
                      aria-invalid={!chunkTurnsValid}
                      value={settings.summary_chunk_turns ?? ""}
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({
                          ...settings,
                          summary_chunk_turns: event.target.value ? Number(event.target.value) : null,
                        });
                      }}
                    />
                  </div>
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-context-chunks`}>紧邻参考卡片</label>
                      <span className="ctx-field-hint">0–20 张</span>
                    </div>
                    <input
                      id={`${idPrefix}-context-chunks`}
                      name="summary_context_chunks"
                      type="number"
                      min={0}
                      max={20}
                      step={1}
                      placeholder={`默认 ${prefsQuery.data?.summary_context_chunks ?? 2}`}
                      aria-invalid={!contextChunksValid}
                      value={settings.summary_context_chunks ?? ""}
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({
                          ...settings,
                          summary_context_chunks: event.target.value !== "" ? Number(event.target.value) : null,
                        });
                      }}
                    />
                  </div>
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-active-chunks`}>活跃注入上限</label>
                      <span className="ctx-field-hint">1–50 张</span>
                    </div>
                    <input
                      id={`${idPrefix}-active-chunks`}
                      name="summary_active_chunks"
                      type="number"
                      min={1}
                      max={50}
                      step={1}
                      placeholder={`默认 ${prefsQuery.data?.summary_active_chunks ?? 4}`}
                      aria-invalid={!activeChunksValid}
                      value={settings.summary_active_chunks ?? ""}
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({
                          ...settings,
                          summary_active_chunks: event.target.value ? Number(event.target.value) : null,
                        });
                      }}
                    />
                  </div>
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-memory-budget`}>记忆世界书预算</label>
                      <span className="ctx-field-hint">0–50000 tok</span>
                    </div>
                    <input
                      id={`${idPrefix}-memory-budget`}
                      name="summary_memory_token_budget"
                      type="number"
                      min={0}
                      max={50000}
                      step={100}
                      placeholder={`默认 ${prefsQuery.data?.summary_memory_token_budget ?? 2000}`}
                      aria-invalid={!memoryBudgetValid}
                      value={settings.summary_memory_token_budget ?? ""}
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({
                          ...settings,
                          summary_memory_token_budget: event.target.value !== "" ? Number(event.target.value) : null,
                        });
                      }}
                    />
                  </div>
                </div>

                <div className="ctx-setting-row">
                  <div className="ctx-setting-copy">
                    <span className="ctx-setting-title">超限自动归档</span>
                    <span className="ctx-setting-sub">活跃卡片超过上限时自动按 1:1 沉淀入记忆世界书并折入主线大纲</span>
                  </div>
                  {renderTriSeg(
                    settings.summary_auto_archive,
                    (v) => setSettings({ ...settings, summary_auto_archive: v }),
                    globalAutoArchive ? "开" : "关",
                    "超限自动归档",
                  )}
                </div>
              </div>

              <div className="ctx-group">
                <div className="ctx-group-heading">后台自动摘要与重试</div>
                <div className="ctx-setting-row">
                  <div className="ctx-setting-copy">
                    <span className="ctx-setting-title">自动后台摘要</span>
                    <span className="ctx-setting-sub">达到轮数或占比阈值后非阻塞触发，不中断正常聊天</span>
                  </div>
                  {renderTriSeg(
                    settings.auto_summarize,
                    (v) => setSettings({ ...settings, auto_summarize: v }),
                    globalAutoEnabled ? "开" : "关",
                    "自动后台摘要",
                  )}
                </div>

                <div className="grid gap-3.5 sm:grid-cols-2">
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-keep-turns`}>保留最近原文</label>
                      <span className="ctx-field-hint">轮</span>
                    </div>
                    <input
                      id={`${idPrefix}-keep-turns`}
                      name="summary_keep_turns"
                      type="number"
                      min={1}
                      max={10000}
                      step={1}
                      placeholder={`默认 ${settings.max_turns ?? prefsQuery.data?.summary_keep_turns ?? 6}`}
                      aria-invalid={!keepTurnsValid}
                      value={settings.summary_keep_turns ?? ""}
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({
                          ...settings,
                          summary_keep_turns: event.target.value ? Number(event.target.value) : null,
                        });
                      }}
                    />
                  </div>
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-auto-retry`}>失败自动重试</label>
                      <span className="ctx-field-hint">0–10 次（0 禁用）</span>
                    </div>
                    <input
                      id={`${idPrefix}-auto-retry`}
                      name="summary_auto_retry_limit"
                      type="number"
                      min={0}
                      max={10}
                      step={1}
                      placeholder={`默认 ${prefsQuery.data?.summary_auto_retry_limit ?? 3}`}
                      aria-invalid={!autoRetryLimitValid}
                      value={settings.summary_auto_retry_limit ?? ""}
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({
                          ...settings,
                          summary_auto_retry_limit: event.target.value !== "" ? Number(event.target.value) : null,
                        });
                      }}
                    />
                  </div>
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-auto-turns`}>滚动新增触发</label>
                      <span className="ctx-field-hint">1–500 轮</span>
                    </div>
                    <input
                      id={`${idPrefix}-auto-turns`}
                      name="auto_summarize_turns"
                      type="number"
                      min={1}
                      max={500}
                      step={1}
                      placeholder={`默认 ${prefsQuery.data?.auto_summarize_turns ?? 8}`}
                      aria-invalid={!autoTurnsValid}
                      value={settings.auto_summarize_turns ?? ""}
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({
                          ...settings,
                          auto_summarize_turns: event.target.value ? Number(event.target.value) : null,
                        });
                      }}
                    />
                  </div>
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-auto-ratio`}>上下文占比触发</label>
                      <span className="ctx-field-hint">20–95%</span>
                    </div>
                    <input
                      id={`${idPrefix}-auto-ratio`}
                      name="auto_summarize_token_ratio"
                      type="number"
                      min={20}
                      max={95}
                      step={5}
                      placeholder={
                        prefsQuery.data?.auto_summarize_token_ratio != null
                          ? `默认 ${Math.round(prefsQuery.data.auto_summarize_token_ratio * 100)}%`
                          : "未设"
                      }
                      aria-invalid={!autoRatioValid}
                      value={
                        settings.auto_summarize_token_ratio != null
                          ? Math.round(settings.auto_summarize_token_ratio * 100)
                          : ""
                      }
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        const raw = event.target.value.trim();
                        setSettings({
                          ...settings,
                          auto_summarize_token_ratio: raw === "" ? null : Number(raw) / 100,
                        });
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {modalTab === "injection" && (
            <div>
              <header className="ctx-pane-header">
                <div>
                  <h3 className="ctx-pane-title">注入与世界书联动</h3>
                  <p className="ctx-pane-desc">控制摘要插入 Prompt 的位置、角色格式及绿灯词条扫描。</p>
                </div>
                <span className="ctx-pill">
                  {formatInjectPositionLabel(effectiveInjectPosition, effectiveInjectDepth)} · {effectiveInjectRole}
                </span>
              </header>

              <div className="ctx-group">
                <div className="field">
                  <div className="ctx-field-label-row">
                    <label>注入位置</label>
                    <span className="ctx-field-hint">
                      全局默认：{formatInjectPositionLabel(prefsQuery.data?.summary_inject_position, prefsQuery.data?.summary_inject_depth)}
                    </span>
                  </div>
                  <div className="ctx-seg is-full" role="group" aria-label="注入位置">
                    {(
                      [
                        { value: null, label: "默认" },
                        { value: "history_top" as SummaryInjectPosition, label: "历史最前" },
                        { value: "before_char" as SummaryInjectPosition, label: "角色前" },
                        { value: "after_char" as SummaryInjectPosition, label: "角色后" },
                        { value: "depth" as SummaryInjectPosition, label: "深度 @D" },
                      ]
                    ).map((opt) => {
                      const active = settings.summary_inject_position === opt.value;
                      return (
                        <button
                          key={String(opt.value)}
                          type="button"
                          className={active ? "is-active" : ""}
                          aria-pressed={active}
                          disabled={updating}
                          onClick={() => {
                            setStatusNotice("");
                            setSettings({ ...settings, summary_inject_position: opt.value });
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid gap-3.5 sm:grid-cols-2 items-end">
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label>注入角色</label>
                      <span className="ctx-field-hint">默认 {prefsQuery.data?.summary_inject_role ?? "system"}</span>
                    </div>
                    <div className="ctx-seg is-full" role="group" aria-label="注入角色">
                      {(
                        [
                          { value: null, label: "默认" },
                          { value: "system" as SummaryInjectRole, label: "system" },
                          { value: "user" as SummaryInjectRole, label: "user" },
                          { value: "assistant" as SummaryInjectRole, label: "assistant" },
                        ]
                      ).map((opt) => {
                        const active = settings.summary_inject_role === opt.value;
                        return (
                          <button
                            key={String(opt.value)}
                            type="button"
                            className={active ? "is-active" : ""}
                            aria-pressed={active}
                            disabled={updating}
                            onClick={() => {
                              setStatusNotice("");
                              setSettings({ ...settings, summary_inject_role: opt.value });
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-inj-depth`}>插入深度 @D</label>
                      <span className="ctx-field-hint">
                        {effectiveInjectPosition === "depth" ? "0 最末 · 1 最新输入前" : "仅深度模式生效"}
                      </span>
                    </div>
                    <input
                      id={`${idPrefix}-inj-depth`}
                      name="summary_inject_depth"
                      type="number"
                      min={0}
                      max={999}
                      step={1}
                      placeholder={`默认 ${prefsQuery.data?.summary_inject_depth ?? 4}`}
                      aria-invalid={!injectDepthValid}
                      value={settings.summary_inject_depth ?? ""}
                      disabled={updating || effectiveInjectPosition !== "depth"}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({
                          ...settings,
                          summary_inject_depth: event.target.value !== "" ? Number(event.target.value) : null,
                        });
                      }}
                    />
                  </div>
                </div>
              </div>

              <div className="ctx-group">
                <div className="field">
                  <div className="ctx-field-label-row">
                    <label htmlFor={`${idPrefix}-inj-tpl`}>注入包装模板</label>
                    <span className="ctx-field-hint">支持 <code>{"{{summary}}"}</code></span>
                  </div>
                  <textarea
                    id={`${idPrefix}-inj-tpl`}
                    name="summary_inject_template"
                    rows={3}
                    placeholder={prefsQuery.data?.summary_inject_template || DEFAULT_SUMMARY_INJECT_TEMPLATE}
                    disabled={updating}
                    value={settings.summary_inject_template}
                    onChange={(event) => {
                      setStatusNotice("");
                      setSettings({ ...settings, summary_inject_template: event.target.value });
                    }}
                  />
                </div>

                <div className="ctx-setting-row">
                  <div className="ctx-setting-copy">
                    <span className="ctx-setting-title">允许摘要参与世界书扫描</span>
                    <span className="ctx-setting-sub">开启后，被压缩进摘要的专有名词与伏笔也可激活绿灯条目</span>
                  </div>
                  {renderTriSeg(
                    settings.summary_scan_lorebooks,
                    (v) => setSettings({ ...settings, summary_scan_lorebooks: v }),
                    prefsQuery.data?.summary_scan_lorebooks ? "开" : "关",
                    "摘要参与世界书扫描",
                  )}
                </div>
              </div>
            </div>
          )}

          {modalTab === "model" && (
            <div>
              <header className="ctx-pane-header">
                <div>
                  <h3 className="ctx-pane-title">模型与提示词</h3>
                  <p className="ctx-pane-desc">仅覆盖当前会话的摘要模型、协议和系统提示词，留空沿用全局。</p>
                </div>
              </header>

              <div className="ctx-group">
                <div className="ctx-setting-row !pt-0">
                  <div className="ctx-setting-copy">
                    <span className="ctx-setting-title">摘要调用协议</span>
                    <span className="ctx-setting-sub">工具协议强结构化校验；若遇极简模型可切回纯文本</span>
                  </div>
                  <div className="ctx-seg" role="group" aria-label="摘要调用协议">
                    {(
                      [
                        { value: null, label: `默认（${globalSummaryProtocol === "plain" ? "纯文本" : "工具"}）` },
                        { value: "tool" as SummaryProtocol, label: "工具协议" },
                        { value: "plain" as SummaryProtocol, label: "纯文本" },
                      ]
                    ).map((opt) => {
                      const active = settings.summary_protocol === opt.value;
                      return (
                        <button
                          key={String(opt.value)}
                          type="button"
                          className={active ? "is-active" : ""}
                          aria-pressed={active}
                          disabled={updating}
                          onClick={() => {
                            setStatusNotice("");
                            setSettings({ ...settings, summary_protocol: opt.value });
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid gap-3.5 sm:grid-cols-2">
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-sum-provider`}>摘要供应商</label>
                    </div>
                    <Select
                      id={`${idPrefix}-sum-provider`}
                      label="摘要供应商"
                      value={settings.summary_provider_id ?? ""}
                      disabled={updating}
                      onChange={(value) => {
                        setStatusNotice("");
                        if (!value) {
                          setSettings({ ...settings, summary_provider_id: null, summary_model: null });
                          return;
                        }
                        const found = enabledProviders.find((item) => item.id === value);
                        setSettings({
                          ...settings,
                          summary_provider_id: value,
                          summary_model: found?.default_model || found?.models?.[0] || null,
                        });
                      }}
                      options={[
                        { value: "", label: `沿用默认（${inheritedProviderLabel}）` },
                        ...enabledProviders.map((item) => ({ value: item.id, label: item.name })),
                      ]}
                    />
                  </div>
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-sum-model`}>摘要模型</label>
                    </div>
                    <Select
                      id={`${idPrefix}-sum-model`}
                      label="摘要模型"
                      value={settings.summary_model ?? ""}
                      disabled={updating}
                      allowCustom
                      onChange={(value) => {
                        setStatusNotice("");
                        setSettings({ ...settings, summary_model: value.trim() || null });
                      }}
                      options={[
                        { value: "", label: `沿用默认（${inheritedModelLabel}）` },
                        ...(effectiveProvider?.models ?? []).map((modelName) => ({ value: modelName, label: modelName })),
                      ]}
                    />
                  </div>
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-sum-max-tokens`}>输出上限</label>
                      <span className="ctx-field-hint">128–32768</span>
                    </div>
                    <input
                      id={`${idPrefix}-sum-max-tokens`}
                      name="summary_max_tokens"
                      type="number"
                      min={128}
                      max={32768}
                      step={64}
                      placeholder={
                        prefsQuery.data?.summary_max_tokens != null
                          ? `默认 ${prefsQuery.data.summary_max_tokens}`
                          : "沿用模型默认"
                      }
                      aria-invalid={!summaryMaxTokensValid}
                      value={settings.summary_max_tokens ?? ""}
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({
                          ...settings,
                          summary_max_tokens: event.target.value ? Number(event.target.value) : null,
                        });
                      }}
                    />
                  </div>
                  <div className="field">
                    <div className="ctx-field-label-row">
                      <label htmlFor={`${idPrefix}-sum-temp`}>温度</label>
                      <span className="ctx-field-hint">0–2</span>
                    </div>
                    <input
                      id={`${idPrefix}-sum-temp`}
                      name="summary_temperature"
                      type="number"
                      min={0}
                      max={2}
                      step={0.1}
                      placeholder={prefsQuery.data?.summary_temperature != null ? `默认 ${prefsQuery.data.summary_temperature}` : "沿用模型默认"}
                      aria-invalid={!summaryTempValid}
                      value={settings.summary_temperature ?? ""}
                      disabled={updating}
                      onChange={(event) => {
                        setStatusNotice("");
                        setSettings({
                          ...settings,
                          summary_temperature: event.target.value !== "" ? Number(event.target.value) : null,
                        });
                      }}
                    />
                  </div>
                </div>
              </div>

              <div className="ctx-group">
                <div className="ctx-group-heading">
                  <span>摘要系统提示词</span>
                  <div className="flex flex-wrap items-center gap-1.5 font-normal">
                    {SUMMARY_TEMPLATE_META.map((tpl) => (
                      <button
                        key={tpl.key}
                        type="button"
                        className="ctx-tool-btn !h-6 !px-2 !text-[11px]"
                        disabled={updating}
                        title={tpl.description}
                        onClick={() => {
                          setStatusNotice("");
                          setSettings({
                            ...settings,
                            summary_prompt: templates[tpl.key] ?? FALLBACK_SUMMARY_TEMPLATES[tpl.key],
                          });
                        }}
                      >
                        {tpl.label}
                      </button>
                    ))}
                    {settings.summary_prompt.trim() && (
                      <button
                        type="button"
                        className="ctx-tool-btn !h-6 !px-2 !text-[11px]"
                        disabled={updating}
                        onClick={() => {
                          setStatusNotice("");
                          setSettings({ ...settings, summary_prompt: "" });
                        }}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                </div>
                <div className="field">
                  <textarea
                    id={`${idPrefix}-sum-prompt`}
                    name="summary_prompt"
                    rows={5}
                    aria-label="摘要系统提示词"
                    placeholder="留空沿用全局/内置摘要提示词…"
                    disabled={updating}
                    value={settings.summary_prompt}
                    onChange={(event) => {
                      setStatusNotice("");
                      setSettings({ ...settings, summary_prompt: event.target.value });
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {modalTab === "history" && (
            <div>
              <header className="ctx-pane-header">
                <div>
                  <h3 className="ctx-pane-title">历史摘要版本</h3>
                  <p className="ctx-pane-desc">修改、失效或重新生成前的旧摘要会自动备份至此，可随时恢复。</p>
                </div>
                <span className="ctx-pill font-mono">{summaryHistory.length} 条</span>
              </header>

              {summaryHistory.length === 0 ? (
                <div className="rounded-xl border border-dashed border-ui-line py-12 text-center text-xs text-ui-dim">
                  暂无历史摘要快照
                </div>
              ) : (
                <ul className="space-y-2.5">
                  {summaryHistory.map((snap) => {
                    const reasonLabel = SUMMARY_SNAPSHOT_REASON_LABELS[snap.reason ?? ""] || snap.reason || "历史备份";
                    const turnIdx = snap.summary_through_seq
                      ? users.findIndex((u) => u.seq === snap.summary_through_seq)
                      : -1;
                    const rangeLabel = snap.summary_through_seq
                      ? turnIdx >= 0
                        ? `原覆盖至第 ${turnIdx + 1} 轮`
                        : `原覆盖至 seq #${snap.summary_through_seq}（轮次已变更）`
                      : "仅补充背景";
                    return (
                      <li key={snap.id} className="ctx-history-item text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="ctx-pill">{reasonLabel}</span>
                          <span className="text-[11px] text-ui-dim">{rangeLabel}</span>
                          <span className="ml-auto font-mono text-[10.5px] text-ui-dim">
                            {formatSnapshotTime(snap.created_at)}
                          </span>
                        </div>
                        <p className="text-ui-ink/90 whitespace-pre-wrap break-words leading-6">
                          {snap.summary}
                        </p>
                        <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-ui-line/70">
                          <button
                            type="button"
                            className="ctx-tool-btn"
                            disabled={updating}
                            onClick={() => restoreSnapshot.mutate(snap.id)}
                          >
                            <RotateCcw size={11} aria-hidden="true" />
                            <span>恢复此版本</span>
                          </button>
                          <button
                            type="button"
                            className="ctx-tool-btn ctx-tone-danger"
                            disabled={updating}
                            aria-label={`删除 ${reasonLabel} 快照`}
                            onClick={() => deleteSnapshot.mutate(snap.id)}
                          >
                            <Trash2 size={11} aria-hidden="true" />
                            <span>删除</span>
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {errorMessage && <p className="error-banner mt-4" role="alert">{errorMessage}</p>}
        </div>
      </div>

      <footer className="ctx-modal-footer">
        <div className="ctx-footer-status">
          {changed ? (
            <>
              <span className="ctx-footer-dot" aria-hidden="true" />
              <span>有未保存修改</span>
              <button
                type="button"
                className="text-button text-xs ml-1"
                disabled={updating}
                onClick={() => {
                  setSettings(serverEditable);
                  setStatusNotice("");
                }}
              >
                还原
              </button>
            </>
          ) : (
            <span>已与服务端同步</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn" disabled={save.isPending} onClick={closeModal}>
            关闭
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={updating || !changed || !valid}
          >
            {save.isPending ? "保存中…" : "保存设置"}
          </button>
        </div>
      </footer>
    </form>
  );

  const chunkEditModal = editingChunk ? (
    <Dialog
      title={`编辑阶段小总结 · ${editingChunk.title || "阶段卡片"}`}
      wide
      onClose={() => { if (!patchChunk.isPending) setEditingChunk(null); }}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!patchChunk.isPending && editingBody.trim()) {
            patchChunk.mutate({
              chunkId: editingChunk.id,
              body: {
                title: editingTitle.trim(),
                summary: editingBody.trim(),
                dirty: false,
              },
            });
          }
        }}
      >
        <div className="field">
          <label htmlFor={`${idPrefix}-edit-chunk-title`}>卡片标题</label>
          <input
            id={`${idPrefix}-edit-chunk-title`}
            type="text"
            value={editingTitle}
            disabled={patchChunk.isPending}
            onChange={(event) => setEditingTitle(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${idPrefix}-edit-chunk-body`}>小总结正文（{formatChunkRange(editingChunk)}）</label>
          <textarea
            id={`${idPrefix}-edit-chunk-body`}
            rows={10}
            value={editingBody}
            disabled={patchChunk.isPending}
            onChange={(event) => setEditingBody(event.target.value)}
          />
        </div>
        {patchChunk.error && <p className="error-banner !mt-0" role="alert">{patchChunk.error.message}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" disabled={patchChunk.isPending} onClick={() => setEditingChunk(null)}>
            取消
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={patchChunk.isPending || !editingBody.trim()}
          >
            {patchChunk.isPending ? "保存中…" : "保存卡片"}
          </button>
        </div>
      </form>
    </Dialog>
  ) : null;

  const archiveModal = archivingChunk ? (
    <ChunkArchiveDialog
      sessionId={session.id}
      chunk={archivingChunk}
      onCommitted={(result) => {
        const createdCount = (result.created_entry_ids ?? []).length;
        setStatusNotice(
          createdCount > 0
            ? `已沉淀 ${createdCount} 条记忆到世界书${result.outline_updated ? "，并更新了主线大纲" : ""}。`
            : result.outline_updated
              ? "已凝练更新主线大纲。"
              : "已更新卡片归档状态。",
        );
        invalidate(true);
      }}
      onClose={() => setArchivingChunk(null)}
    />
  ) : null;

  if (!inline) {
    return (
      <>
        <Dialog title="窗口与摘要配置" className="ctx-settings-dialog" onClose={closeModal}>
          {settingsForm}
        </Dialog>
        {chunkEditModal}
        {archiveModal}
      </>
    );
  }

  return (
    <>
      <div className="space-y-3">
        {/* 1. Hero Overview & Control Card */}
        <section className="ctx-hero-card" aria-label="上下文与摘要概览">
          <div className="ctx-hero-top">
            <div className="min-w-0 flex-1">
              <div className="ctx-hero-label">当前上下文</div>
              {estimate ? (
                <>
                  <div className="ctx-hero-metric">
                    <span className={`ctx-hero-value ${estimate.exceeds_limit ? "is-danger" : ""}`}>
                      {estimate.input_tokens_estimate.toLocaleString()}
                    </span>
                    <span className="ctx-hero-unit">
                      {estimate.context_window
                        ? `/ ${estimate.context_window.toLocaleString()} tok`
                        : "tok"}
                    </span>
                    {meterRatio !== null && (
                      <span
                        className={`ctx-pill ${
                          estimate.exceeds_limit ? "is-warn" : meterRatio >= 80 ? "is-warn" : ""
                        }`}
                      >
                        {meterRatio}%
                      </span>
                    )}
                  </div>
                  <div className="ctx-hero-sub">
                    <span>{estimate.message_count} 条消息</span>
                    <span aria-hidden="true">·</span>
                    <span>预留输出 {estimate.output_reserve.toLocaleString()}</span>
                  </div>
                </>
              ) : (
                <div className="ctx-hero-metric">
                  <span className="ctx-hero-value">{users.length}</span>
                  <span className="ctx-hero-unit">轮对话</span>
                </div>
              )}
            </div>

            <div className="ctx-hero-tools">
              <button
                type="button"
                className={`ctx-tool-btn is-icon ${settings.summary_locked ? "is-locked" : ""}`}
                disabled={updating}
                aria-pressed={settings.summary_locked}
                aria-label={settings.summary_locked ? "解锁摘要" : "锁定摘要"}
                title={settings.summary_locked ? "摘要已锁定（点击立即解锁）" : "锁定摘要（点击立即暂停自动更新）"}
                onClick={() => toggleLock.mutate()}
              >
                {settings.summary_locked ? <Lock size={13} aria-hidden="true" /> : <LockOpen size={13} aria-hidden="true" />}
              </button>
              <button
                type="button"
                className="ctx-tool-btn"
                title="打开窗口与摘要详细配置"
                onClick={() => openModal("general")}
              >
                <SlidersHorizontal size={12} aria-hidden="true" />
                <span>配置</span>
              </button>
            </div>
          </div>

          {meterRatio !== null && (
            <div className="ctx-meter-track" aria-hidden="true">
              <div
                className={`ctx-meter-fill ${
                  estimate?.exceeds_limit ? "is-danger" : meterRatio >= 80 ? "is-warn" : ""
                }`}
                style={{ width: `${meterRatio}%` }}
              />
            </div>
          )}

          {/* Structured 2x2 Spec Grid — balanced, zero orphan pills, click any quadrant to edit */}
          <div className="ctx-spec-grid" role="group" aria-label="当前摘要策略概览">
            <button
              type="button"
              className="ctx-spec-cell"
              title="点击修改摘要模式与调用协议"
              onClick={() => openModal("general")}
            >
              <span className="ctx-spec-k">模式与协议</span>
              <span className="ctx-spec-v">
                {effectiveSummaryMode === "layered" ? "分层" : "滚动"} · {effectiveSummaryProtocol === "plain" ? "纯文本" : "工具协议"}
              </span>
            </button>
            <button
              type="button"
              className="ctx-spec-cell"
              title="点击调整自动触发与失败重试策略"
              onClick={() => openModal("strategy")}
            >
              <span className="ctx-spec-k">触发方式</span>
              <span className="ctx-spec-v">
                <span
                  className={`ctx-status-dot ${
                    settings.summary_locked ? "is-warn" : effectiveAutoEnabled ? "is-active" : ""
                  }`}
                  aria-hidden="true"
                />
                <span>
                  {settings.summary_locked ? "已锁定" : effectiveAutoEnabled ? "自动摘要" : "手动摘要"}
                </span>
              </span>
            </button>
            <button
              type="button"
              className="ctx-spec-cell"
              title="点击调整切片轮数与紧邻参考卡张数"
              onClick={() => openModal("strategy")}
            >
              <span className="ctx-spec-k">{effectiveSummaryMode === "layered" ? "切片策略" : "窗口保留"}</span>
              <span className="ctx-spec-v">
                {effectiveSummaryMode === "layered"
                  ? `${effectiveChunkTurns}轮/片 · 参考${effectiveContextChunks}张`
                  : `保留最近 ${effectiveKeepTurns} 轮`}
              </span>
            </button>
            <button
              type="button"
              className="ctx-spec-cell"
              title="点击调整注入位置与世界书扫描"
              onClick={() => openModal("injection")}
            >
              <span className="ctx-spec-k">注入位置</span>
              <span className="ctx-spec-v">
                {formatInjectPositionLabel(effectiveInjectPosition, effectiveInjectDepth)}
              </span>
            </button>
          </div>

          {/* Primary CTA / Catch-up row (or active background run progress bar) */}
          <div className="space-y-1.5">
            {summaryRun ? (
              <div className="ctx-run-bar" role="status">
                <div className="ctx-run-bar-row">
                  <LoaderCircle size={14} className="animate-spin text-ui-accent shrink-0" aria-hidden="true" />
                  <span className="flex-1 min-w-0 truncate text-xs font-medium text-ui-ink">
                    {isBatchRun
                      ? `补齐小总结 ${batchCurrent}/${summaryRun.batch_total}…`
                      : (summaryRun.retry_attempt ?? 0) > 0
                        ? `后台自动重试 ${summaryRun.retry_attempt}${summaryRun.retry_limit != null ? `/${summaryRun.retry_limit}` : ""}…`
                        : summaryRun.auto
                          ? "自动摘要运行中…"
                          : "后台摘要生成中…"}
                  </span>
                  <button
                    type="button"
                    className="ctx-tool-btn shrink-0"
                    disabled={stopSummary.isPending || summaryRun.status === "stopping"}
                    onClick={() => stopSummary.mutate()}
                  >
                    <Square size={10} fill="currentColor" aria-hidden="true" />
                    <span>{summaryRun.status === "stopping" ? "停止中" : "停止"}</span>
                  </button>
                </div>
                {isBatchRun && (
                  <div className="ctx-run-progress" aria-hidden="true">
                    <div
                      className="ctx-run-progress-fill"
                      style={{ width: `${Math.max(6, batchPercent)}%` }}
                    />
                  </div>
                )}
              </div>
            ) : effectiveSummaryMode === "layered" && catchUpChunks >= 2 ? (
              <div className="ctx-cta-row">
                <button
                  type="button"
                  className="btn primary ctx-primary-cta"
                  disabled={!canGenerate}
                  title={
                    settings.summary_locked
                      ? "摘要已锁定，请先点击右上角锁图标解锁"
                      : `在后台仅生成下一张阶段小总结（切 ${effectiveChunkTurns} 轮）`
                  }
                  onClick={() => summary.mutate("chunk")}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span className="truncate">生成下张</span>
                  {canGenerate && (
                    <span className="ctx-cta-tag">{effectiveChunkTurns}轮</span>
                  )}
                </button>
                <button
                  type="button"
                  className="ctx-secondary-cta"
                  disabled={!canGenerate}
                  title={
                    settings.summary_locked
                      ? "摘要已锁定，请先点击右上角锁图标解锁"
                      : `在后台连续补齐全部 ${catchUpChunks} 张完整阶段小总结（每完成一张立即入库，可随时停止）`
                  }
                  onClick={() => summary.mutate("chunk_all")}
                >
                  <Layers size={13} aria-hidden="true" />
                  <span>补齐全部</span>
                  <span className="ctx-secondary-tag">{catchUpChunks}张</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn primary ctx-primary-cta"
                disabled={!canGenerate}
                title={
                  settings.summary_locked
                    ? "摘要已锁定，请先点击右上角锁图标解锁"
                    : effectiveSummaryMode === "layered"
                      ? "在后台生成下一张阶段小总结卡片"
                      : "在后台压缩较早对话历史"
                }
                onClick={() => summary.mutate(effectiveSummaryMode === "layered" ? "chunk" : undefined)}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>{effectiveSummaryMode === "layered" ? "生成下张小总结" : "生成较早摘要"}</span>
                {canGenerate && (
                  <span className="ctx-cta-tag">
                    {effectiveSummaryMode === "layered"
                      ? `切 ${Math.min(layeredAvailableTurns, effectiveChunkTurns)} 轮`
                      : `${users.length - effectiveKeepTurns} 轮`}
                  </span>
                )}
              </button>
            )}

            <p className="text-center text-[11px] text-ui-dim leading-4">
              {isBatchRun
                ? "每完成一张立即入库，随时停止也会保留已完成卡片"
                : settings.summary_locked
                  ? "摘要已锁定，点击右上角锁图标可恢复自动与手动更新"
                  : effectiveSummaryMode === "layered"
                    ? catchUpChunks >= 2
                      ? `可切 ${layeredAvailableTurns} 轮（约 ${catchUpChunks} 张满片）· 保留最近 ${effectiveKeepTurns} 轮原文`
                      : layeredAvailableTurns > 0
                        ? `将保留最近 ${effectiveKeepTurns} 轮原文不压缩`
                        : `还差 ${Math.max(1, effectiveKeepTurns + 1 - afterPrevCount)} 轮超出保留窗口（最近 ${effectiveKeepTurns} 轮）后可切片`
                    : users.length > effectiveKeepTurns
                      ? `将保留最近 ${effectiveKeepTurns} 轮原文不压缩`
                      : `当前 ${users.length} 轮，超过保留的 ${effectiveKeepTurns} 轮后可生成摘要`}
            </p>
          </div>

          {!summaryRun && latestSummaryRun?.status === "error" && latestSummaryRun.error && (
            <div className="warning-banner !mt-0 !py-2 !px-2.5 text-[11.5px]" role="status">
              {retryExhausted
                ? `摘要失败（自动重试 ${latestSummaryRun.retry_attempt}/${latestSummaryRun.retry_limit} 已达上限）：${latestSummaryRun.error}`
                : `最近摘要失败：${latestSummaryRun.error}`}
            </div>
          )}

          {errorMessage && <p className="error-banner !mt-0 !py-2 !px-2.5 text-[11.5px]" role="alert">{errorMessage}</p>}
          {statusNotice && !errorMessage && <p className="text-[11.5px] ctx-tone-success text-center" role="status">{statusNotice}</p>}
        </section>

        {/* 2. Layered L1 Summary Cards (Compact & Collapsible) */}
        {showLayeredUI && (
          <section className="workbench-card space-y-2.5" aria-label="阶段小总结卡片">
            <div className="workbench-card-title !mb-0">
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <span>阶段小总结</span>
                <span className="ctx-pill">活跃 {activeChunkCount}/{effectiveActiveChunks}</span>
                {archivedChunkCount > 0 && <span className="ctx-pill">归档 {archivedChunkCount}</span>}
                {dirtyChunkCount > 0 && <span className="ctx-pill is-warn">待重算 {dirtyChunkCount}</span>}
              </span>
              {memoryLorebookId && (
                <Link
                  to="/lorebooks"
                  className="inline-flex items-center gap-1 text-[11px] font-normal text-ui-accent hover:underline shrink-0"
                  title="查看本会话专属记忆世界书"
                >
                  <BookOpen size={11} aria-hidden="true" />
                  <span>记忆书 →</span>
                </Link>
              )}
            </div>

            {summaryChunks.length === 0 ? (
              <p className="rounded-lg border border-dashed border-ui-line px-3 py-4 text-center text-[11.5px] text-ui-dim">
                暂无阶段小总结卡片，点上方「生成下张小总结」开始切片。
              </p>
            ) : (
              <ul className="space-y-2">
                {summaryChunks.map((chunk, idx) => {
                  const isExpanded = Boolean(expandedChunks[chunk.id]);
                  const isArchived = chunk.status === "archived";
                  const loreCount = chunk.lore_entry_ids?.length ?? 0;
                  return (
                    <li
                      key={chunk.id}
                      className={`ctx-chunk-card p-2.5 space-y-2 text-xs ${chunk.dirty ? "is-dirty" : ""} ${isArchived ? "is-archived" : ""}`}
                    >
                      <button
                        type="button"
                        className="w-full text-left flex items-start gap-1.5"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedChunks((cur) => ({ ...cur, [chunk.id]: !cur[chunk.id] }))
                        }
                      >
                        <span className="mt-0.5 text-ui-dim shrink-0">
                          {isExpanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                        </span>
                        <span className="min-w-0 flex-1 space-y-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ui-ink truncate">
                              #{idx + 1} {chunk.title || `阶段 ${idx + 1}`}
                            </span>
                            <span className="text-[10.5px] text-ui-dim">{formatChunkRange(chunk)}</span>
                          </span>
                          <span className="flex flex-wrap items-center gap-1">
                            <span className={`ctx-pill ${isArchived ? "" : "is-success"}`}>
                              {isArchived ? "已归档" : "活跃"}
                            </span>
                            {chunk.dirty && (
                              <span className="ctx-pill is-warn">需重算</span>
                            )}
                            {loreCount > 0 && (
                              <span className="ctx-pill">世界书 {loreCount}</span>
                            )}
                          </span>
                        </span>
                      </button>

                      <p
                        className={`pl-5 whitespace-pre-wrap break-words leading-5 text-ui-ink/85 text-[11.5px] ${
                          isExpanded ? "" : "ctx-clamp-2"
                        }`}
                      >
                        {chunk.summary}
                      </p>

                      <div className="flex items-center justify-between gap-1.5 pl-5 pt-1 border-t border-ui-line/50">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            className="btn subtle btn-sm !py-0.5 !px-2 !text-[11px]"
                            disabled={updating}
                            onClick={() => setArchivingChunk(chunk)}
                          >
                            <BookOpen size={11} aria-hidden="true" />
                            <span>沉淀</span>
                          </button>
                          <button
                            type="button"
                            className={`btn subtle btn-sm !py-0.5 !px-2 !text-[11px] ${chunk.dirty ? "ctx-tone-warn" : ""}`}
                            disabled={summaryRunning || updating || settings.summary_locked || !valid}
                            title={settings.summary_locked ? "摘要已锁定" : "仅重算本卡片覆盖区间"}
                            onClick={() => recomputeChunk.mutate(chunk.id)}
                          >
                            <RefreshCw size={11} aria-hidden="true" />
                            <span>重算</span>
                          </button>
                        </div>

                        <details className="dropdown">
                          <summary
                            className="icon-button !w-6 !h-6"
                            aria-label={`更多操作 ${chunk.title || `阶段 ${idx + 1}`}`}
                            title="更多操作"
                          >
                            <MoreHorizontal size={13} aria-hidden="true" />
                          </summary>
                          <div className="dropdown-menu !min-w-[136px]">
                            <button
                              type="button"
                              disabled={updating}
                              onClick={(event) => {
                                closeClosestDropdown(event);
                                setEditingChunk(chunk);
                                setEditingTitle(chunk.title || "");
                                setEditingBody(chunk.summary || "");
                              }}
                            >
                              <Pencil size={12} aria-hidden="true" />
                              <span>编辑卡片</span>
                            </button>
                            <button
                              type="button"
                              disabled={updating}
                              onClick={(event) => {
                                closeClosestDropdown(event);
                                patchChunk.mutate({
                                  chunkId: chunk.id,
                                  body: { status: isArchived ? "active" : "archived" },
                                });
                              }}
                            >
                              <Archive size={12} aria-hidden="true" />
                              <span>{isArchived ? "恢复活跃" : "设为归档"}</span>
                            </button>
                            <button
                              type="button"
                              className="ctx-tone-danger"
                              disabled={updating}
                              onClick={(event) => {
                                closeClosestDropdown(event);
                                deleteChunk.mutate(chunk.id);
                              }}
                            >
                              <Trash2 size={12} aria-hidden="true" />
                              <span>删除卡片</span>
                            </button>
                          </div>
                        </details>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {/* 3. L2 Macro Outline / Rolling Summary Read Card */}
        <section className="workbench-card space-y-2" aria-label={showLayeredUI ? "主线大纲" : "较早历史摘要"}>
          <div className="workbench-card-title !mb-0">
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <span>{showLayeredUI ? "主线大纲（L2）" : "较早历史摘要"}</span>
              {!showLayeredUI && (
                <span className="ctx-pill">{rollingThroughLabel}</span>
              )}
            </span>
            <span className="inline-flex items-center gap-1.5 shrink-0">
              {summaryHistory.length > 0 && (
                <button
                  type="button"
                  className="ctx-tool-btn !h-6 !px-2 !text-[11px]"
                  title="查看并恢复历史摘要快照"
                  onClick={() => openModal("history")}
                >
                  <History size={11} aria-hidden="true" />
                  <span>{summaryHistory.length}</span>
                </button>
              )}
              <button
                type="button"
                className="ctx-tool-btn !h-6 !px-2 !text-[11px]"
                title="在宽窗口中编辑摘要正文与覆盖范围"
                onClick={() => openModal("general")}
              >
                <Pencil size={11} aria-hidden="true" />
                <span>编辑</span>
              </button>
            </span>
          </div>

          {settings.summary.trim() ? (
            <div className="space-y-1.5">
              <p
                className={`whitespace-pre-wrap break-words text-xs leading-6 text-ui-ink/90 ${
                  outlineExpanded ? "" : "ctx-clamp-5"
                }`}
              >
                {settings.summary}
              </p>
              {settings.summary.length > 160 && (
                <button
                  type="button"
                  className="text-button text-[11px]"
                  onClick={() => setOutlineExpanded((v) => !v)}
                >
                  {outlineExpanded ? "收起全文" : `展开全文（${settings.summary.length} 字）`}
                </button>
              )}
            </div>
          ) : (
            <p className="text-[11.5px] leading-5 text-ui-dim">
              {showLayeredUI
                ? "尚无主线大纲。沉淀卡片时会自动凝练，也可点击右上角「编辑」手动撰写。"
                : "尚无较早历史摘要。点击上方「生成较早摘要」或右上角「编辑」填写背景。"}
            </p>
          )}
        </section>
      </div>

      {settingsOpen && (
        <Dialog title="窗口与摘要配置" className="ctx-settings-dialog" onClose={closeModal}>
          {settingsForm}
        </Dialog>
      )}
      {chunkEditModal}
      {archiveModal}
    </>
  );
}
