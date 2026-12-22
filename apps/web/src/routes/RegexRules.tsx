import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Download, Eye, FlaskConical, Folder, Pencil, Plus, Sparkles, Trash2, Upload } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Dialog } from "../components/Dialog";
import { Select } from "../components/Select";
import { api, regexRulesApi, type RegexRuleIn, type RegexRuleItem } from "../lib/api";
import { sanitizeL1Html } from "../lib/messageContent";

const PLACEMENT_OPTIONS = [
  { value: 1, label: "1 · 用户输入" },
  { value: 2, label: "2 · AI 输出" },
  { value: 3, label: "3 · 斜杠命令" },
  { value: 5, label: "5 · 世界书内容" },
  { value: 6, label: "6 · 思考过程" },
];

const PLACEMENT_SHORT: Record<number, string> = {
  1: "用户输入",
  2: "AI 输出",
  3: "命令",
  5: "世界书",
  6: "思考",
};

type RuleFormState = {
  name: string;
  folder: string;
  owner_kind: "global" | "character";
  owner_id: string;
  find_regex: string;
  replace_string: string;
  trim_strings_text: string;
  placement: number[];
  enabled: boolean;
  channel: "both" | "display" | "prompt";
  substitute_regex: number;
  min_depth: string;
  max_depth: string;
  sort_order: number;
};

function ruleToForm(rule?: RegexRuleItem, defaultOwnerKind: "global" | "character" = "global", defaultOwnerId = ""): RuleFormState {
  const channel: "both" | "display" | "prompt" = rule?.markdown_only
    ? "display"
    : rule?.prompt_only
      ? "prompt"
      : "both";
  return {
    name: rule?.name ?? "",
    folder: rule?.folder ?? "",
    owner_kind: rule?.owner_kind === "character" ? "character" : defaultOwnerKind,
    owner_id: rule?.owner_id ?? defaultOwnerId,
    find_regex: rule?.find_regex ?? "",
    replace_string: rule?.replace_string ?? "",
    trim_strings_text: (rule?.trim_strings ?? []).join("\n"),
    placement: rule?.placement && rule.placement.length > 0 ? [...rule.placement] : [2],
    enabled: rule ? !rule.disabled : true,
    channel,
    substitute_regex: rule?.substitute_regex ?? 0,
    min_depth: rule?.min_depth != null ? String(rule.min_depth) : "",
    max_depth: rule?.max_depth != null ? String(rule.max_depth) : "",
    sort_order: rule?.sort_order ?? 0,
  };
}

function formToPayload(form: RuleFormState): RegexRuleIn {
  const parseOptInt = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isInteger(n) && n >= 0 ? n : null;
  };
  return {
    name: form.name.trim() || "未命名规则",
    folder: form.folder.trim(),
    owner_kind: form.owner_kind,
    owner_id: form.owner_kind === "character" && form.owner_id.trim() ? form.owner_id.trim() : null,
    find_regex: form.find_regex,
    replace_string: form.replace_string,
    trim_strings: form.trim_strings_text
      .split(/\r?\n/)
      .filter((line) => line.length > 0),
    placement: form.placement.length > 0 ? form.placement : [2],
    enabled: form.enabled,
    markdown_only: form.channel === "display",
    prompt_only: form.channel === "prompt",
    run_on_edit: false,
    substitute_regex: form.substitute_regex,
    min_depth: parseOptInt(form.min_depth),
    max_depth: parseOptInt(form.max_depth),
    sort_order: Math.max(0, Math.floor(form.sort_order || 0)),
  };
}

function SafeHtmlPreview({ html, scopeId }: { html: string; scopeId: string }) {
  const sanitized = useMemo(() => sanitizeL1Html(html, scopeId, false), [html, scopeId]);
  return (
    <div className="l1-html-block rounded border border-ui-line bg-ui-panel p-3" data-msg-scope={scopeId}>
      {sanitized.scopedCss && <style>{sanitized.scopedCss}</style>}
      <div dangerouslySetInnerHTML={{ __html: sanitized.html }} />
    </div>
  );
}

export default function RegexRules() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const paramOwnerKind = searchParams.get("owner_kind") || "all";
  const paramOwnerId = searchParams.get("owner_id") || "";
  const [ownerFilter, setOwnerFilter] = useState<string>(paramOwnerKind);
  const [importError, setImportError] = useState<string | null>(null);
  const importInput = useRef<HTMLInputElement>(null);

  const [editing, setEditing] = useState<{ mode: "create" | "edit"; rule?: RegexRuleItem } | null>(null);
  const [form, setForm] = useState<RuleFormState>(() => ruleToForm());
  const [inlineSample, setInlineSample] = useState("");
  const [inlinePreviewHtml, setInlinePreviewHtml] = useState(false);
  const [inlineResult, setInlineResult] = useState<{ output: string; changed: boolean } | null>(null);

  const [testerOpen, setTesterOpen] = useState(false);
  const [testText, setTestText] = useState("");
  const [testPlacement, setTestPlacement] = useState(2);
  const [testChannel, setTestChannel] = useState<"display" | "prompt">("display");
  const [testDepth, setTestDepth] = useState(0);
  const [testPreviewHtml, setTestPreviewHtml] = useState(false);
  const [testOutput, setTestOutput] = useState<{ output: string; changed: boolean } | null>(null);

  const rulesQuery = useQuery({
    queryKey: ["regex-rules", ownerFilter, paramOwnerId],
    queryFn: () =>
      regexRulesApi.list({
        ...(ownerFilter !== "all" ? { owner_kind: ownerFilter } : {}),
        ...(paramOwnerId ? { owner_id: paramOwnerId } : {}),
      }),
  });
  const charsQuery = useQuery({
    queryKey: ["characters"],
    queryFn: api.listCharacters,
  });

  const charNameById = useMemo(
    () => new Map((charsQuery.data?.items ?? []).map((c) => [c.id, c.name])),
    [charsQuery.data?.items],
  );

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["regex-rules"] });
    void queryClient.invalidateQueries({ queryKey: ["session"] });
    void queryClient.invalidateQueries({ queryKey: ["characters"] });
  };

  const saveRule = useMutation({
    mutationFn: ({ id, payload }: { id?: string; payload: RegexRuleIn }) =>
      id ? regexRulesApi.update(id, payload) : regexRulesApi.create(payload),
    onSuccess: () => {
      invalidate();
      setEditing(null);
    },
  });

  const duplicateRule = useMutation({
    mutationFn: (rule: RegexRuleItem) => {
      const f = ruleToForm(rule);
      return regexRulesApi.create(formToPayload({ ...f, name: `${f.name || "规则"} (副本)` }));
    },
    onSuccess: invalidate,
  });

  const toggleRule = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => regexRulesApi.update(id, { enabled }),
    onSuccess: invalidate,
  });

  const deleteRule = useMutation({
    mutationFn: (id: string) => regexRulesApi.delete(id),
    onSuccess: invalidate,
  });

  const toggleFolder = useMutation({
    mutationFn: (body: { folder: string; enabled: boolean; owner_kind: "global" | "character"; owner_id?: string | null }) =>
      regexRulesApi.toggleFolder(body),
    onSuccess: invalidate,
  });

  const importRules = useMutation({
    mutationFn: async (file: File) => {
      const parsed = JSON.parse(await file.text()) as unknown;
      const folder = file.name.replace(/\.json$/i, "");
      return regexRulesApi.importSt(parsed, {
        owner_kind: ownerFilter === "character" ? "character" : "global",
        owner_id: ownerFilter === "character" && paramOwnerId ? paramOwnerId : undefined,
        folder,
      });
    },
    onSuccess: () => {
      setImportError(null);
      invalidate();
    },
    onError: (err) => setImportError(err instanceof Error ? err.message : String(err)),
  });

  const runTest = useMutation({
    mutationFn: () =>
      regexRulesApi.test({
        text: testText,
        placement: testPlacement,
        channel: testChannel,
        depth: testDepth,
        user_name: "User",
        char_name: "Assistant",
        rule_ids: (rulesQuery.data?.items ?? []).map((r) => r.id),
      }),
    onSuccess: (res) => setTestOutput(res),
  });

  const runInlineTest = useMutation({
    mutationFn: () =>
      regexRulesApi.test({
        text: inlineSample,
        placement: form.placement[0] ?? 2,
        channel: form.channel === "prompt" ? "prompt" : "display",
        depth: form.min_depth.trim() ? Number(form.min_depth) || 0 : 0,
        user_name: "User",
        char_name: (form.owner_kind === "character" && form.owner_id ? charNameById.get(form.owner_id) : null) || "Assistant",
        inline_rule: { ...formToPayload(form), enabled: true },
      }),
    onSuccess: (res) => setInlineResult(res),
  });

  const grouped = useMemo(() => {
    const map = new Map<string, { folder: string; ownerKind: "global" | "character"; ownerId: string | null; items: RegexRuleItem[] }>();
    for (const rule of rulesQuery.data?.items ?? []) {
      const folder = rule.folder || "";
      const ok: "global" | "character" = rule.owner_kind === "character" ? "character" : "global";
      const key = `${ok}::${rule.owner_id ?? ""}::${folder}`;
      if (!map.has(key)) {
        map.set(key, { folder, ownerKind: ok, ownerId: rule.owner_id ?? null, items: [] });
      }
      map.get(key)!.items.push(rule);
    }
    return [...map.values()];
  }, [rulesQuery.data?.items]);

  const exportUrl = `/api/regex-rules/export${
    ownerFilter !== "all" || paramOwnerId
      ? `?${new URLSearchParams({
          ...(ownerFilter !== "all" ? { owner_kind: ownerFilter } : {}),
          ...(paramOwnerId ? { owner_id: paramOwnerId } : {}),
        }).toString()}`
      : ""
  }`;

  const openEditor = (mode: "create" | "edit", rule?: RegexRuleItem) => {
    setForm(
      mode === "edit"
        ? ruleToForm(rule)
        : ruleToForm(undefined, ownerFilter === "character" ? "character" : "global", paramOwnerId),
    );
    setInlineResult(null);
    setInlinePreviewHtml(false);
    saveRule.reset();
    runInlineTest.reset();
    setEditing({ mode, rule });
  };

  return (
    <section className="mx-auto max-w-5xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title flex items-center gap-2"><Sparkles size={22} />正则规则引擎</h1>
          <p className="mt-1 text-sm text-ui-dim">
            三层作用域（全局 → 预设 → 活跃角色），支持发送前改写、仅展示美化（状态栏 / HTML）、楼层深度区间与文件夹整组开关，完整兼容酒馆正则 JSON。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn subtle" onClick={() => { setTestOutput(null); setTesterOpen(true); }}>
            <FlaskConical size={15} />在线测试台
          </button>
          <button type="button" className="btn subtle" disabled={importRules.isPending} onClick={() => importInput.current?.click()}>
            <Upload size={15} />{importRules.isPending ? "导入中…" : "导入酒馆正则"}
          </button>
          <input
            ref={importInput}
            type="file"
            accept=".json"
            className="hidden"
            aria-label="导入酒馆正则 JSON"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) importRules.mutate(file);
            }}
          />
          <a className="btn subtle" href={exportUrl} download>
            <Download size={15} />导出 ST JSON
          </a>
          <button type="button" className="btn primary" onClick={() => openEditor("create")}>
            <Plus size={15} />新建规则
          </button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-3">
        <div className="segmented-tabs" role="tablist" aria-label="按作用域筛选正则规则">
          {[
            { id: "all", label: "全部规则" },
            { id: "global", label: "全局正则" },
            { id: "character", label: "角色专属正则" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={ownerFilter === tab.id}
              className={ownerFilter === tab.id ? "is-active" : ""}
              onClick={() => {
                setOwnerFilter(tab.id);
                if (tab.id === "all") setSearchParams({});
                else setSearchParams({ owner_kind: tab.id });
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {paramOwnerId && (
          <span className="badge badge-accent">
            已筛选角色：{charNameById.get(paramOwnerId) || paramOwnerId}
            <button type="button" className="ml-1.5 underline" onClick={() => { setOwnerFilter("all"); setSearchParams({}); }}>
              清除
            </button>
          </span>
        )}
      </div>

      {importError && <p className="error-banner">{importError}</p>}
      {rulesQuery.error && <p className="error-banner">正则列表加载失败：{rulesQuery.error.message}</p>}

      {rulesQuery.isLoading ? (
        <p className="py-10 text-center text-sm text-ui-dim">加载中…</p>
      ) : grouped.length === 0 ? (
        <div className="rounded-xl border border-ui-line bg-ui-panel p-10 text-center text-sm text-ui-dim">
          暂无正则规则。可点击右上角「新建规则」或直接导入 SillyTavern 正则 JSON。
        </div>
      ) : (
        <div className="space-y-4">
          {grouped.map((group) => {
            const enabledCount = group.items.filter((r) => !r.disabled).length;
            const ownerLabel =
              group.ownerKind === "character"
                ? `角色 · ${group.ownerId ? (charNameById.get(group.ownerId) || group.ownerId) : "未指定"}`
                : "全局";
            return (
              <div key={`${group.ownerKind}:${group.ownerId ?? ""}:${group.folder}`} className="rounded-xl border border-ui-line bg-ui-panel p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ui-line pb-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Folder size={15} className="text-ui-dim" />
                    <strong className="text-sm text-ui-ink">{group.folder || "默认分组"}</strong>
                    <span className="badge">{ownerLabel}</span>
                    <span className="text-xs text-ui-dim">{enabledCount} / {group.items.length} 条启用</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="btn subtle text-xs !py-1"
                      disabled={toggleFolder.isPending}
                      onClick={() => toggleFolder.mutate({ folder: group.folder, enabled: true, owner_kind: group.ownerKind, owner_id: group.ownerId })}
                    >
                      整组启用
                    </button>
                    <button
                      type="button"
                      className="btn subtle text-xs !py-1"
                      disabled={toggleFolder.isPending}
                      onClick={() => toggleFolder.mutate({ folder: group.folder, enabled: false, owner_kind: group.ownerKind, owner_id: group.ownerId })}
                    >
                      整组停用
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  {group.items.map((rule) => (
                    <div
                      key={rule.id}
                      className={`rounded-lg border p-3 transition ${
                        !rule.disabled ? "border-ui-line bg-ui-bg/60" : "border-ui-line/40 bg-ui-bg/20 opacity-60"
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="checkbox"
                          aria-label={`启用 ${rule.name}`}
                          checked={!rule.disabled}
                          onChange={(e) => toggleRule.mutate({ id: rule.id, enabled: e.target.checked })}
                        />
                        <strong className="text-sm text-ui-ink">{rule.name}</strong>
                        <span className="badge">
                          {rule.markdown_only ? "仅展示" : rule.prompt_only ? "仅发送前" : "发送 + 展示"}
                        </span>
                        {(rule.placement ?? [2]).map((p) => (
                          <span key={p} className="badge text-[10px]">{PLACEMENT_SHORT[p] ?? `P${p}`}</span>
                        ))}
                        {(rule.min_depth != null || rule.max_depth != null) && (
                          <span className="badge font-mono text-[10px]">
                            深度 {rule.min_depth ?? 0}..{rule.max_depth ?? "∞"}
                          </span>
                        )}
                        <div className="ml-auto flex items-center gap-1.5">
                          <button type="button" className="copy-button" onClick={() => openEditor("edit", rule)}>
                            <Pencil size={13} />编辑
                          </button>
                          <button
                            type="button"
                            className="copy-button"
                            disabled={duplicateRule.isPending}
                            onClick={() => duplicateRule.mutate(rule)}
                          >
                            <Copy size={13} />复制
                          </button>
                          <button
                            type="button"
                            className="copy-button text-red-400"
                            onClick={() => deleteRule.mutate(rule.id)}
                          >
                            <Trash2 size={13} />删除
                          </button>
                        </div>
                      </div>
                      <p className="mt-1.5 truncate font-mono text-xs text-ui-dim">
                        查找：{rule.find_regex}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Rule Editor Dialog */}
      {editing && (
        <Dialog
          title={editing.mode === "create" ? "新建正则规则" : "编辑正则规则"}
          wide
          onClose={() => !saveRule.isPending && setEditing(null)}
        >
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!form.name.trim() || !form.find_regex) return;
              saveRule.mutate({ id: editing.rule?.id, payload: formToPayload(form) });
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="field">
                规则名称
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：美化状态栏" />
              </label>
              <label className="field">
                所属分组文件夹（folder）
                <input value={form.folder} onChange={(e) => setForm({ ...form, folder: e.target.value })} placeholder="可选，用于整组批量开关" />
              </label>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="field">
                作用域
                <Select
                  label="正则作用域"
                  value={form.owner_kind}
                  searchable={false}
                  onChange={(val) => setForm({ ...form, owner_kind: val as "global" | "character" })}
                  options={[
                    { value: "global", label: "全局正则", description: "对所有对话生效" },
                    { value: "character", label: "角色专属正则", description: "仅对应角色在场时生效" },
                  ]}
                />
              </label>
              {form.owner_kind === "character" && (
                <label className="field">
                  绑定角色卡
                  <Select
                    label="绑定角色卡"
                    value={form.owner_id}
                    searchable
                    placeholder="请选择角色卡…"
                    onChange={(val) => setForm({ ...form, owner_id: val })}
                    options={[
                      { value: "", label: "请选择角色卡…" },
                      ...(charsQuery.data?.items ?? []).map((c) => ({ value: c.id, label: c.name })),
                    ]}
                  />
                </label>
              )}
            </div>

            <label className="field">
              <span>查找正则（find_regex，支持 <code>/pattern/flags</code>）</span>
              <input
                className="font-mono"
                value={form.find_regex}
                onChange={(e) => setForm({ ...form, find_regex: e.target.value })}
                placeholder="/<status>([\s\S]*?)<\/status>/gi"
              />
            </label>

            <label className="field">
              <span>替换为（replace_string，支持 <code>$1</code>、<code>$&amp;</code>、<code>{"{{match}}"}</code> 与 HTML）</span>
              <textarea
                rows={5}
                className="font-mono text-xs"
                value={form.replace_string}
                onChange={(e) => setForm({ ...form, replace_string: e.target.value })}
                placeholder='<div class="status-card">$1</div>'
              />
            </label>

            <div className="space-y-2">
              <span className="block text-xs font-medium text-ui-dim">作用位置（placement）</span>
              <div className="flex flex-wrap gap-2 text-xs">
                {PLACEMENT_OPTIONS.map((opt) => {
                  const checked = form.placement.includes(opt.value);
                  return (
                    <label
                      key={opt.value}
                      className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 cursor-pointer transition ${
                        checked ? "border-ui-accent/50 bg-ui-accent/10 text-ui-ink" : "border-ui-line bg-ui-inset text-ui-dim hover:border-ui-line"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const next = e.target.checked
                            ? [...form.placement, opt.value]
                            : form.placement.filter((p) => p !== opt.value);
                          setForm({ ...form, placement: next.length > 0 ? next : [2] });
                        }}
                      />
                      <span>{opt.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <label className="field">
                生效通道
                <Select
                  label="生效通道"
                  value={form.channel}
                  searchable={false}
                  onChange={(val) => setForm({ ...form, channel: val as "both" | "display" | "prompt" })}
                  options={[
                    { value: "display", label: "仅前端展示 (markdownOnly)" },
                    { value: "prompt", label: "仅发送前改写 (promptOnly)" },
                    { value: "both", label: "发送 + 展示同时生效" },
                  ]}
                />
              </label>
              <label className="field">
                正则内宏替换（substitute_regex）
                <Select
                  label="正则内宏替换"
                  value={String(form.substitute_regex)}
                  searchable={false}
                  onChange={(val) => setForm({ ...form, substitute_regex: Number(val) })}
                  options={[
                    { value: "0", label: "0 · 不替换" },
                    { value: "1", label: "1 · 原文替换 {{user}} / {{char}}" },
                    { value: "2", label: "2 · 正则转义后替换" },
                  ]}
                />
              </label>
              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2.5 rounded-lg border border-ui-line bg-ui-inset px-3 py-2 text-xs text-ui-ink cursor-pointer w-full">
                  <input type="checkbox" role="switch" className="ui-switch" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
                  <span>{form.enabled ? "已启用规则" : "已停用规则"}</span>
                </label>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <label className="field">
                最小楼层深度（min_depth，0=最新）
                <input type="number" min={0} value={form.min_depth} onChange={(e) => setForm({ ...form, min_depth: e.target.value })} placeholder="留空不限" />
              </label>
              <label className="field">
                最大楼层深度（max_depth）
                <input type="number" min={0} value={form.max_depth} onChange={(e) => setForm({ ...form, max_depth: e.target.value })} placeholder="留空不限" />
              </label>
              <label className="field">
                执行顺序（sort_order）
                <input type="number" min={0} value={form.sort_order} onChange={(e) => setForm({ ...form, sort_order: Number(e.target.value) })} />
              </label>
            </div>

            <label className="field">
              <span>剔除子串（trim_strings，每行一条，作用于 <code>{"{{match}}"}</code>）</span>
              <textarea
                rows={2}
                className="font-mono text-xs"
                value={form.trim_strings_text}
                onChange={(e) => setForm({ ...form, trim_strings_text: e.target.value })}
                placeholder="例如：<status>&#10;</status>"
              />
            </label>

            {/* Inline live tester for the rule currently being edited */}
            <details className="ui-collapsible text-xs">
              <summary className="font-medium text-ui-dim">
                实时试跑当前编辑中的规则（保存前即时验证替换与 HTML 效果）
              </summary>
              <div className="mt-3 space-y-2.5">
                <textarea
                  rows={3}
                  className="ui-textarea font-mono text-xs"
                  value={inlineSample}
                  onChange={(e) => setInlineSample(e.target.value)}
                  placeholder="粘贴样本文本测试当前正则…"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn subtle text-xs"
                    disabled={!form.find_regex || runInlineTest.isPending}
                    onClick={() => runInlineTest.mutate()}
                  >
                    <FlaskConical size={13} />{runInlineTest.isPending ? "试跑中…" : "测试当前规则"}
                  </button>
                  {inlineResult && (
                    <>
                      <span className="badge">{inlineResult.changed ? "命中并替换" : "未命中"}</span>
                      <button
                        type="button"
                        className={`copy-button text-xs ${inlinePreviewHtml ? "composer-direction-active" : ""}`}
                        onClick={() => setInlinePreviewHtml((v) => !v)}
                      >
                        <Eye size={12} />{inlinePreviewHtml ? "查看原始文本" : "L1 安全 HTML 预览"}
                      </button>
                    </>
                  )}
                </div>
                {runInlineTest.error && <p className="error-banner">{runInlineTest.error.message}</p>}
                {inlineResult && (
                  inlinePreviewHtml ? (
                    <SafeHtmlPreview html={inlineResult.output} scopeId="rx_inline_preview" />
                  ) : (
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-ui-line bg-ui-bg p-2 font-mono text-[11px] text-ui-ink">
                      {inlineResult.output}
                    </pre>
                  )
                )}
              </div>
            </details>

            {saveRule.error && <p className="error-banner">{saveRule.error.message}</p>}
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setEditing(null)}>取消</button>
              <button
                type="submit"
                className="btn primary"
                disabled={saveRule.isPending || !form.name.trim() || !form.find_regex || (form.owner_kind === "character" && !form.owner_id)}
              >
                {saveRule.isPending ? "保存中…" : "保存规则"}
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {/* Live Tester Dialog */}
      {testerOpen && (
        <Dialog title="正则在线测试台" wide onClose={() => setTesterOpen(false)}>
          <div className="space-y-4">
            <label className="field">
              输入测试文本
              <textarea rows={4} value={testText} onChange={(e) => setTestText(e.target.value)} placeholder="粘贴一段 AI 回复或用户输入，测试当前列表中的启用规则效果…" />
            </label>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_110px_auto] items-end">
              <label className="field">
                作用位置
                <Select
                  label="测试作用位置"
                  value={String(testPlacement)}
                  searchable={false}
                  onChange={(val) => setTestPlacement(Number(val))}
                  options={PLACEMENT_OPTIONS.map((opt) => ({ value: String(opt.value), label: opt.label }))}
                />
              </label>
              <label className="field">
                通道
                <Select
                  label="测试通道"
                  value={testChannel}
                  searchable={false}
                  onChange={(val) => setTestChannel(val as "display" | "prompt")}
                  options={[
                    { value: "display", label: "展示通道 (display)" },
                    { value: "prompt", label: "发送前通道 (prompt)" },
                  ]}
                />
              </label>
              <label className="field">
                楼层深度
                <input type="number" min={0} value={testDepth} onChange={(e) => setTestDepth(Math.max(0, Number(e.target.value) || 0))} />
              </label>
              <button type="button" className="btn primary" disabled={runTest.isPending} onClick={() => runTest.mutate()}>
                <FlaskConical size={14} />{runTest.isPending ? "测试中…" : "运行测试"}
              </button>
            </div>
            {runTest.error && <p className="error-banner">{runTest.error.message}</p>}
            {testOutput && (
              <div className="space-y-2 rounded-lg border border-ui-line bg-ui-bg p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold">输出结果</span>
                  <span className="badge">{testOutput.changed ? "已发生替换" : "无变化"}</span>
                  <button
                    type="button"
                    className={`copy-button ml-auto text-xs ${testPreviewHtml ? "composer-direction-active" : ""}`}
                    onClick={() => setTestPreviewHtml((v) => !v)}
                  >
                    <Eye size={12} />{testPreviewHtml ? "查看原始文本" : "L1 安全 HTML 预览"}
                  </button>
                </div>
                {testPreviewHtml ? (
                  <SafeHtmlPreview html={testOutput.output} scopeId="rx_global_preview" />
                ) : (
                  <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-ui-ink">
                    {testOutput.output}
                  </pre>
                )}
              </div>
            )}
          </div>
        </Dialog>
      )}
    </section>
  );
}
