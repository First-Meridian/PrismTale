import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Braces, Database, Download, HardDriveDownload, Plug, Plus, ScrollText, ShieldCheck, Volume2 } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Dialog } from "../components/Dialog";
import { Select } from "../components/Select";
import { SoundSettingsCard } from "../components/SoundSettingsCard";
import { api, backupApi } from "../lib/api";
import {
  DEFAULT_SUMMARY_INJECT_TEMPLATE,
  FALLBACK_SUMMARY_TEMPLATES,
  SUMMARY_INJECT_POSITION_OPTIONS,
  SUMMARY_INJECT_ROLE_OPTIONS,
  SUMMARY_MODE_OPTIONS,
  SUMMARY_PROTOCOL_OPTIONS,
  SUMMARY_TEMPLATE_META,
  type SummaryInjectPosition,
  type SummaryInjectRole,
  type SummaryMode,
  type SummaryProtocol,
} from "../lib/summaryTemplates";
import { usePersistentDraft } from "../lib/usePersistentDraft";

type SettingsSection = "sound" | "summary" | "render" | "macros" | "logs" | "backup";

const SETTINGS_NAV: { id: SettingsSection; label: string; desc: string; icon: typeof Volume2 }[] = [
  { id: "sound", label: "提示音", desc: "生成完成与失败通知", icon: Volume2 },
  { id: "summary", label: "摘要默认配置", desc: "独立模型、提示词与输出上限", icon: ScrollText },
  { id: "render", label: "内容渲染与安全", desc: "L1 HTML / L2 沙盒 / 外链", icon: ShieldCheck },
  { id: "macros", label: "全局宏", desc: "跨会话静态宏变量", icon: Braces },
  { id: "logs", label: "日志与存储", desc: "请求报文保留轮数", icon: Database },
  { id: "backup", label: "数据备份与状态", desc: "数据库统计与快照导出", icon: HardDriveDownload },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function Settings() {
  const idPrefix = useId();
  const queryClient = useQueryClient();
  const macros = useQuery({ queryKey: ["settings", "macros"], queryFn: api.getGlobalMacros });
  const prefs = useQuery({ queryKey: ["settings", "preferences"], queryFn: api.getPreferences });
  const providersQuery = useQuery({ queryKey: ["providers"], queryFn: api.listProviders });
  const backupInfo = useQuery({ queryKey: ["backup", "info"], queryFn: backupApi.info });
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [backupError, setBackupError] = useState("");
  const [section, setSection] = useState<SettingsSection>("sound");

  const macroDraft = usePersistentDraft<{ key: string; value: string }[]>(
    "app-settings-macros-draft",
    macros.data ? Object.entries(macros.data.macros).map(([key, value]) => ({ key, value })) : undefined,
    [],
  );
  const { value: rows, setValue: setRows } = macroDraft;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [retentionInput, setRetentionInput] = useState<string>("20");
  const [prefsNotice, setPrefsNotice] = useState<string>("");
  const [renderNotice, setRenderNotice] = useState<string>("");
  const [iframeDepthInput, setIframeDepthInput] = useState<string>("4");

  const [summaryProviderId, setSummaryProviderId] = useState<string>("");
  const [summaryModel, setSummaryModel] = useState<string>("");
  const [summaryPrompt, setSummaryPrompt] = useState<string>("");
  const [summaryMaxTokensInput, setSummaryMaxTokensInput] = useState<string>("");
  const [summaryTempInput, setSummaryTempInput] = useState<string>("");
  const [summaryMode, setSummaryMode] = useState<SummaryMode>("rolling");
  const [summaryProtocol, setSummaryProtocol] = useState<SummaryProtocol>("tool");
  const [autoRetryLimitInput, setAutoRetryLimitInput] = useState<string>("3");
  const [chunkTurnsInput, setChunkTurnsInput] = useState<string>("8");
  const [contextChunksInput, setContextChunksInput] = useState<string>("2");
  const [activeChunksInput, setActiveChunksInput] = useState<string>("4");
  const [autoArchive, setAutoArchive] = useState<boolean>(false);
  const [memoryBudgetInput, setMemoryBudgetInput] = useState<string>("2000");
  const [autoSummarize, setAutoSummarize] = useState<boolean>(false);
  const [autoTurnsInput, setAutoTurnsInput] = useState<string>("8");
  const [autoRatioInput, setAutoRatioInput] = useState<string>("75");
  const [keepTurnsInput, setKeepTurnsInput] = useState<string>("6");
  const [injectPosition, setInjectPosition] = useState<SummaryInjectPosition>("history_top");
  const [injectDepthInput, setInjectDepthInput] = useState<string>("4");
  const [injectRole, setInjectRole] = useState<SummaryInjectRole>("system");
  const [injectTemplate, setInjectTemplate] = useState<string>("");
  const [scanLorebooks, setScanLorebooks] = useState<boolean>(false);
  const [summaryNotice, setSummaryNotice] = useState<string>("");

  const enabledProviders = useMemo(
    () => (providersQuery.data?.items ?? []).filter((item) => item.enabled !== false),
    [providersQuery.data?.items],
  );
  const summaryTemplates = prefs.data?.summary_prompt_templates ?? FALLBACK_SUMMARY_TEMPLATES;

  useEffect(() => {
    if (prefs.data !== undefined) {
      setRetentionInput(String(prefs.data.log_retention_turns));
      setIframeDepthInput(String(prefs.data.iframe_render_depth ?? 4));
      setSummaryProviderId(prefs.data.summary_provider_id ?? "");
      setSummaryModel(prefs.data.summary_model ?? "");
      setSummaryPrompt(prefs.data.summary_prompt ?? "");
      setSummaryMaxTokensInput(prefs.data.summary_max_tokens != null ? String(prefs.data.summary_max_tokens) : "");
      setSummaryTempInput(prefs.data.summary_temperature != null ? String(prefs.data.summary_temperature) : "");
      setSummaryMode((prefs.data.summary_mode ?? "rolling") as SummaryMode);
      setSummaryProtocol((prefs.data.summary_protocol ?? "tool") as SummaryProtocol);
      setAutoRetryLimitInput(String(prefs.data.summary_auto_retry_limit ?? 3));
      setChunkTurnsInput(String(prefs.data.summary_chunk_turns ?? 8));
      setContextChunksInput(String(prefs.data.summary_context_chunks ?? 2));
      setActiveChunksInput(String(prefs.data.summary_active_chunks ?? 4));
      setAutoArchive(Boolean(prefs.data.summary_auto_archive));
      setMemoryBudgetInput(String(prefs.data.summary_memory_token_budget ?? 2000));
      setAutoSummarize(Boolean(prefs.data.auto_summarize));
      setAutoTurnsInput(String(prefs.data.auto_summarize_turns ?? 8));
      setAutoRatioInput(
        prefs.data.auto_summarize_token_ratio != null
          ? String(Math.round(prefs.data.auto_summarize_token_ratio * 100))
          : "",
      );
      setKeepTurnsInput(String(prefs.data.summary_keep_turns ?? 6));
      setInjectPosition((prefs.data.summary_inject_position ?? "history_top") as SummaryInjectPosition);
      setInjectDepthInput(String(prefs.data.summary_inject_depth ?? 4));
      setInjectRole((prefs.data.summary_inject_role ?? "system") as SummaryInjectRole);
      setInjectTemplate(prefs.data.summary_inject_template ?? "");
      setScanLorebooks(Boolean(prefs.data.summary_scan_lorebooks));
    }
  }, [
    prefs.data?.log_retention_turns,
    prefs.data?.iframe_render_depth,
    prefs.data?.summary_provider_id,
    prefs.data?.summary_model,
    prefs.data?.summary_prompt,
    prefs.data?.summary_max_tokens,
    prefs.data?.summary_temperature,
    prefs.data?.summary_mode,
    prefs.data?.summary_protocol,
    prefs.data?.summary_auto_retry_limit,
    prefs.data?.summary_chunk_turns,
    prefs.data?.summary_context_chunks,
    prefs.data?.summary_active_chunks,
    prefs.data?.summary_auto_archive,
    prefs.data?.summary_memory_token_budget,
    prefs.data?.auto_summarize,
    prefs.data?.auto_summarize_turns,
    prefs.data?.auto_summarize_token_ratio,
    prefs.data?.summary_keep_turns,
    prefs.data?.summary_inject_position,
    prefs.data?.summary_inject_depth,
    prefs.data?.summary_inject_role,
    prefs.data?.summary_inject_template,
    prefs.data?.summary_scan_lorebooks,
  ]);

  const save = useMutation({
    mutationFn: (snapshot: { key: string; value: string }[]) => {
      const payload: Record<string, string> = {};
      for (const row of snapshot) {
        const key = row.key.trim();
        if (!key && row.value) throw new Error("有内容的宏必须填写名称。");
        if (key && Object.prototype.hasOwnProperty.call(payload, key)) throw new Error(`宏名重复：${key}`);
        if (key) payload[key] = row.value;
      }
      return api.putGlobalMacros(payload);
    },
    onSuccess: (result, snapshot) => {
      macroDraft.saved(snapshot, Object.entries(result.macros).map(([key, value]) => ({ key, value })));
      void queryClient.invalidateQueries({ queryKey: ["settings", "macros"] });
      void queryClient.invalidateQueries({ queryKey: ["preview"] });
    },
  });

  const parsedRetention = retentionInput.trim() === "" ? NaN : Number(retentionInput);
  const retentionValid = Number.isInteger(parsedRetention) && parsedRetention >= 0 && parsedRetention <= 5000;
  const retentionDirty = prefs.data !== undefined && retentionValid && parsedRetention !== prefs.data.log_retention_turns;

  const savePrefs = useMutation({
    mutationFn: (turns: number) => api.putPreferences({ log_retention_turns: turns }),
    onSuccess: (result) => {
      queryClient.setQueryData(["settings", "preferences"], result);
      void queryClient.invalidateQueries({ queryKey: ["logs"] });
      setPrefsNotice(
        result.pruned_logs && result.pruned_logs > 0
          ? `已保存设置，并顺带清理精简了 ${result.pruned_logs} 条历史旧请求报文。`
          : "已保存日志保留策略。",
      );
    },
  });

  const saveRenderPrefs = useMutation({
    mutationFn: (patch: {
      allow_external_media?: boolean;
      enable_html_render?: boolean;
      enable_iframe_sandbox?: boolean;
      iframe_render_depth?: number;
    }) => api.putPreferences(patch),
    onSuccess: (result) => {
      queryClient.setQueryData(["settings", "preferences"], result);
      setRenderNotice("已保存内容渲染与安全偏好。");
    },
  });

  const parsedSummaryMaxTokens =
    summaryMaxTokensInput.trim() === "" ? null : Number(summaryMaxTokensInput);
  const summaryMaxTokensValid =
    parsedSummaryMaxTokens === null
    || (Number.isInteger(parsedSummaryMaxTokens) && parsedSummaryMaxTokens >= 128 && parsedSummaryMaxTokens <= 32768);
  const parsedSummaryTemp =
    summaryTempInput.trim() === "" ? null : Number(summaryTempInput);
  const summaryTempValid =
    parsedSummaryTemp === null
    || (Number.isFinite(parsedSummaryTemp) && parsedSummaryTemp >= 0 && parsedSummaryTemp <= 2);
  const parsedAutoRetryLimit = Number(autoRetryLimitInput);
  const autoRetryLimitValid =
    autoRetryLimitInput.trim() !== ""
    && Number.isInteger(parsedAutoRetryLimit)
    && parsedAutoRetryLimit >= 0
    && parsedAutoRetryLimit <= 10;
  const parsedChunkTurns = Number(chunkTurnsInput);
  const chunkTurnsValid = Number.isInteger(parsedChunkTurns) && parsedChunkTurns >= 1 && parsedChunkTurns <= 200;
  const parsedContextChunks = Number(contextChunksInput);
  const contextChunksValid =
    contextChunksInput.trim() !== ""
    && Number.isInteger(parsedContextChunks)
    && parsedContextChunks >= 0
    && parsedContextChunks <= 20;
  const parsedActiveChunks = Number(activeChunksInput);
  const activeChunksValid = Number.isInteger(parsedActiveChunks) && parsedActiveChunks >= 1 && parsedActiveChunks <= 50;
  const parsedMemoryBudget = Number(memoryBudgetInput);
  const memoryBudgetValid =
    memoryBudgetInput.trim() !== ""
    && Number.isInteger(parsedMemoryBudget)
    && parsedMemoryBudget >= 0
    && parsedMemoryBudget <= 50000;
  const parsedAutoTurns = Number(autoTurnsInput);
  const autoTurnsValid = Number.isInteger(parsedAutoTurns) && parsedAutoTurns >= 1 && parsedAutoTurns <= 500;
  const parsedAutoRatio = autoRatioInput.trim() === "" ? null : Number(autoRatioInput) / 100;
  const autoRatioValid =
    parsedAutoRatio === null
    || (Number.isFinite(parsedAutoRatio) && parsedAutoRatio >= 0.2 && parsedAutoRatio <= 0.95);
  const parsedKeepTurns = Number(keepTurnsInput);
  const keepTurnsValid = Number.isInteger(parsedKeepTurns) && parsedKeepTurns >= 1 && parsedKeepTurns <= 10000;
  const parsedInjectDepth = Number(injectDepthInput);
  const injectDepthValid =
    injectDepthInput.trim() !== ""
    && Number.isInteger(parsedInjectDepth)
    && parsedInjectDepth >= 0
    && parsedInjectDepth <= 999;
  const summaryValid =
    summaryMaxTokensValid
    && summaryTempValid
    && autoRetryLimitValid
    && chunkTurnsValid
    && contextChunksValid
    && activeChunksValid
    && memoryBudgetValid
    && autoTurnsValid
    && autoRatioValid
    && keepTurnsValid
    && injectDepthValid;
  const summaryDirty =
    prefs.data !== undefined
    && (
      (summaryProviderId.trim() || null) !== (prefs.data.summary_provider_id ?? null)
      || (summaryModel.trim() || null) !== (prefs.data.summary_model ?? null)
      || summaryPrompt !== (prefs.data.summary_prompt ?? "")
      || parsedSummaryMaxTokens !== (prefs.data.summary_max_tokens ?? null)
      || parsedSummaryTemp !== (prefs.data.summary_temperature ?? null)
      || summaryMode !== (prefs.data.summary_mode ?? "rolling")
      || summaryProtocol !== (prefs.data.summary_protocol ?? "tool")
      || parsedAutoRetryLimit !== (prefs.data.summary_auto_retry_limit ?? 3)
      || parsedChunkTurns !== (prefs.data.summary_chunk_turns ?? 8)
      || parsedContextChunks !== (prefs.data.summary_context_chunks ?? 2)
      || parsedActiveChunks !== (prefs.data.summary_active_chunks ?? 4)
      || autoArchive !== Boolean(prefs.data.summary_auto_archive)
      || parsedMemoryBudget !== (prefs.data.summary_memory_token_budget ?? 2000)
      || autoSummarize !== Boolean(prefs.data.auto_summarize)
      || parsedAutoTurns !== (prefs.data.auto_summarize_turns ?? 8)
      || (parsedAutoRatio === null
        ? prefs.data.auto_summarize_token_ratio != null
        : prefs.data.auto_summarize_token_ratio == null
          || Math.round(parsedAutoRatio * 100) !== Math.round(prefs.data.auto_summarize_token_ratio * 100))
      || parsedKeepTurns !== (prefs.data.summary_keep_turns ?? 6)
      || injectPosition !== (prefs.data.summary_inject_position ?? "history_top")
      || parsedInjectDepth !== (prefs.data.summary_inject_depth ?? 4)
      || injectRole !== (prefs.data.summary_inject_role ?? "system")
      || injectTemplate !== (prefs.data.summary_inject_template ?? "")
      || scanLorebooks !== Boolean(prefs.data.summary_scan_lorebooks)
    );

  const saveSummaryPrefs = useMutation({
    mutationFn: () =>
      api.putPreferences({
        summary_provider_id: summaryProviderId.trim() || null,
        summary_model: summaryModel.trim() || null,
        summary_prompt: summaryPrompt,
        summary_max_tokens: parsedSummaryMaxTokens,
        summary_temperature: parsedSummaryTemp,
        summary_mode: summaryMode,
        summary_protocol: summaryProtocol,
        summary_auto_retry_limit: parsedAutoRetryLimit,
        summary_chunk_turns: parsedChunkTurns,
        summary_context_chunks: parsedContextChunks,
        summary_active_chunks: parsedActiveChunks,
        summary_auto_archive: autoArchive,
        summary_memory_token_budget: parsedMemoryBudget,
        auto_summarize: autoSummarize,
        auto_summarize_turns: parsedAutoTurns,
        auto_summarize_token_ratio: parsedAutoRatio,
        summary_keep_turns: parsedKeepTurns,
        summary_inject_position: injectPosition,
        summary_inject_depth: parsedInjectDepth,
        summary_inject_role: injectRole,
        summary_inject_template: injectTemplate,
        summary_scan_lorebooks: scanLorebooks,
      }),
    onSuccess: (result) => {
      queryClient.setQueryData(["settings", "preferences"], result);
      setSummaryNotice("已保存全局默认摘要配置。");
    },
  });

  const selectedSummaryProvider = enabledProviders.find((p) => p.id === summaryProviderId);

  const macroDirty = macroDraft.dirty;

  return (
    <section className="page">
      <header className="page-header">
        <div className="page-heading">
          <h1 className="page-title">系统设置</h1>
          <p className="page-description">
            管理提示音、安全渲染、全局宏与备份策略。角色与世界观请在<Link className="text-link" to="/characters">资料库</Link>维护。
          </p>
        </div>
      </header>

      {macros.error && <p className="error-banner notice">设置加载失败：{macros.error.message}</p>}
      {macroDraft.restored && <p className="warning-banner notice">已恢复浏览器中的未保存草稿。</p>}
      {macroDraft.storageError && <p className="error-banner notice">{macroDraft.storageError}</p>}

      <div className="settings-shell">
        <nav className="settings-nav" aria-label="设置分类">
          {SETTINGS_NAV.map(({ id, label, desc, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={section === id ? "page" : undefined}
              className={`settings-nav-item ${section === id ? "is-active" : ""}`}
              title={desc}
              onClick={() => setSection(id)}
            >
              <Icon size={17} strokeWidth={1.75} className="shrink-0" />
              <span className="settings-nav-title">
                {label}
                {id === "macros" && macroDirty && <span className="workbench-dot" role="img" aria-label="有未保存草稿" title="有未保存草稿" />}
              </span>
            </button>
          ))}
          <div className="settings-nav-divider" />
          <Link to="/providers" className="settings-nav-item" title="API 端点与模型列表">
            <Plug size={17} strokeWidth={1.75} className="shrink-0" />
            <span className="settings-nav-title">模型供应商</span>
          </Link>
        </nav>

        <div className="settings-content">
          {section === "sound" && <SoundSettingsCard />}

          {section === "summary" && (
            <form
              className="settings-card"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                if (!saveSummaryPrefs.isPending && summaryValid && summaryDirty) {
                  saveSummaryPrefs.mutate();
                }
              }}
            >
              <header className="settings-heading">
                <h2>摘要默认配置 <span className="badge">所有会话默认继承</span></h2>
                <p>
                  配置历史压缩摘要的全局默认模型、提示词与生成参数。留空项将沿用各会话自身模型或内置「剧情 / 角色扮演」模板；任意会话仍可在聊天页右侧「窗口与摘要」中单独覆盖。
                </p>
              </header>

              <section className="settings-group">
              <h3 className="settings-group-title">模型与提示词</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="field">
                  <label htmlFor={`${idPrefix}-global-sum-provider`}>默认摘要供应商</label>
                  <Select
                    id={`${idPrefix}-global-sum-provider`}
                    label="全局摘要供应商"
                    value={summaryProviderId}
                    disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                    onChange={(value) => {
                      setSummaryNotice("");
                      setSummaryProviderId(value);
                      if (!value) {
                        setSummaryModel("");
                        return;
                      }
                      const found = enabledProviders.find((item) => item.id === value);
                      setSummaryModel(found?.default_model || found?.models?.[0] || "");
                    }}
                    options={[
                      { value: "", label: "沿用各会话自身供应商" },
                      ...enabledProviders.map((item) => ({ value: item.id, label: item.name })),
                    ]}
                  />
                </div>
                <div className="field">
                  <label htmlFor={`${idPrefix}-global-sum-model`}>默认摘要模型</label>
                  <Select
                    id={`${idPrefix}-global-sum-model`}
                    label="全局摘要模型"
                    value={summaryModel}
                    disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                    allowCustom
                    onChange={(value) => {
                      setSummaryNotice("");
                      setSummaryModel(value);
                    }}
                    options={[
                      {
                        value: "",
                        label: selectedSummaryProvider
                          ? `使用该供应商默认模型（${selectedSummaryProvider.default_model || selectedSummaryProvider.models?.[0] || "未设"}）`
                          : "沿用各会话自身模型",
                      },
                      ...(selectedSummaryProvider?.models ?? []).map((m) => ({ value: m, label: m })),
                    ]}
                  />
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="field">
                  <label htmlFor={`${idPrefix}-global-sum-tokens`}>默认输出上限（128–32768）</label>
                  <input
                    id={`${idPrefix}-global-sum-tokens`}
                    name="summary_max_tokens"
                    type="number"
                    min={128}
                    max={32768}
                    step={64}
                    placeholder="沿用模型默认"
                    aria-invalid={!summaryMaxTokensValid}
                    value={summaryMaxTokensInput}
                    disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                    onChange={(event) => {
                      setSummaryNotice("");
                      setSummaryMaxTokensInput(event.target.value);
                    }}
                  />
                </div>
                <div className="field">
                  <label htmlFor={`${idPrefix}-global-sum-temp`}>默认温度（0–2）</label>
                  <input
                    id={`${idPrefix}-global-sum-temp`}
                    name="summary_temperature"
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    placeholder="沿用模型默认"
                    aria-invalid={!summaryTempValid}
                    value={summaryTempInput}
                    disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                    onChange={(event) => {
                      setSummaryNotice("");
                      setSummaryTempInput(event.target.value);
                    }}
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor={`${idPrefix}-global-sum-prompt`}>默认摘要系统提示词</label>
                <small id={`${idPrefix}-global-sum-prompt-hint`}>
                  留空则使用内置「剧情 / 角色扮演」模板；也可点击下方按钮快速套用后再微调。
                </small>
                <div className="flex flex-wrap gap-1.5">
                  {SUMMARY_TEMPLATE_META.map((tpl) => (
                    <button
                      key={tpl.key}
                      type="button"
                      className="btn btn-sm"
                      disabled={saveSummaryPrefs.isPending}
                      title={tpl.description}
                      onClick={() => {
                        setSummaryNotice("");
                        setSummaryPrompt(summaryTemplates[tpl.key] ?? FALLBACK_SUMMARY_TEMPLATES[tpl.key]);
                      }}
                    >
                      套用：{tpl.label}
                    </button>
                  ))}
                  {summaryPrompt.trim() && (
                    <button
                      type="button"
                      className="btn subtle btn-sm"
                      disabled={saveSummaryPrefs.isPending}
                      onClick={() => {
                        setSummaryNotice("");
                        setSummaryPrompt("");
                      }}
                    >
                      恢复内置默认
                    </button>
                  )}
                </div>
                <textarea
                  id={`${idPrefix}-global-sum-prompt`}
                  name="summary_prompt"
                  rows={5}
                  aria-describedby={`${idPrefix}-global-sum-prompt-hint`}
                  placeholder={summaryTemplates.story ?? FALLBACK_SUMMARY_TEMPLATES.story}
                  value={summaryPrompt}
                  disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                  onChange={(event) => {
                    setSummaryNotice("");
                    setSummaryPrompt(event.target.value);
                  }}
                />
              </div>
              </section>

              <section className="settings-group">
                <h3 className="settings-group-title">分层小总结与记忆世界书</h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-sum-mode`}>默认摘要模式</label>
                    <Select
                      id={`${idPrefix}-global-sum-mode`}
                      label="默认摘要模式"
                      value={summaryMode}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                      onChange={(val) => {
                        setSummaryNotice("");
                        setSummaryMode(val as SummaryMode);
                      }}
                      options={SUMMARY_MODE_OPTIONS}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-sum-protocol`}>默认摘要调用协议</label>
                    <Select
                      id={`${idPrefix}-global-sum-protocol`}
                      label="默认摘要调用协议"
                      value={summaryProtocol}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                      onChange={(val) => {
                        setSummaryNotice("");
                        setSummaryProtocol(val as SummaryProtocol);
                      }}
                      options={SUMMARY_PROTOCOL_OPTIONS}
                    />
                  </div>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-chunk-turns`}>默认每片轮数（1–200）</label>
                    <input
                      id={`${idPrefix}-global-chunk-turns`}
                      type="number"
                      min={1}
                      max={200}
                      step={1}
                      aria-invalid={!chunkTurnsValid}
                      value={chunkTurnsInput}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                      onChange={(event) => {
                        setSummaryNotice("");
                        setChunkTurnsInput(event.target.value);
                      }}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-context-chunks`}>提交紧邻参考卡片张数（0–20）</label>
                    <input
                      id={`${idPrefix}-global-context-chunks`}
                      type="number"
                      min={0}
                      max={20}
                      step={1}
                      aria-invalid={!contextChunksValid}
                      value={contextChunksInput}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                      onChange={(event) => {
                        setSummaryNotice("");
                        setContextChunksInput(event.target.value);
                      }}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-active-chunks`}>默认活跃卡片上限（1–50）</label>
                    <input
                      id={`${idPrefix}-global-active-chunks`}
                      type="number"
                      min={1}
                      max={50}
                      step={1}
                      aria-invalid={!activeChunksValid}
                      value={activeChunksInput}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                      onChange={(event) => {
                        setSummaryNotice("");
                        setActiveChunksInput(event.target.value);
                      }}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-memory-budget`}>记忆世界书预算（tokens）</label>
                    <input
                      id={`${idPrefix}-global-memory-budget`}
                      type="number"
                      min={0}
                      max={50000}
                      step={100}
                      aria-invalid={!memoryBudgetValid}
                      value={memoryBudgetInput}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                      onChange={(event) => {
                        setSummaryNotice("");
                        setMemoryBudgetInput(event.target.value);
                      }}
                    />
                  </div>
                </div>
                <p className="form-note">
                  分层模式下，生成下一张阶段小总结卡片时会提交「主线大纲 + 最近 N 张紧邻卡片（只读参考）+ 新切片原文」；设为 0 表示不附带前序卡片。
                </p>
                <label className="setting-toggle-row">
                  <span>
                    <strong>活跃卡片超限时自动归档到记忆世界书与主线大纲</strong>
                    <small>关闭时（推荐默认）在卡片上手动预览并确认入库；开启后，活跃卡片超过上限时自动将最旧卡片按 1:1 沉淀入专属记忆世界书并折入主线大纲。</small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="ui-switch"
                    checked={autoArchive}
                    disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                    onChange={(event) => {
                      setSummaryNotice("");
                      setAutoArchive(event.target.checked);
                    }}
                  />
                </label>
              </section>

              <section className="settings-group">
                <h3 className="settings-group-title">自动后台摘要</h3>
                <label className="setting-toggle-row">
                  <span>
                    <strong>默认开启自动后台摘要（非阻塞）</strong>
                    <small>达到下方新增轮数或上下文占比阈值后，在每轮回复完成时于后台静默总结，不阻塞继续聊天。</small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="ui-switch"
                    checked={autoSummarize}
                    disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                    onChange={(event) => {
                      setSummaryNotice("");
                      setAutoSummarize(event.target.checked);
                    }}
                  />
                </label>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-keep-turns`}>默认保留最近原文轮数</label>
                    <input
                      id={`${idPrefix}-global-keep-turns`}
                      type="number"
                      min={1}
                      max={10000}
                      step={1}
                      aria-invalid={!keepTurnsValid}
                      value={keepTurnsInput}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                      onChange={(event) => {
                        setSummaryNotice("");
                        setKeepTurnsInput(event.target.value);
                      }}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-auto-turns`}>每新增轮数触发（1–500）</label>
                    <input
                      id={`${idPrefix}-global-auto-turns`}
                      type="number"
                      min={1}
                      max={500}
                      step={1}
                      aria-invalid={!autoTurnsValid}
                      value={autoTurnsInput}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                      onChange={(event) => {
                        setSummaryNotice("");
                        setAutoTurnsInput(event.target.value);
                      }}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-auto-ratio`}>上下文占比触发（%，20–95）</label>
                    <input
                      id={`${idPrefix}-global-auto-ratio`}
                      type="number"
                      min={20}
                      max={95}
                      step={5}
                      placeholder="留空禁用"
                      aria-invalid={!autoRatioValid}
                      value={autoRatioInput}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                      onChange={(event) => {
                        setSummaryNotice("");
                        setAutoRatioInput(event.target.value);
                      }}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-auto-retry`}>失败自动重试次数（0–10）</label>
                    <input
                      id={`${idPrefix}-global-auto-retry`}
                      type="number"
                      min={0}
                      max={10}
                      step={1}
                      aria-invalid={!autoRetryLimitValid}
                      value={autoRetryLimitInput}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                      onChange={(event) => {
                        setSummaryNotice("");
                        setAutoRetryLimitInput(event.target.value);
                      }}
                    />
                  </div>
                </div>
                <p className="form-note">
                  每次发送新消息时，若存在生成失败的 L1 阶段小总结（或已超出切片轮数尚未生成），将在后台自动重新生成，最多连续重试设定次数（默认 3 次，设为 0 禁用自动重试）。
                </p>
              </section>

              <section className="settings-group">
                <h3 className="settings-group-title">注入方式与世界书联动</h3>
                <div className="grid gap-4 sm:grid-cols-3">
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-inj-pos`}>默认注入位置</label>
                    <Select
                      id={`${idPrefix}-global-inj-pos`}
                      label="默认摘要注入位置"
                      value={injectPosition}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                      onChange={(val) => {
                        setSummaryNotice("");
                        setInjectPosition(val as SummaryInjectPosition);
                      }}
                      options={SUMMARY_INJECT_POSITION_OPTIONS}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-inj-role`}>默认注入角色</label>
                    <Select
                      id={`${idPrefix}-global-inj-role`}
                      label="默认摘要注入角色"
                      value={injectRole}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                      onChange={(val) => {
                        setSummaryNotice("");
                        setInjectRole(val as SummaryInjectRole);
                      }}
                      options={SUMMARY_INJECT_ROLE_OPTIONS}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-global-inj-depth`}>默认深度 @D（0–999）</label>
                    <input
                      id={`${idPrefix}-global-inj-depth`}
                      type="number"
                      min={0}
                      max={999}
                      step={1}
                      aria-invalid={!injectDepthValid}
                      value={injectDepthInput}
                      disabled={saveSummaryPrefs.isPending || prefs.isLoading || injectPosition !== "depth"}
                      onChange={(event) => {
                        setSummaryNotice("");
                        setInjectDepthInput(event.target.value);
                      }}
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor={`${idPrefix}-global-inj-tpl`}>默认注入包装模板（支持 <code>{"{{summary}}"}</code>）</label>
                  <textarea
                    id={`${idPrefix}-global-inj-tpl`}
                    rows={2}
                    placeholder={DEFAULT_SUMMARY_INJECT_TEMPLATE}
                    value={injectTemplate}
                    disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                    onChange={(event) => {
                      setSummaryNotice("");
                      setInjectTemplate(event.target.value);
                    }}
                  />
                </div>
                <label className="setting-toggle-row">
                  <span>
                    <strong>允许摘要参与世界书关键词扫描</strong>
                    <small>开启后，被压缩进摘要的人物名、地名与伏笔关键词也能持续激活对应绿灯世界书条目。</small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="ui-switch"
                    checked={scanLorebooks}
                    disabled={saveSummaryPrefs.isPending || prefs.isLoading}
                    onChange={(event) => {
                      setSummaryNotice("");
                      setScanLorebooks(event.target.checked);
                    }}
                  />
                </label>
              </section>

              {!summaryValid && (
                <p className="error-banner" role="alert">
                  请检查输入范围：输出上限 128–32768、温度 0–2、每片轮数 1–200、参考卡片张数 0–20、活跃上限 1–50、记忆预算 0–50000、自动重试次数 0–10、保留轮数 1–10000、新增轮数 1–500、上下文占比 20–95、深度 0–999。
                </p>
              )}
              {saveSummaryPrefs.error && (
                <p className="error-banner" role="alert">{saveSummaryPrefs.error.message}</p>
              )}
              <div className="settings-savebar">
                <button
                  type="submit"
                  className="btn primary"
                  disabled={saveSummaryPrefs.isPending || prefs.isLoading || !summaryValid || !summaryDirty}
                >
                  {saveSummaryPrefs.isPending ? "保存中…" : "保存摘要默认配置"}
                </button>
                {summaryNotice ? (
                  <span className="saved-note" role="status">{summaryNotice}</span>
                ) : summaryDirty ? (
                  <span>有未保存的修改</span>
                ) : null}
              </div>
            </form>
          )}

          {section === "render" && (
            <div className="settings-card">
              <header className="settings-heading">
                <h2>内容渲染与安全</h2>
                <p>
                  控制 AI 回复与状态栏美化正则的 HTML 渲染级别。L1 级纯 HTML/CSS 通过 DOMPurify 清洗并限制在单条消息作用域内；L2 级含脚本的交互卡片运行在无 <code>allow-same-origin</code> 的独立沙盒 iframe 中，无法访问宿主数据与接口。
                </p>
              </header>

              <div className="settings-rows">
                <label className="setting-toggle-row">
                  <span>
                    <strong>启用安全 HTML / CSS 状态栏渲染（L1）</strong>
                    <small>支持角色卡与酒馆正则生成的表格、状态栏与美化卡片；关闭后回退为纯 Markdown。</small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="ui-switch"
                    checked={prefs.data?.enable_html_render ?? true}
                    disabled={saveRenderPrefs.isPending || prefs.isLoading}
                    onChange={(e) => {
                      setRenderNotice("");
                      saveRenderPrefs.mutate({ enable_html_render: e.target.checked });
                    }}
                  />
                </label>
                <label className="setting-toggle-row">
                  <span>
                    <strong>启用交互式 HTML 沙盒 iframe（L2）</strong>
                    <small>自动隔离含 <code>&lt;script&gt;</code> 或完整 <code>&lt;html&gt;</code> 的前端美化卡片，通过安全消息通道自适应高度。</small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="ui-switch"
                    checked={prefs.data?.enable_iframe_sandbox ?? true}
                    disabled={saveRenderPrefs.isPending || prefs.isLoading || !(prefs.data?.enable_html_render ?? true)}
                    onChange={(e) => {
                      setRenderNotice("");
                      saveRenderPrefs.mutate({ enable_iframe_sandbox: e.target.checked });
                    }}
                  />
                </label>
                <label className="setting-toggle-row">
                  <span>
                    <strong>允许加载外部图片与音视频链接</strong>
                    <small>默认关闭以防外链追踪；开启后将正常渲染 Markdown 与 HTML 中的远程图片。</small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="ui-switch"
                    checked={prefs.data?.allow_external_media ?? false}
                    disabled={saveRenderPrefs.isPending || prefs.isLoading}
                    onChange={(e) => {
                      setRenderNotice("");
                      saveRenderPrefs.mutate({ allow_external_media: e.target.checked });
                    }}
                  />
                </label>
              </div>

              <div className="settings-group">
                <div className="field max-w-md">
                  <label htmlFor={`${idPrefix}-iframe-depth`}>默认自动挂载交互沙盒的最近楼层数（0–50）</label>
                  <div className="flex gap-2">
                    <input
                      id={`${idPrefix}-iframe-depth`}
                      type="number"
                      min={0}
                      max={50}
                      step={1}
                      aria-describedby={`${idPrefix}-iframe-depth-hint`}
                      value={iframeDepthInput}
                      disabled={saveRenderPrefs.isPending || prefs.isLoading}
                      onChange={(e) => {
                        setIframeDepthInput(e.target.value);
                        setRenderNotice("");
                      }}
                    />
                    <button
                      type="button"
                      className="btn shrink-0"
                      disabled={
                        saveRenderPrefs.isPending ||
                        !Number.isInteger(Number(iframeDepthInput)) ||
                        Number(iframeDepthInput) < 0 ||
                        Number(iframeDepthInput) > 50 ||
                        Number(iframeDepthInput) === (prefs.data?.iframe_render_depth ?? 4)
                      }
                      onClick={() => saveRenderPrefs.mutate({ iframe_render_depth: Number(iframeDepthInput) })}
                    >
                      保存深度
                    </button>
                  </div>
                  <small id={`${idPrefix}-iframe-depth-hint`}>超出该深度的较早楼层显示轻量占位卡片，点击即可按需激活。</small>
                </div>
                {saveRenderPrefs.error && <p className="error-banner">{saveRenderPrefs.error.message}</p>}
                {renderNotice && <p className="saved-note" role="status">{renderNotice}</p>}
              </div>
            </div>
          )}

          {section === "macros" && (
            <div className="settings-card">
              <header className="settings-heading">
                <h2>全局宏 {rows.length > 0 && <span className="count">{rows.length}</span>}</h2>
                <p>创建对话时，宏会取值并冻结。优先级：内置 → 预设宏 → 全局宏 → 预设变量。</p>
              </header>

              <div className="settings-group">
                {rows.length === 0 ? (
                  <p className="form-note">还没有全局宏。</p>
                ) : (
                  <ul className="macro-rows">
                    {rows.map((row, index) => (
                      <li key={index}>
                        <input
                          className="ui-input"
                          placeholder="宏名（不含花括号）"
                          aria-label={`宏 ${index + 1} 的名称`}
                          value={row.key}
                          onChange={(event) =>
                            setRows((current) =>
                              current.map((item, position) =>
                                position === index ? { ...item, key: event.target.value } : item,
                              ),
                            )
                          }
                        />
                        <input
                          className="ui-input"
                          placeholder="值"
                          aria-label={`宏 ${index + 1} 的值`}
                          value={row.value}
                          onChange={(event) =>
                            setRows((current) =>
                              current.map((item, position) =>
                                position === index ? { ...item, value: event.target.value } : item,
                              ),
                            )
                          }
                        />
                        <button
                          type="button"
                          aria-label={`删除宏 ${row.key || index + 1}`}
                          onClick={() =>
                            setRows((current) => current.filter((_item, position) => position !== index))
                          }
                          className="btn subtle btn-sm is-destructive"
                        >
                          删除
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div>
                  <button
                    type="button"
                    onClick={() => setRows((current) => [...current, { key: "", value: "" }])}
                    className="btn btn-sm"
                  >
                    <Plus size={15} />添加一行
                  </button>
                </div>
                <p className="form-note">
                  常见需要填的：<code>current_chapter_file</code>、<code>target_length</code>、
                  <code>conversation_id</code>、<code>perspective_rules</code>、<code>ipc_pipe_name</code>
                  （常见写作类预设会用到这些变量）。
                </p>
              </div>

              <div className="settings-savebar">
                <button
                  type="button"
                  onClick={() => save.mutate(structuredClone(rows))}
                  disabled={save.isPending || !macros.data || !macroDirty}
                  className="btn primary"
                >
                  {save.isPending ? "保存中…" : "保存全局宏"}
                </button>
                {save.error ? <span className="text-ui-danger">{String(save.error)}</span> : null}
                {macroDirty ? (
                  <>
                    <span>{macroDraft.storageError ? "草稿尚未持久保存，请勿关闭页面。" : "有未保存的修改，草稿已保留在本机，保存后用于之后创建的对话。"}</span>
                    <button type="button" className="text-button" onClick={() => setConfirmDiscard(true)}>
                      放弃草稿
                    </button>
                  </>
                ) : save.isSuccess ? (
                  <span className="saved-note">已保存</span>
                ) : null}
              </div>
            </div>
          )}

          {section === "logs" && (
            <div className="settings-card">
              <header className="settings-heading">
                <h2>请求日志与存储</h2>
                <p>
                  控制每条对话在「请求检查」中保留多少轮完整的发送报文（<code>request_json</code>，默认 20 轮）。超出轮数的较早记录仍保留耗时、状态与 Token 统计，但会自动释放庞大的报文文本以防数据库膨胀（设为 <code>0</code> 则不保留历史完整报文）。
                </p>
              </header>
              <div className="settings-group">
                <div className="field max-w-md">
                  <label htmlFor={`${idPrefix}-log-retention`}>每条会话保留最近完整报文轮数（0–5000）</label>
                  <div className="flex gap-2">
                    <input
                      id={`${idPrefix}-log-retention`}
                      type="number"
                      min={0}
                      max={5000}
                      step={1}
                      aria-label="保留最近完整报文轮数"
                      value={retentionInput}
                      disabled={savePrefs.isPending || prefs.isLoading}
                      onChange={(event) => {
                        setRetentionInput(event.target.value);
                        setPrefsNotice("");
                      }}
                    />
                    <button
                      type="button"
                      className="btn primary shrink-0"
                      disabled={savePrefs.isPending || !retentionValid || !retentionDirty}
                      onClick={() => {
                        if (retentionValid) savePrefs.mutate(parsedRetention);
                      }}
                    >
                      {savePrefs.isPending ? "应用中…" : "保存并清理旧报文"}
                    </button>
                  </div>
                </div>
                {!retentionValid && <p className="error-banner">请输入 0 到 5000 之间的整数。</p>}
                {savePrefs.error && <p className="error-banner">{savePrefs.error.message}</p>}
                {prefsNotice && <p className="saved-note" role="status">{prefsNotice}</p>}
              </div>
            </div>
          )}

          {section === "backup" && (
            <div className="settings-card">
              <header className="settings-heading">
                <h2>数据备份与运行状态</h2>
                <p>
                  使用 SQLite 在线事务快照（<code>.backup()</code>）打包完整数据库与所有角色头像图片为单个 <code>.zip</code> 归档，无需停服即可安全备份迁移。若需公网或 Docker 部署，建议通过环境变量 <code>APP_AUTH_PASSWORD</code> 开启访问密码保护。
                </p>
              </header>
              <div className="settings-group">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={downloadingBackup}
                    onClick={async () => {
                      setBackupError("");
                      setDownloadingBackup(true);
                      try {
                        const resp = await fetch("/api/backup/export");
                        if (!resp.ok) throw new Error(`导出失败 (HTTP ${resp.status})`);
                        const blob = await resp.blob();
                        const cd = resp.headers.get("content-disposition") || "";
                        const m = cd.match(/filename="([^"]+)"/i);
                        const filename = m?.[1] || `prismtale-backup-${new Date().toISOString().slice(0, 10)}.zip`;
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = filename;
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                      } catch (err) {
                        setBackupError(err instanceof Error ? err.message : String(err));
                      } finally {
                        setDownloadingBackup(false);
                      }
                    }}
                  >
                    <Download size={16} />
                    <span>{downloadingBackup ? "正在打包快照…" : "一键下载完整备份 (.zip)"}</span>
                  </button>
                  <button
                    type="button"
                    className="btn subtle"
                    disabled={backupInfo.isFetching}
                    onClick={() => void backupInfo.refetch()}
                  >
                    刷新统计
                  </button>
                </div>
                {(backupError || backupInfo.error) && (
                  <p className="error-banner">{backupError || backupInfo.error?.message}</p>
                )}
              </div>
              {backupInfo.data && (
                <>
                  <section className="settings-group" aria-label="数据统计">
                    <h3 className="settings-group-title">数据统计</h3>
                    <dl className="stat-list">
                      {[
                        ["会话", backupInfo.data.counts?.sessions ?? 0],
                        ["消息", backupInfo.data.counts?.messages ?? 0],
                        ["预设", backupInfo.data.counts?.presets ?? 0],
                        ["资料卡", backupInfo.data.counts?.characters ?? 0],
                        ["世界书", backupInfo.data.counts?.lorebooks ?? 0],
                        ["正则", backupInfo.data.counts?.regex_rules ?? 0],
                        ...((backupInfo.data.counts?.variables_sessions ?? 0) > 0
                          ? [["含变量会话", backupInfo.data.counts?.variables_sessions ?? 0] as const]
                          : []),
                        ["头像文件", backupInfo.data.avatar_files_count ?? 0],
                      ].map(([label, count]) => (
                        <div key={label}>
                          <dt>{label}</dt>
                          <dd>{Number(count).toLocaleString()}</dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                  <section className="settings-group" aria-label="运行状态">
                    <h3 className="settings-group-title">运行状态</h3>
                    <dl className="detail-list">
                      <div>
                        <dt>访问保护</dt>
                        <dd className={backupInfo.data.auth_enabled ? "text-ui-success" : ""}>
                          {backupInfo.data.auth_enabled ? "已开启密码登录" : "本地免密模式"}
                        </dd>
                      </div>
                      <div>
                        <dt>数据库大小</dt>
                        <dd>
                          {formatBytes(backupInfo.data.db_size_bytes)}
                          {backupInfo.data.wal_size_bytes ? `（另有 ${formatBytes(backupInfo.data.wal_size_bytes)} WAL）` : ""}
                        </dd>
                      </div>
                      <div>
                        <dt>数据结构版本</dt>
                        <dd>Schema v{backupInfo.data.schema_version}</dd>
                      </div>
                    </dl>
                  </section>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {confirmDiscard && (
        <Dialog title="放弃未保存草稿" onClose={() => setConfirmDiscard(false)}>
          <p className="form-note">确认放弃当前全局宏草稿并恢复为上次已保存的配置？</p>
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setConfirmDiscard(false)}>
              取消
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                macroDraft.discard();
                setConfirmDiscard(false);
              }}
            >
              放弃草稿
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
