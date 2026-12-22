import type { DragEndEvent } from "@dnd-kit/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, LoaderCircle, Pencil, Plus, SlidersHorizontal } from "lucide-react";
import { PresetNodeDialog } from "../components/PresetNodeDialog";
import { addPresetNode, movePresetFragment, movePresetBlock, normalizePresetStructure, removePresetNode, reorderPresetFragment, transferPresetLayer, type PresetNodeKind } from "../lib/presetStructure";
import { PresetWorkspace } from "../components/PresetWorkspace";
import { Dialog } from "../components/Dialog";
import { Select } from "../components/Select";
import { clearDraft, readDraft, sameDraft, writeDraft } from "../lib/drafts";
import { applyPostprocessRules, stripAssistantUiTags } from "../lib/messageContent";
import { VersionDiff } from "../components/VersionDiff";
import { api, presetsApi, type PreviewOut } from "../lib/api";
import type { Spec, SpecFragment, SpecLayer, SpecRule, SpecRuleScope, SpecTools } from "../lib/presetTypes";


export default function PresetEditor() {
  const { presetId = "" } = useParams<{ presetId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const detail = useQuery({
    queryKey: ["preset", presetId],
    queryFn: () => presetsApi.detail(presetId),
    enabled: Boolean(presetId),
  });
  const savedSpec = useMemo(() => detail.data
    ? normalizePresetStructure({ ...detail.data.spec, name: detail.data.name } as unknown as Spec)
    : null, [detail.data]);

  const [draft, setDraft] = useState<Spec | null>(null);
  const [revision, setRevision] = useState(0);
  const [previewDraft, setPreviewDraft] = useState<Spec | null>(null);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [applied, setApplied] = useState<Record<string, boolean>>({});
  const [seed, setSeed] = useState(42);
  const [previewGuidance, setPreviewGuidance] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const [tab, setTab] = useState<"stats" | "vars" | "tools" | "post">("tools");
  const [sample, setSample] = useState("示例回复：<status>隐藏内容</status>正文在这里。");
  const [macroInputs, setMacroInputs] = useState<Record<string, string>>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [adding, setAdding] = useState<{ kind: PresetNodeKind; target?: string } | null>(null);
  const fields = useQuery({ queryKey: ["preset-fields"], queryFn: presetsApi.fields, staleTime: Infinity });
  const [exportError, setExportError] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const effectiveDraft = useMemo(() => draft ? { ...draft, layers: draft.layers.map((layer) => ({
    ...layer, enabled: overrides[layer.id] ?? layer.enabled,
    fragments: layer.fragments.map((fragment) => ({ ...fragment, enabled: overrides[fragment.id] ?? fragment.enabled })),
  })) } : null, [draft, overrides]);
  const dirty = Boolean(savedSpec && effectiveDraft && !sameDraft(effectiveDraft, savedSpec));
  const nameValid = Boolean(draft?.name?.trim()) && (draft?.name?.trim().length ?? 0) <= 200;
  const latestDraft = useRef(effectiveDraft);
  latestDraft.current = effectiveDraft;

  useEffect(() => {
    if (effectiveDraft && detail.data) {
      const key = `app-preset-draft-${presetId}`;
      if (dirty) setDraftError(writeDraft(key, effectiveDraft));
      else clearDraft(key);
    }
  }, [effectiveDraft, dirty, detail.data, presetId]);

  useEffect(() => {
    if (detail.data) {
      let initial = structuredClone(savedSpec!);
      const stored = readDraft<Spec>(`app-preset-draft-${presetId}`);
      if (stored) {
        // Older drafts carried the source name even when the library copy had a new name.
        initial = normalizePresetStructure({ ...stored, name: stored.name === undefined || stored.name === detail.data.spec.name ? detail.data.name : stored.name }, savedSpec!);
        setRestored(true);
      } else setRestored(false);
      setDraft(initial);
      setRevision((value) => value + 1);
      setOverrides({});
    }
  }, [detail.data?.id, detail.data?.version]);

  useEffect(() => {
    const timer = setTimeout(() => setApplied(overrides), 150);
    return () => clearTimeout(timer);
  }, [overrides]);
  useEffect(() => {
    const timer = setTimeout(() => setPreviewDraft(draft), 250);
    return () => clearTimeout(timer);
  }, [draft, revision]);

  const preview = useQuery<PreviewOut>({
    queryKey: ["preview", presetId, seed, applied, previewGuidance, previewDraft],
    queryFn: () => presetsApi.previewSpec(previewDraft, { seed, overrides: applied, include_traces: true, preview_guidance: previewGuidance }),
    enabled: Boolean(previewDraft),
    placeholderData: (previous) => previous,
  });

  const patchFragment = (fragmentId: string, patch: Partial<SpecFragment>) => {
    if (!draft) return;
    setDraft({
      ...draft,
      layers: draft.layers.map((layer) => ({
        ...layer,
        fragments: layer.fragments.map((fragment) =>
          fragment.id === fragmentId ? { ...fragment, ...patch } : fragment,
        ),
      })),
    });
    setRevision((value) => value + 1);
  };

  const patchLayer = (layerId: string, patch: Partial<SpecLayer>) => {
    if (draft) setDraft({ ...draft, layers: draft.layers.map((layer) => layer.id === layerId ? {...layer, ...patch} : layer) });
  };

  const hints = useQuery({
    queryKey: ["macro-hints"],
    queryFn: () => api.getMacroHints(),
    staleTime: Infinity,
  });
  const hintMap = Object.fromEntries((hints.data?.items ?? []).map((item) => [item.name, item]));
  const globalMacros = useQuery({ queryKey: ["settings", "macros"], queryFn: api.getGlobalMacros });

  const save = useMutation({
    mutationFn: (snapshot: Spec) => presetsApi.saveVersion(presetId, { ...snapshot, name: snapshot.name?.trim() }, snapshot.name?.trim()),
    onSuccess: (created, snapshot) => {
      void queryClient.invalidateQueries({ queryKey: ["presets"] });
      void queryClient.invalidateQueries({ queryKey: ["preset-sync"] });
      if (!mounted.current) return;
      if (!sameDraft(latestDraft.current, snapshot)) {
        const error = writeDraft(`app-preset-draft-${created.id}`, latestDraft.current);
        if (error) { setDraftError(error); return; }
      }
      clearDraft(`app-preset-draft-${presetId}`);
      void queryClient.invalidateQueries({ queryKey: ["presets"] });
      navigate(`/presets/${created.id}`);
    },
  });

  const duplicate = useMutation({
    mutationFn: () => presetsApi.duplicate(presetId),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["presets"] });
      navigate(`/presets/${created.id}`);
    },
  });

  const exportSt = async () => {
    setExportError("");
    try {
    const data = await presetsApi.exportSt(presetId);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${detail.data?.name ?? "preset"}.st.json`;
    link.click();
    URL.revokeObjectURL(url);
    } catch (error) { setExportError(String(error)); }
  };

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id || !draft) return;
    setDraft(movePresetBlock(draft, String(active.id), String(over.id)));
    setRevision((value) => value + 1);
  };

  const toggle = (id: string, current: boolean) =>
    setOverrides((prev) => ({ ...prev, [id]: !current }));

  const tools: SpecTools = {
    mode: "off",
    choice: "auto",
    max_rounds: 2,
    ...(draft?.tools ?? {}),
    // a spec may carry {mode} only; the panel must not assume bindings exists
    bindings: draft?.tools?.bindings ?? [],
  };

  const patchTools = (patch: Partial<SpecTools>) => {
    if (!draft) return;
    setDraft({ ...draft, tools: { ...tools, ...patch } });
    setRevision((value) => value + 1);
  };


  const setSystemMode = (value: string) => {
    if (!draft) return;
    const next = { ...draft };
    if (value === "keep") delete next.system_mode;
    else next.system_mode = value;
    setDraft(next);
    setRevision((current) => current + 1);
  };


  if (detail.isLoading || (detail.data && !draft)) return <div className="page-state text-ui-dim" role="status"><LoaderCircle className="animate-spin" size={20} />加载预设…</div>;
  if (detail.error) return <div className="page-state"><p className="error-banner">{String(detail.error)}</p><Link className="btn" to="/presets"><ArrowLeft size={16} />返回预设库</Link></div>;
  if (!draft) return <div className="page-state text-ui-dim">这个预设没有内容。</div>;

  const counts = preview.data?.report.counts;
  const unknown = preview.data?.report.unknown ?? {};
  const warnings = preview.data?.warnings ?? [];
  const traces = preview.data?.traces ?? [];

  const blockCount = draft.layers.length;
  const layerCount = draft.layers.reduce((sum, layer) => sum + layer.fragments.length, 0);

  return (
    <section className="preset-editor">
      <header className="editor-header">
        <Link to="/presets" className="icon-button" title="返回预设库" aria-label="返回预设库"><ArrowLeft size={18} /></Link>
        <div className="editor-heading">
          <label className="preset-name-field">
            <span className="sr-only">预设名称</span>
            <input aria-label="预设名称" aria-invalid={!nameValid} aria-describedby={!nameValid ? "preset-name-error" : undefined}
              maxLength={200} placeholder="输入预设名称" value={draft.name ?? ""}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            <Pencil size={13} aria-hidden="true" />
          </label>
          <span className="badge shrink-0">v{detail.data?.version}</span>
          {dirty && <span className="badge badge-accent shrink-0">未保存</span>}
        </div>

        <div className="editor-actions">
          <button type="button" className="btn subtle btn-sm" onClick={() => setAdding({ kind: "block" })}><Plus size={14} /><span>新增块</span></button>
          <button type="button" className="btn subtle btn-sm" onClick={() => setAdding({ kind: "layer" })}><Plus size={14} /><span>新增层</span></button>
          <button type="button" className="btn subtle btn-sm" onClick={() => setSettingsOpen(true)}><SlidersHorizontal size={14} /><span>预设设置</span></button>

          <details className="dropdown">
            <summary className="btn subtle btn-sm" aria-label="更多预设操作">更多</summary>
            <div className="dropdown-menu">
              <button
                type="button"
                onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); setShowDiff((value) => !value); }}
              >
                {showDiff ? "收起对比" : "对比版本"}
              </button>
              <button
                type="button"
                onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); void exportSt(); }}
                disabled={dirty}
                title={dirty ? "请先保存新版本，再导出" : "导出已保存的版本"}
              >
                导出 ST
              </button>
              <button
                type="button"
                onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); duplicate.mutate(); }}
                disabled={duplicate.isPending || dirty}
                title={dirty ? "请先保存草稿，再复制" : "创建独立副本"}
              >
                {duplicate.isPending ? "复制中…" : "复制预设"}
              </button>
            </div>
          </details>

          <button
            type="button"
            onClick={() => { if (effectiveDraft && nameValid) save.mutate(structuredClone(effectiveDraft)); }}
            disabled={save.isPending || !dirty || !nameValid}
            className="btn primary btn-sm"
          >
            {save.isPending ? "保存中…" : dirty ? "保存新版本" : "已保存"}
          </button>
        </div>
      </header>
      {!nameValid && <p id="preset-name-error" className="editor-notice is-danger" role="alert">预设名称不能为空，且不能超过 200 个字符。</p>}
      {restored && dirty && <p className="editor-notice">已恢复本机草稿（包括上次保存期间继续编辑的内容）。</p>}
      {draftError && <p className="error-banner">{draftError}</p>}
      {discarding && <Dialog title="放弃未保存的修改" onClose={() => setDiscarding(false)}><p className="form-note">将恢复到当前已保存版本，草稿中的名称、开关、排序、内容与参数修改会被移除。</p><div className="dialog-actions"><button className="btn" onClick={() => setDiscarding(false)}>继续编辑</button><button className="btn danger" onClick={() => { setDraft(structuredClone(savedSpec!)); setOverrides({}); setDiscarding(false); }}>放弃修改</button></div></Dialog>}

      {showDiff ? (
        <Dialog title="对比预设版本" wide onClose={() => setShowDiff(false)}>
          <VersionDiff presetId={presetId} />
        </Dialog>
      ) : null}

      {save.error ? <p className="editor-notice is-danger" role="alert">{String(save.error)}</p> : null}
      {(duplicate.error || exportError) && <p className="error-banner">{duplicate.error?.message || exportError}</p>}
      {fields.error && <p className="error-banner">字段列表加载失败：{fields.error.message}<button className="text-button" onClick={() => void fields.refetch()}>重试</button></p>}

      {warnings.length > 0 ? (
        <div className="editor-notice is-warning">
          {warnings.join("；")}
        </div>
      ) : null}

      {Object.keys(unknown).length > 0 ? (
        <div className={`editor-notice ${draft.macro_mode === "strict" ? "is-danger" : "is-warning"}`}>
          未知宏 {Object.keys(unknown).length} 种：
          {Object.entries(unknown)
            .map(([raw, times]) => `${raw} ×${times}`)
            .join("  ")}
          <button className="text-button ml-3" onClick={() => { setTab("vars"); setSettingsOpen(true); }}>补全宏定义</button>
        </div>
      ) : null}

      {effectiveDraft && <PresetWorkspace spec={effectiveDraft} preview={preview.data} pending={preview.isFetching}
        stale={preview.isPlaceholderData || draft !== previewDraft || !sameDraft(overrides, applied) || Boolean(preview.error)} error={preview.error?.message} globals={globalMacros.data?.macros}
        previewGuidance={previewGuidance} onPreviewGuidanceChange={setPreviewGuidance}
        onPatchFragment={patchFragment} onPatchLayer={patchLayer} onToggle={toggle} onDragEnd={onDragEnd}
        fields={fields.data?.items ?? []}
        onRemove={(kind, id) => setDraft(removePresetNode(effectiveDraft, kind, id))}
        onMoveFragment={(id, direction) => setDraft(movePresetFragment(effectiveDraft, id, direction))}
        onReorderFragment={(fromId, toId) => setDraft(reorderPresetFragment(effectiveDraft, fromId, toId))}
        onAddLayer={(target) => setAdding({ kind: "layer", target })}
        onTransferLayer={(id, target) => setDraft(transferPresetLayer(effectiveDraft, id, target))}
        onSettings={(nextTab) => { setTab(nextTab); setSettingsOpen(true); }} />}

      <footer className="editor-statusbar" aria-label="预设状态栏">
        <div className="editor-statusbar-left">
          <span className={`editor-save-state ${dirty ? "is-dirty" : ""}`}>
            {dirty ? "草稿未保存（本机已暂存）" : "已保存版本"}
          </span>
          {dirty && (
            <button type="button" className="text-button" disabled={save.isPending} onClick={() => setDiscarding(true)}>
              放弃草稿
            </button>
          )}
          <span className="statusbar-sep" aria-hidden="true" />
          <span>{blockCount} 块 · {layerCount} 层</span>
          <span className="statusbar-sep hidden md:inline-block" aria-hidden="true" />
          <span className="hidden md:inline">
            {draft.protocol === "classic_chat" ? "经典多轮" : "工具上下文"} · {draft.stream === false ? "非流式" : "流式"} · 宏{draft.macro_mode === "strict" ? "严格" : "宽松"}
          </span>
          <span className="statusbar-sep hidden xl:inline-block" aria-hidden="true" />
          <span className="hidden xl:inline">
            温度 {String(draft.params?.temperature ?? "默认")} · 最大输出 {String(draft.params?.max_tokens ?? "默认")}
          </span>
          {draft.prefill?.enabled && draft.prefill?.text && <span className="hidden lg:inline badge">预填充</span>}
        </div>
        <div className="editor-statusbar-right">
          {preview.data && (
            <span className="hidden sm:inline" title="完整装配消息数与约计 Token 数">
              {preview.data.messages.length} 条消息 · 约 {(preview.data.approx_tokens ?? 0).toLocaleString()} tokens
            </span>
          )}
          <label className="editor-seed-inline" title="预览随机宏的固定种子（保存仅影响后续新对话）">
            <span>种子</span>
            <input
              type="number"
              aria-label="草稿预览种子"
              value={seed}
              onChange={(event) => setSeed(Number(event.target.value))}
            />
          </label>
        </div>
      </footer>

      {adding && effectiveDraft && <PresetNodeDialog kind={adding.kind} initialTarget={adding.target} spec={effectiveDraft} fields={fields.data?.items ?? []} onClose={() => setAdding(null)}
        onAdd={(name, field, target, frozen) => { setDraft(addPresetNode(effectiveDraft, adding.kind, name, field, target, fields.data?.items.find((item) => item.value === field)?.default_content ?? "", frozen)); setOverrides({}); setRevision((value) => value + 1); }} />}

      {settingsOpen && <Dialog title="预设设置" drawer onClose={() => setSettingsOpen(false)}>
        <aside className="preset-settings">
          <div className="segmented-tabs w-full" role="tablist" aria-label="预设设置分组">
            {(
              [
                ["stats", "统计"],
                ["vars", "变量"],
                ["tools", "参数与工具"],
                ["post", "后处理"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={`flex-1 ${tab === key ? "is-active" : ""}`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "stats" ? (
            <>
              <section className="form-section">
                <h3 className="form-section-title">装配结果</h3>
                <dl className="detail-list">
                  {([
                    ["emitted", "已装配的层"],
                    ["skipped", "已跳过的层"],
                    ["empty", "求值后为空的层"],
                  ] as const).map(([key, label]) => (
                    <div key={key}>
                      <dt>{label}</dt>
                      <dd>{counts?.[key] ?? 0}</dd>
                    </div>
                  ))}
                  <div>
                    <dt>发送的消息</dt>
                    <dd>{preview.data?.messages.length ?? 0}</dd>
                  </div>
                  <div>
                    <dt>宏求值次数</dt>
                    <dd>{traces.length}</dd>
                  </div>
                </dl>
              </section>

              <section className="form-section">
                <h3 className="form-section-title">宏计数</h3>
                {Object.keys(preview.data?.report.stats ?? {}).length === 0 ? (
                  <p className="form-note">这份草稿还没有用到宏。</p>
                ) : (
                  <dl className="detail-list">
                    {Object.entries(preview.data?.report.stats ?? {}).map(([key, value]) => (
                      <div key={key}>
                        <dt className="font-mono">{key}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </section>
            </>
          ) : null}

          {tab === "vars" ? (
            <>
              <section className="form-section">
                <h3 className="form-section-title">变量</h3>
                {Object.keys(draft.vars ?? {}).length === 0 ? (
                  <p className="form-note">没有变量（ST 预设本身不带 vars）。</p>
                ) : (
                  <dl className="detail-list">
                    {Object.entries(draft.vars ?? {}).map(([key, value]) => (
                      <div key={key}>
                        <dt className="font-mono">{key}</dt>
                        <dd className="font-mono">{value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </section>

              <section className="form-section">
                <h3 className="form-section-title">宏表（本预设）</h3>
                {Object.keys(draft.macros ?? {}).length === 0 ? (
                  <p className="form-note">宏表为空。</p>
                ) : (
                  <ul className="macro-rows">
                    {Object.entries(draft.macros ?? {}).map(([key, value]) => (
                      <li key={key}>
                        <code className="truncate" title={`{{${key}}}`}>{`{{${key}}}`}</code>
                        <input
                          aria-label={`本预设宏 ${key}`}
                          className="ui-input"
                          value={value}
                          onChange={(event) => {
                            setDraft({
                              ...draft,
                              macros: { ...(draft.macros ?? {}), [key]: event.target.value },
                            });
                            setRevision((current) => current + 1);
                          }}
                        />
                        <button
                          type="button"
                          className="btn subtle btn-sm is-destructive"
                          onClick={() => {
                            const next = { ...(draft.macros ?? {}) };
                            delete next[key];
                            setDraft({ ...draft, macros: next });
                            setRevision((current) => current + 1);
                          }}
                        >
                          删除
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="form-section">
                <h3 className="form-section-title">未知宏</h3>
                {Object.keys(unknown).length === 0 ? (
                  <p className="form-note">没有未识别的宏。</p>
                ) : (
                  <ul className="macro-rows">
                    {Object.entries(unknown).map(([raw, times]) => {
                      const name = raw.replace(/^\{\{|\}\}$/g, "").split("::")[0].trim();
                      const hint = hintMap[name];
                      return (
                        <li key={raw}>
                          <span className="flex min-w-0 items-baseline gap-1.5">
                            <code className="macro-unresolved truncate" title={raw}>{raw}</code>
                            <small className="shrink-0 text-ui-dim">×{times}</small>
                          </span>
                          <input
                            className="ui-input"
                            placeholder="填入值后加入宏表"
                            value={macroInputs[name] ?? ""}
                            onChange={(event) =>
                              setMacroInputs((current) => ({
                                ...current,
                                [name]: event.target.value,
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              setDraft({
                                ...draft,
                                macros: {
                                  ...(draft.macros ?? {}),
                                  [name]: macroInputs[name] ?? "",
                                },
                              });
                              setRevision((value) => value + 1);
                            }}
                          >
                            加入
                          </button>

                          {hint ? (
                            <p className="form-note col-span-full">
                              {hint.description}
                              {hint.example ? (
                                <>
                                  {" · 示例 "}
                                  <button
                                    type="button"
                                    className="text-link font-mono"
                                    onClick={() =>
                                      setMacroInputs((current) => ({
                                        ...current,
                                        [name]: hint.example ?? "",
                                      }))
                                    }
                                  >
                                    {hint.example}
                                  </button>
                                </>
                              ) : null}
                            </p>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </>
          ) : null}

          {tab === "tools" ? (
            <>
              <section className="form-section">
                <h3 className="form-section-title">对话协议与运行模式</h3>
                <label className="field">
                  对话协议
                  <Select
                    label="对话协议"
                    value={draft.protocol ?? "tool_context"}
                    onChange={(val) => {
                      setDraft({ ...draft, protocol: val as "tool_context" | "classic_chat" });
                      setRevision((c) => c + 1);
                    }}
                    options={[
                      { value: "classic_chat", label: "经典多轮（classic_chat · 推荐酒馆预设）", description: "原生 user/assistant 多轮历史 + @D 深度 + Assistant Prefill" },
                      { value: "tool_context", label: "工具上下文（tool_context）", description: "conversation_context + submit_reply 工具模式" },
                    ]}
                  />
                </label>
                {draft.protocol !== "classic_chat" && (
                  <div className="space-y-2">
                    <label className="field">
                      工具通道（tool_context）
                      <Select label="工具协议" value={tools.mode === "simulated" ? "simulated" : "native"} onChange={(mode) => patchTools({ mode })}
                        options={[{ value: "native", label: "原生工具（默认）" }, { value: "simulated", label: "文本工具协议" }]} />
                    </label>
                    <p className="form-note">OpenAI / Anthropic / Gemini 现已全部支持原生工具；也可手动切换文本工具协议。</p>
                  </div>
                )}
                <label className="field">
                  宏冻结策略
                  <Select
                    label="宏冻结策略"
                    value={draft.macro_mode ?? "lenient"}
                    onChange={(val) => {
                      setDraft({ ...draft, macro_mode: val as "lenient" | "strict" });
                      setRevision((c) => c + 1);
                    }}
                    options={[
                      { value: "lenient", label: "宽松模式（默认 · 未知宏提示并原样保留）" },
                      { value: "strict", label: "严格模式（未定义宏阻断会话创建）" },
                    ]}
                  />
                </label>
                <div className="space-y-2">
                  <label className="field">
                    系统消息
                    <Select label="系统消息" value={draft.system_mode ?? "keep"} onChange={setSystemMode}
                      options={[{ value: "keep", label: "保持分散（默认）" }, { value: "merge", label: "合并成一条" }]} />
                  </label>
                  <p className="form-note">保持分散会保留各层的位置；合并仅在上下文层的同一侧进行，始终保留上下文插入位置。</p>
                </div>
                <label className="setting-toggle-row">
                  <span>
                    <strong>默认开启流式输出</strong>
                    <small>关闭可适配非流式代理或反代</small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="ui-switch"
                    aria-label="默认开启流式输出（关闭可适配非流式代理或反代）"
                    checked={draft.stream !== false}
                    onChange={(event) => {
                      setDraft({ ...draft, stream: event.target.checked });
                      setRevision((c) => c + 1);
                    }}
                  />
                </label>
              </section>

              <section className="form-section">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="form-section-title">助手预填充（Assistant Prefill）</h3>
                  <label className="flex shrink-0 cursor-pointer items-center gap-2 text-ui-dim">
                    <span>{draft.prefill?.enabled ? "已启用" : "停用"}</span>
                    <input
                      type="checkbox"
                      role="switch"
                      className="ui-switch"
                      checked={Boolean(draft.prefill?.enabled)}
                      onChange={(event) => {
                        setDraft({
                          ...draft,
                          prefill: {
                            role: draft.prefill?.role ?? "assistant",
                            text: draft.prefill?.text ?? "",
                            enabled: event.target.checked,
                          },
                        });
                        setRevision((c) => c + 1);
                      }}
                    />
                  </label>
                </div>
                <p className="form-note">
                  仅在「经典多轮」模式且供应商支持预填充时生效；发送时作为末尾 assistant 消息引导模型续写，并自动拼接到最终回复开头。
                </p>
                <textarea
                  rows={3}
                  className="ui-textarea font-mono"
                  placeholder="填写助手预填充开头文本（支持宏，如 <think> 或角色台词起手式）…"
                  value={draft.prefill?.text ?? ""}
                  onChange={(event) => {
                    setDraft({
                      ...draft,
                      prefill: {
                        role: draft.prefill?.role ?? "assistant",
                        enabled: draft.prefill?.enabled ?? Boolean(event.target.value),
                        text: event.target.value,
                      },
                    });
                    setRevision((c) => c + 1);
                  }}
                />
              </section>

              <section className="form-section">
                <h3 className="form-section-title">生成参数</h3>
                <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3">
                  {([
                    { key: "temperature", label: "温度", min: 0, max: 2, step: 0.05 },
                    { key: "top_p", label: "Top P", min: 0, max: 1, step: 0.05 },
                    { key: "max_tokens", label: "最大输出 tokens", min: 1, max: undefined, step: 1 },
                    { key: "top_k", label: "Top K", min: 0, max: 10000, step: 1 },
                    { key: "min_p", label: "Min P", min: 0, max: 1, step: 0.01 },
                    { key: "top_a", label: "Top A", min: 0, max: 1, step: 0.01 },
                    { key: "frequency_penalty", label: "频率惩罚", min: -2, max: 2, step: 0.05 },
                    { key: "presence_penalty", label: "存在惩罚", min: -2, max: 2, step: 0.05 },
                    { key: "repetition_penalty", label: "重复惩罚", min: 0, max: 5, step: 0.05 },
                    { key: "thinking_budget", label: "思考预算 tokens", min: 0, max: 1000000, step: 256 },
                  ] as const).map(({ key, label, min, max, step }) => (
                    <label key={key} className="field">
                      {label}
                      <input
                        type="number"
                        min={min}
                        max={max}
                        step={step}
                        value={String(draft.params?.[key] ?? "")}
                        placeholder="默认"
                        onChange={(event) => {
                          const params = { ...draft.params };
                          const value = event.target.value;
                          if (value === "") delete params[key];
                          else {
                            const number = Number(value);
                            if (!Number.isFinite(number) || number < min || (max !== undefined && number > max)) return;
                            params[key] = number;
                          }
                          setDraft({ ...draft, params });
                          setRevision((c) => c + 1);
                        }}
                      />
                    </label>
                  ))}
                  <label className="field col-span-2">
                    推理强度（Reasoning Effort）
                    <Select
                      label="预设推理强度"
                      value={String(draft.params?.reasoning_effort ?? "")}
                      onChange={(val) => {
                        const params = { ...draft.params };
                        if (!val) delete params.reasoning_effort;
                        else params.reasoning_effort = val;
                        setDraft({ ...draft, params });
                        setRevision((c) => c + 1);
                      }}
                      options={[
                        { value: "", label: "不指定（沿用模型默认）" },
                        { value: "none", label: "关闭 (none)" },
                        { value: "low", label: "低 (low)" },
                        { value: "medium", label: "中 (medium)" },
                        { value: "high", label: "高 (high)" },
                      ]}
                    />
                  </label>
                </div>
              </section>
            </>
          ) : null}

          {tab === "post" ? (
            <>
              <section className="form-section">
                <h3 className="form-section-title">发送时自动剥离标签（代码块保护）</h3>
                <p className="form-note">
                  填写需要从助手回复中剥离的 XML 标签名（逗号分隔，不含尖括号）。仅在组装对话上下文、摘要与改稿草稿发给模型时剥离，自动跳过 Markdown 代码块与转义，聊天窗口仍正常渲染。
                </p>
                <input
                  className="ui-input font-mono"
                  aria-label="发送时剥离的标签"
                  placeholder="例如：pose, choices, status, thinking（留空则不剥离标签）"
                  value={(draft.postprocess?.strip_tags ?? ["pose", "choices"]).join(", ")}
                  onChange={(event) => {
                    const tags = event.target.value
                      .split(/[,，\s]+/)
                      .map((item) => item.trim().replace(/^[<]+|[>]+$/g, ""))
                      .filter(Boolean);
                    setDraft({
                      ...draft,
                      postprocess: {
                        ...(draft.postprocess ?? {}),
                        strip_tags: tags,
                        rules: draft.postprocess?.rules ?? [],
                      },
                    });
                    setRevision((value) => value + 1);
                  }}
                />
              </section>

              <section className="form-section">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="form-section-title">正则后处理规则</h3>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const existing = draft.postprocess?.rules ?? [];
                      const nextRule: SpecRule = {
                        id: `rule_${Date.now().toString(36)}`,
                        name: `规则 ${existing.length + 1}`,
                        find: "/<status>[\\s\\S]*?<\\/status>/gi",
                        replace: "",
                        scope: "prompt",
                        enabled: true,
                        order: existing.length,
                      };
                      setDraft({
                        ...draft,
                        postprocess: {
                          strip_tags: draft.postprocess?.strip_tags ?? ["pose", "choices"],
                          rules: [...existing, nextRule],
                        },
                      });
                      setRevision((value) => value + 1);
                    }}
                  >
                    <Plus size={14} />
                    添加规则
                  </button>
                </div>
                <p className="form-note">
                  不改动数据库原文，可选择在「发送上下文」或「聊天界面展示」时动态替换（支持 <code>/正则/flags</code> 与 <code>$1</code> 捕获组）。
                </p>

                <ul className="rule-list">
                  {(draft.postprocess?.rules ?? []).map((rule, index) => {
                    const updateRule = (patch: Partial<SpecRule>) => {
                      const rules = [...(draft.postprocess?.rules ?? [])];
                      rules[index] = { ...rule, ...patch };
                      setDraft({
                        ...draft,
                        postprocess: {
                          strip_tags: draft.postprocess?.strip_tags ?? ["pose", "choices"],
                          rules,
                        },
                      });
                      setRevision((value) => value + 1);
                    };
                    return (
                      <li key={rule.id || index} className="rule-card">
                        <div className="flex items-center gap-2.5">
                          <input
                            type="checkbox"
                            aria-label={`启用规则 ${rule.name || index + 1}`}
                            checked={rule.enabled}
                            onChange={(event) => updateRule({ enabled: event.target.checked })}
                          />
                          <input
                            className="ui-input min-w-0 flex-1"
                            aria-label="规则名称"
                            placeholder="规则名称"
                            value={rule.name}
                            onChange={(event) => updateRule({ name: event.target.value })}
                          />
                          <button
                            type="button"
                            className="btn subtle btn-sm is-destructive"
                            onClick={() => {
                              const rules = (draft.postprocess?.rules ?? []).filter((_, idx) => idx !== index);
                              setDraft({
                                ...draft,
                                postprocess: {
                                  strip_tags: draft.postprocess?.strip_tags ?? ["pose", "choices"],
                                  rules,
                                },
                              });
                              setRevision((value) => value + 1);
                            }}
                          >
                            删除
                          </button>
                        </div>
                        <Select
                          label="规则作用时机"
                          value={rule.scope ?? "both"}
                          options={[
                            { value: "prompt", label: "仅发送上下文生效（省 Token）" },
                            { value: "display", label: "仅聊天界面渲染生效（美化/隐藏）" },
                            { value: "both", label: "发送上下文与界面渲染皆生效" },
                          ]}
                          onChange={(scope) => updateRule({ scope: scope as SpecRuleScope })}
                        />
                        <input
                          className="ui-input font-mono"
                          aria-label="查找正则"
                          placeholder="查找正则，例如 /<status>[\s\S]*?<\/status>/gi"
                          value={rule.find}
                          onChange={(event) => updateRule({ find: event.target.value })}
                        />
                        <input
                          className="ui-input font-mono"
                          aria-label="替换为"
                          placeholder="替换为（留空即删除，支持 $1 捕获组）"
                          value={rule.replace}
                          onChange={(event) => updateRule({ replace: event.target.value })}
                        />
                      </li>
                    );
                  })}
                  {(draft.postprocess?.rules ?? []).length === 0 ? (
                    <li className="form-note">暂无正则规则，可点右上角「添加规则」。</li>
                  ) : null}
                </ul>
              </section>

              <section className="form-section">
                <h3 className="form-section-title">效果预览</h3>
                <label className="field">
                  示例文本（实时预览下方效果）
                  <textarea
                    className="font-mono"
                    rows={3}
                    value={sample}
                    onChange={(event) => setSample(event.target.value)}
                    placeholder="输入带标签或特殊格式的示例回复文本…"
                  />
                </label>
                <dl className="rule-preview">
                  <div>
                    <dt>发给模型（Prompt）</dt>
                    <dd>{stripAssistantUiTags(sample, draft.postprocess) || "（空）"}</dd>
                  </div>
                  <div>
                    <dt>界面展示（Display）</dt>
                    <dd>{applyPostprocessRules(sample, draft.postprocess, "display") || "（空）"}</dd>
                  </div>
                </dl>
              </section>
            </>
          ) : null}
        </aside>
        <div className="preset-settings-footer"><p>修改已同步到草稿，保存新版本后生效。</p><button className="btn primary" onClick={() => setSettingsOpen(false)}>完成</button></div>
      </Dialog>}
    </section>
  );
}
