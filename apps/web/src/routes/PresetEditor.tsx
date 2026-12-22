import type { DragEndEvent } from "@dnd-kit/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Pencil, Plus, SlidersHorizontal } from "lucide-react";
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


  if (detail.isLoading) return <p className="text-sm text-ui-dim">加载预设…</p>;
  if (detail.error) return <p className="text-sm text-red-400">{String(detail.error)}</p>;
  if (!draft) return <p className="text-sm text-ui-dim">这个预设没有 spec。</p>;

  const counts = preview.data?.report.counts;
  const unknown = preview.data?.report.unknown ?? {};
  const warnings = preview.data?.warnings ?? [];
  const traces = preview.data?.traces ?? [];

  const blockCount = draft.layers.length;
  const layerCount = draft.layers.reduce((sum, layer) => sum + layer.fragments.length, 0);

  return (
    <section className="preset-editor">
      <header className="editor-header editor-header-slim">
        <Link to="/presets" className="icon-button" title="返回预设库" aria-label="返回预设库"><ArrowLeft size={17} /></Link>
        <div className="editor-heading editor-heading-slim">
          <label className="preset-name-field">
            <span className="sr-only">预设名称</span>
            <input aria-label="预设名称" aria-invalid={!nameValid} aria-describedby={!nameValid ? "preset-name-error" : undefined}
              maxLength={200} placeholder="输入预设名称" value={draft.name ?? ""}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            <Pencil size={13} aria-hidden="true" />
          </label>
          <span className="badge font-mono shrink-0">v{detail.data?.version}</span>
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
      {!nameValid && <p id="preset-name-error" className="text-xs text-red-400" role="alert">预设名称不能为空，且不能超过 200 个字符。</p>}
      {restored && dirty && <p className="text-xs text-ui-dim">已恢复本机草稿（包括上次保存期间继续编辑的内容）。</p>}
      {draftError && <p className="error-banner !mt-0">{draftError}</p>}
      {discarding && <Dialog title="放弃未保存的修改" onClose={() => setDiscarding(false)}><p className="text-sm leading-7 text-ui-dim">将恢复到当前已保存版本，草稿中的名称、开关、排序、内容与参数修改会被移除。</p><div className="dialog-actions"><button className="btn" onClick={() => setDiscarding(false)}>继续编辑</button><button className="btn danger" onClick={() => { setDraft(structuredClone(savedSpec!)); setOverrides({}); setDiscarding(false); }}>放弃修改</button></div></Dialog>}

      {showDiff ? (
        <Dialog title="对比预设版本" wide onClose={() => setShowDiff(false)}>
          <VersionDiff presetId={presetId} />
        </Dialog>
      ) : null}

      {save.error ? <p className="text-xs text-red-400">{String(save.error)}</p> : null}
      {(duplicate.error || exportError) && <p className="error-banner">{duplicate.error?.message || exportError}</p>}

      {warnings.length > 0 ? (
        <div className="rounded border border-yellow-800 bg-yellow-950/40 p-2 text-xs text-yellow-300">
          {warnings.join("；")}
        </div>
      ) : null}

      {Object.keys(unknown).length > 0 ? (
        <div className="rounded border border-red-800 bg-red-950/40 p-2 text-xs text-red-300 max-h-24 overflow-auto">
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
          <span className={dirty ? "text-ui-accent font-medium" : ""}>
            {dirty ? "● 草稿未保存（本机已暂存）" : "✓ 已保存版本"}
          </span>
          {dirty && (
            <button type="button" className="text-button !py-0.5 !text-[11px]" disabled={save.isPending} onClick={() => setDiscarding(true)}>
              放弃草稿
            </button>
          )}
          <span className="statusbar-sep" aria-hidden="true" />
          <span className="font-mono">{blockCount} 块 · {layerCount} 层</span>
          <span className="statusbar-sep hidden md:inline-block" aria-hidden="true" />
          <span className="hidden md:inline">
            {draft.protocol === "classic_chat" ? "经典多轮" : "工具上下文"} · {draft.stream === false ? "非流式" : "流式"} · 宏{draft.macro_mode === "strict" ? "严格" : "宽松"}
          </span>
          <span className="hidden xl:inline font-mono">
            · temp {String(draft.params?.temperature ?? "—")} / max {String(draft.params?.max_tokens ?? "—")}
          </span>
          {draft.prefill?.enabled && draft.prefill?.text && <span className="hidden lg:inline badge !py-0 !px-1.5 text-[10px]">Prefill</span>}
        </div>
        <div className="editor-statusbar-right">
          {preview.data && (
            <span className="font-mono hidden sm:inline" title="完整装配消息数与约计 Token 数">
              {preview.data.messages.length} msg · ≈ {(preview.data.approx_tokens ?? 0).toLocaleString()} tok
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

      {fields.error && <p className="error-banner">字段列表加载失败：{fields.error.message}<button className="text-button" onClick={() => void fields.refetch()}>重试</button></p>}
      {adding && effectiveDraft && <PresetNodeDialog kind={adding.kind} initialTarget={adding.target} spec={effectiveDraft} fields={fields.data?.items ?? []} onClose={() => setAdding(null)}
        onAdd={(name, field, target, frozen) => { setDraft(addPresetNode(effectiveDraft, adding.kind, name, field, target, fields.data?.items.find((item) => item.value === field)?.default_content ?? "", frozen)); setOverrides({}); setRevision((value) => value + 1); }} />}

      {settingsOpen && <Dialog title="预设设置" drawer onClose={() => setSettingsOpen(false)}>
        <aside className="preset-settings">
          <div className="segmented-tabs w-full mb-3" role="tablist" aria-label="预设设置分组">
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

          <div className="flex-1 overflow-auto py-2 text-xs">
            {tab === "stats" ? (
              <>
                <dl className="space-y-1 font-mono">
                  {["emitted", "skipped", "empty"].map((key) => (
                    <div key={key} className="flex justify-between">
                      <dt>{key}</dt>
                      <dd>{counts?.[key] ?? 0}</dd>
                    </div>
                  ))}
                  <div className="flex justify-between">
                    <dt>messages</dt>
                    <dd>{preview.data?.messages.length ?? 0}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>traces</dt>
                    <dd>{traces.length}</dd>
                  </div>
                </dl>

                <h3 className="mt-4 mb-1 font-semibold uppercase tracking-wide text-ui-dim">
                  宏计数
                </h3>
                <dl className="space-y-1 font-mono">
                  {Object.entries(preview.data?.report.stats ?? {}).map(([key, value]) => (
                    <div key={key} className="flex justify-between">
                      <dt>{key}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              </>
            ) : null}

            {tab === "vars" ? (
              <>
                <h3 className="mb-1 font-semibold uppercase tracking-wide text-ui-dim">变量</h3>
                {Object.keys(draft.vars ?? {}).length === 0 ? (
                  <p className="text-ui-dim">没有变量（ST 预设本身不带 vars）。</p>
                ) : (
                  <dl className="space-y-1 font-mono">
                    {Object.entries(draft.vars ?? {}).map(([key, value]) => (
                      <div key={key} className="break-all">
                        <dt className="text-ui-dim">{key}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                )}

                <h3 className="mt-4 mb-1 font-semibold uppercase tracking-wide text-ui-dim">
                  宏表（本预设）
                </h3>
                {Object.keys(draft.macros ?? {}).length === 0 ? (
                  <p className="text-ui-dim">宏表为空。</p>
                ) : (
                  <ul className="space-y-1">
                    {Object.entries(draft.macros ?? {}).map(([key, value]) => (
                      <li key={key} className="flex items-center gap-2">
                        <span className="w-28 shrink-0 truncate font-mono text-ui-dim">
                          {`{{${key}}}`}
                        </span>
                        <input
                          aria-label={`本预设宏 ${key}`}
                          className="ui-input min-w-0 flex-1 !py-1.5 !px-2.5 font-mono text-[11.5px]"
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
                          className="btn danger btn-sm shrink-0"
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

                <h3 className="mt-4 mb-1 font-semibold uppercase tracking-wide text-ui-dim">
                  未知宏
                </h3>
                {Object.keys(unknown).length === 0 ? (
                  <p className="text-ui-dim">没有未识别的宏。</p>
                ) : (
                  <ul className="space-y-1">
                    {Object.entries(unknown).map(([raw, times]) => {
                      const name = raw.replace(/^\{\{|\}\}$/g, "").split("::")[0].trim();
                      const hint = hintMap[name];
                      return (
                        <li key={raw} className="rounded-xl border border-ui-line bg-ui-inset px-2.5 py-2">
                          <div className="flex items-center gap-1.5">
                            <span className="w-28 shrink-0 truncate font-mono text-[11px] text-red-300">
                              {raw}
                            </span>
                            <span className="shrink-0 text-[10px] text-ui-dim">×{times}</span>
                            <input
                              className="ui-input min-w-0 flex-1 !py-1 !px-2 text-[11.5px]"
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
                              className="btn btn-sm shrink-0"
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
                          </div>

                          {hint ? (
                            <p className="mt-0.5 text-[10px] text-ui-dim">
                              {hint.description}
                              {hint.example ? (
                                <>
                                  {" · 示例 "}
                                  <button
                                    type="button"
                                    className="underline hover:text-ui-ink"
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
              </>
            ) : null}

            {tab === "tools" ? (
              <div className="space-y-4">
                <div>
                  <h3 className="mb-2 font-semibold text-ui-dim">对话协议与运行模式</h3>
                  <div className="space-y-2.5">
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
                    <label className="setting-toggle-row !py-2.5 !px-3 !min-h-0">
                      <span className="text-xs text-ui-ink">默认开启流式输出（关闭可适配非流式代理或反代）</span>
                      <input
                        type="checkbox"
                        role="switch"
                        className="ui-switch"
                        checked={draft.stream !== false}
                        onChange={(event) => {
                          setDraft({ ...draft, stream: event.target.checked });
                          setRevision((c) => c + 1);
                        }}
                      />
                    </label>
                  </div>
                </div>

                <div className="rounded-xl border border-ui-line bg-ui-inset p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-semibold text-ui-ink">助手预填充（Assistant Prefill）</h3>
                    <label className="flex items-center gap-2 text-[11.5px] text-ui-dim cursor-pointer">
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
                      <span>{draft.prefill?.enabled ? "已启用" : "停用"}</span>
                    </label>
                  </div>
                  <p className="text-[11px] text-ui-dim leading-5">
                    仅在「经典多轮」模式且供应商支持预填充时生效；发送时作为末尾 assistant 消息引导模型续写，并自动拼接到最终回复开头。
                  </p>
                  <textarea
                    rows={3}
                    className="ui-textarea font-mono text-[11.5px]"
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
                </div>

                <div>
                  <h3 className="mb-2 font-semibold text-ui-dim">生成参数</h3>
                  <div className="grid grid-cols-2 gap-2.5">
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
                  </div>
                  <label className="field mt-2.5">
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

                <div>
                  <label className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-ui-dim">系统消息</span>
                    <Select label="系统消息" className="select-compact" value={draft.system_mode ?? "keep"} onChange={setSystemMode}
                      options={[{ value: "keep", label: "保持分散（默认）" }, { value: "merge", label: "合并成一条" }]} />
                  </label>
                  <p className="text-[11px] text-ui-dim">
                    保持分散会保留各层的位置；合并仅在上下文层的同一侧进行，始终保留上下文插入位置。
                  </p>
                </div>

                {draft.protocol !== "classic_chat" && (
                  <div>
                    <h3 className="mb-1 font-semibold uppercase tracking-wide text-ui-dim">
                      工具通道（tool_context）
                    </h3>
                    <Select label="工具协议" value={tools.mode === "simulated" ? "simulated" : "native"} onChange={(mode) => patchTools({ mode })}
                      options={[{ value: "native", label: "原生工具（默认）" }, { value: "simulated", label: "文本工具协议" }]} />
                    <p className="mt-2 text-xs text-ui-dim">OpenAI / Anthropic / Gemini 现已全部支持原生工具；也可手动切换文本工具协议。</p>
                  </div>
                )}
              </div>
            ) : null}

            {tab === "post" ? (
              <div className="space-y-4">
                <div>
                  <h3 className="mb-1 font-semibold uppercase tracking-wide text-ui-dim">
                    1. 发送时自动剥离标签（代码块保护）
                  </h3>
                  <p className="mb-2 text-[11px] text-ui-dim leading-5">
                    填写需要从助手回复中剥离的 XML 标签名（逗号分隔，不含尖括号）。仅在组装对话上下文、摘要与改稿草稿发给模型时剥离，自动跳过 Markdown 代码块与转义，聊天窗口仍正常渲染。
                  </p>
                  <input
                    className="ui-input font-mono text-xs"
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
                </div>

                <div>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="font-semibold uppercase tracking-wide text-ui-dim">
                      2. 正则后处理规则
                    </h3>
                    <button
                      type="button"
                      className="btn"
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
                      <Plus size={13} />
                      添加规则
                    </button>
                  </div>
                  <p className="mb-2 text-[11px] text-ui-dim leading-5">
                    不改动数据库原文，可选择在「发送上下文」或「聊天界面展示」时动态替换（支持 <code>/正则/flags</code> 与 <code>$1</code> 捕获组）。
                  </p>

                  <label className="field mb-3">
                    <span className="text-[11px]">示例文本（实时预览下方效果）</span>
                    <textarea
                      className="h-16 w-full resize-y rounded border border-ui-line bg-ui-bg p-1.5 font-mono text-[11px]"
                      value={sample}
                      onChange={(event) => setSample(event.target.value)}
                      placeholder="输入带标签或特殊格式的示例回复文本…"
                    />
                  </label>
                  <div className="mb-3 rounded border border-ui-line bg-ui-bg/60 p-2 text-[11px] space-y-1.5">
                    <div>
                      <span className="text-ui-dim">发给模型（Prompt）：</span>
                      <span className="ml-1 font-mono break-words text-ui-ink">
                        {stripAssistantUiTags(sample, draft.postprocess) || "（空）"}
                      </span>
                    </div>
                    <div>
                      <span className="text-ui-dim">界面展示（Display）：</span>
                      <span className="ml-1 font-mono break-words text-ui-ink">
                        {applyPostprocessRules(sample, draft.postprocess, "display") || "（空）"}
                      </span>
                    </div>
                  </div>

                  <ul className="space-y-2.5">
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
                        <li key={rule.id || index} className="rounded-xl border border-ui-line bg-ui-inset p-3 space-y-2.5">
                          <div className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={rule.enabled}
                              onChange={(event) => updateRule({ enabled: event.target.checked })}
                            />
                            <input
                              className="ui-input min-w-0 flex-1 !py-1.5 !px-2.5 text-xs"
                              placeholder="规则名称"
                              value={rule.name}
                              onChange={(event) => updateRule({ name: event.target.value })}
                            />
                            <button
                              type="button"
                              className="btn danger btn-sm"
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
                            className="ui-input font-mono text-[11.5px]"
                            placeholder="查找正则，例如 /<status>[\s\S]*?<\/status>/gi"
                            value={rule.find}
                            onChange={(event) => updateRule({ find: event.target.value })}
                          />
                          <input
                            className="ui-input font-mono text-[11.5px]"
                            placeholder="替换为（留空即删除，支持 $1 捕获组）"
                            value={rule.replace}
                            onChange={(event) => updateRule({ replace: event.target.value })}
                          />
                        </li>
                      );
                    })}
                    {(draft.postprocess?.rules ?? []).length === 0 ? (
                      <li className="text-xs text-ui-dim">暂无正则规则，可点右上角「添加规则」。</li>
                    ) : null}
                  </ul>
                </div>
              </div>
            ) : null}
          </div>
        </aside>
        <div className="preset-settings-footer"><p>修改已同步到草稿，保存新版本后生效。</p><button className="btn primary" onClick={() => setSettingsOpen(false)}>完成</button></div>
      </Dialog>}
    </section>
  );
}
