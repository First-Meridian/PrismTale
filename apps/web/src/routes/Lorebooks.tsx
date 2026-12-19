import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Copy, Download, FlaskConical, Pencil, Plus, Search, Settings2, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Dialog } from "../components/Dialog";
import { api, lorebooksApi, type LorebookConfig, type LorebookDetail, type LorebookTestOut, type LoreEntry, type LoreEntryIn } from "../lib/api";

function mergeBookConfig(base: LorebookConfig | undefined, patch: Partial<LorebookConfig>): LorebookConfig {
  return {
    scan_depth: patch.scan_depth ?? base?.scan_depth ?? 4,
    token_budget: patch.token_budget ?? base?.token_budget ?? 2048,
    recursive_scanning: patch.recursive_scanning ?? base?.recursive_scanning ?? true,
    max_recursion_steps: patch.max_recursion_steps ?? base?.max_recursion_steps ?? 3,
    case_sensitive: patch.case_sensitive ?? base?.case_sensitive ?? false,
    match_whole_words: patch.match_whole_words ?? base?.match_whole_words ?? false,
    include_character_fields: patch.include_character_fields ?? base?.include_character_fields ?? false,
  };
}

const SCOPE_LABELS: Record<string, string> = {
  global: "全局",
  character: "角色专属",
  persona: "人设专属",
  session: "会话私用",
};

const POSITION_OPTIONS = [
  { value: 0, label: "0 · 角色设定前 (before_char)" },
  { value: 1, label: "1 · 角色设定后 (after_char)" },
  { value: 2, label: "2 · 示例对话前 (em_top)" },
  { value: 3, label: "3 · 示例对话后 (em_bottom)" },
  { value: 4, label: "4 · @D 深度插入 (at_depth)" },
  { value: 5, label: "5 · 作者注前 (an_top)" },
  { value: 6, label: "6 · 作者注后 (an_bottom)" },
  { value: 7, label: "7 · Outlet 出口 ({{outlet::名称}})" },
];

const LOGIC_OPTIONS = [
  { value: 0, label: "AND ANY（命中任一辅词）" },
  { value: 1, label: "NOT ALL（不能全部命中辅词）" },
  { value: 2, label: "NOT ANY（不能命中任一辅词）" },
  { value: 3, label: "AND ALL（必须全部命中辅词）" },
];

const ROLE_OPTIONS = [
  { value: 0, label: "System" },
  { value: 1, label: "User" },
  { value: 2, label: "Assistant" },
];

function posShortLabel(entry: LoreEntry): string {
  if (entry.position === 0) return "角色前";
  if (entry.position === 1) return "角色后";
  if (entry.position === 4) return `@D${entry.depth ?? 4}`;
  if (entry.position === 7) return `Outlet::${entry.outlet_name || "?"}`;
  return `位置 ${entry.position}`;
}

function splitCsv(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseSimMessages(raw: string): { role: string; content: string }[] {
  const lines = raw.split(/\r?\n/);
  const hasPrefix = lines.some((l) => /^(?:user|assistant|u|a|用户|助手)\s*[:：]/i.test(l.trim()));
  if (!hasPrefix) {
    return raw.trim() ? [{ role: "user", content: raw.trim() }] : [];
  }
  const messages: { role: string; content: string }[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(user|assistant|u|a|用户|助手)\s*[:：]\s*(.*)$/i);
    if (match) {
      const token = match[1].toLowerCase();
      const role = token === "assistant" || token === "a" || token === "助手" ? "assistant" : "user";
      messages.push({ role, content: match[2] });
    } else if (messages.length > 0) {
      messages[messages.length - 1].content += `\n${trimmed}`;
    } else {
      messages.push({ role: "user", content: trimmed });
    }
  }
  return messages;
}

type EntryFormState = {
  comment: string;
  content: string;
  keysText: string;
  secondaryKeysText: string;
  enabled: boolean;
  constant: boolean;
  selective: boolean;
  selective_logic: number;
  use_regex: boolean;
  position: number;
  depth: number;
  role: number;
  order: number;
  probability: number;
  use_probability: boolean;
  sticky: number;
  cooldown: number;
  delay: number;
  exclude_recursion: boolean;
  prevent_recursion: boolean;
  delay_until_recursion: number;
  group: string;
  group_weight: number;
  outlet_name: string;
};

function entryToForm(entry?: LoreEntry): EntryFormState {
  return {
    comment: entry?.comment ?? "",
    content: entry?.content ?? "",
    keysText: (entry?.keys ?? []).join(", "),
    secondaryKeysText: (entry?.secondary_keys ?? []).join(", "),
    enabled: entry?.enabled ?? true,
    constant: entry?.constant ?? false,
    selective: entry?.selective ?? true,
    selective_logic: entry?.selective_logic ?? 0,
    use_regex: entry?.use_regex ?? false,
    position: entry?.position ?? 0,
    depth: entry?.depth ?? 4,
    role: entry?.role ?? 0,
    order: entry?.order ?? 100,
    probability: entry?.probability ?? 100,
    use_probability: entry?.use_probability ?? true,
    sticky: entry?.sticky ?? 0,
    cooldown: entry?.cooldown ?? 0,
    delay: entry?.delay ?? 0,
    exclude_recursion: entry?.exclude_recursion ?? false,
    prevent_recursion: entry?.prevent_recursion ?? false,
    delay_until_recursion: entry?.delay_until_recursion ?? 0,
    group: entry?.group ?? "",
    group_weight: entry?.group_weight ?? 100,
    outlet_name: entry?.outlet_name ?? "",
  };
}

function formToPayload(form: EntryFormState): LoreEntryIn {
  return {
    comment: form.comment.trim() || "未命名条目",
    content: form.content,
    keys: splitCsv(form.keysText),
    secondary_keys: splitCsv(form.secondaryKeysText),
    enabled: form.enabled,
    constant: form.constant,
    selective: form.selective,
    selective_logic: form.selective_logic,
    use_regex: form.use_regex,
    position: form.position,
    depth: Math.max(0, Math.floor(form.depth || 0)),
    role: form.role,
    order: Math.floor(form.order || 0),
    probability: Math.max(0, Math.min(100, Math.floor(form.probability ?? 100))),
    use_probability: form.use_probability,
    sticky: Math.max(0, Math.floor(form.sticky || 0)),
    cooldown: Math.max(0, Math.floor(form.cooldown || 0)),
    delay: Math.max(0, Math.floor(form.delay || 0)),
    exclude_recursion: form.exclude_recursion,
    prevent_recursion: form.prevent_recursion,
    delay_until_recursion: Math.max(0, Math.floor(form.delay_until_recursion || 0)),
    group: form.group.trim(),
    group_weight: Math.max(1, Math.floor(form.group_weight || 100)),
    outlet_name: form.outlet_name.trim(),
  };
}

export default function Lorebooks() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedBookId = searchParams.get("book") || "";
  const [scopeFilter, setScopeFilter] = useState<string>("all");
  const [bookSearch, setBookSearch] = useState("");
  const [entrySearch, setEntrySearch] = useState("");
  const [selectedId, setSelectedId] = useState<string>(requestedBookId);

  const [creatingBook, setCreatingBook] = useState(false);
  const [newBookName, setNewBookName] = useState("");
  const [newBookDesc, setNewBookDesc] = useState("");
  const [newBookScope, setNewBookScope] = useState<"global" | "session" | "character">("global");
  const [newBookOwnerId, setNewBookOwnerId] = useState("");

  const [editingMeta, setEditingMeta] = useState(false);
  const [metaName, setMetaName] = useState("");
  const [metaDesc, setMetaDesc] = useState("");
  const [metaScope, setMetaScope] = useState<"global" | "session" | "character">("global");
  const [metaOwnerId, setMetaOwnerId] = useState("");

  const [editingEntry, setEditingEntry] = useState<{ mode: "create" | "edit"; entry?: LoreEntry } | null>(null);
  const [entryForm, setEntryForm] = useState<EntryFormState>(() => entryToForm());

  const [simOpen, setSimOpen] = useState(false);
  const [simText, setSimText] = useState("");
  const [simTurn, setSimTurn] = useState(1);
  const [simSeed, setSimSeed] = useState(42);
  const [simUserName, setSimUserName] = useState("用户");
  const [simCharName, setSimCharName] = useState("助手");
  const [simResult, setSimResult] = useState<LorebookTestOut | null>(null);

  const [deletingBook, setDeletingBook] = useState<LorebookDetail | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const importInput = useRef<HTMLInputElement>(null);

  const booksQuery = useQuery({
    queryKey: ["lorebooks"],
    queryFn: () => lorebooksApi.list(),
  });
  const charsQuery = useQuery({
    queryKey: ["characters"],
    queryFn: api.listCharacters,
  });

  const charNameById = useMemo(
    () => new Map((charsQuery.data?.items ?? []).map((c) => [c.id, c.name])),
    [charsQuery.data?.items],
  );

  const scopeBadgeText = (scope?: string, ownerId?: string | null) => {
    if (scope === "character" && ownerId) {
      return `角色 · ${charNameById.get(ownerId) || ownerId}`;
    }
    return SCOPE_LABELS[scope ?? "global"] ?? scope ?? "全局";
  };

  const filteredBooks = useMemo(() => {
    const q = bookSearch.trim().toLowerCase();
    return (booksQuery.data?.items ?? []).filter((book) => {
      if (scopeFilter !== "all" && book.scope !== scopeFilter) return false;
      const ownerName = book.owner_id ? (charNameById.get(book.owner_id) ?? "") : "";
      if (q && !`${book.name} ${book.description} ${ownerName}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [booksQuery.data?.items, scopeFilter, bookSearch, charNameById]);

  useEffect(() => {
    if (requestedBookId && requestedBookId !== selectedId) {
      setSelectedId(requestedBookId);
    }
  }, [requestedBookId]);

  useEffect(() => {
    const items = booksQuery.data?.items ?? [];
    if (!selectedId && items.length > 0) {
      setSelectedId(items[0].id);
    } else if (selectedId && items.length > 0 && !items.some((b) => b.id === selectedId)) {
      setSelectedId(items[0].id);
    }
  }, [booksQuery.data?.items, selectedId]);

  const detailQuery = useQuery({
    queryKey: ["lorebook", selectedId],
    queryFn: () => lorebooksApi.get(selectedId),
    enabled: Boolean(selectedId),
  });

  const invalidateAll = (id?: string) => {
    void queryClient.invalidateQueries({ queryKey: ["lorebooks"] });
    if (id) void queryClient.invalidateQueries({ queryKey: ["lorebook", id] });
    void queryClient.invalidateQueries({ queryKey: ["session-lorebooks"] });
    void queryClient.invalidateQueries({ queryKey: ["characters"] });
  };

  const createBook = useMutation({
    mutationFn: () =>
      lorebooksApi.create({
        name: newBookName.trim(),
        description: newBookDesc.trim(),
        scope: newBookScope,
        owner_id: newBookScope === "character" && newBookOwnerId ? newBookOwnerId : null,
        enabled: true,
      }),
    onSuccess: (created) => {
      invalidateAll(created.id);
      setSelectedId(created.id);
      setSearchParams({ book: created.id });
      setCreatingBook(false);
      setNewBookName("");
      setNewBookDesc("");
      setNewBookOwnerId("");
    },
  });

  const updateBook = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Parameters<typeof lorebooksApi.update>[1] }) =>
      lorebooksApi.update(id, patch),
    onSuccess: (updated) => {
      queryClient.setQueryData(["lorebook", updated.id], updated);
      invalidateAll(updated.id);
      setEditingMeta(false);
    },
  });

  const deleteBook = useMutation({
    mutationFn: (id: string) => lorebooksApi.delete(id),
    onSuccess: () => {
      setDeletingBook(null);
      setSelectedId("");
      setSearchParams({});
      invalidateAll();
    },
  });

  const importBook = useMutation({
    mutationFn: async (file: File) => {
      const parsed = JSON.parse(await file.text()) as unknown;
      const baseName = file.name.replace(/\.(worldinfo\.)?json$/i, "");
      return lorebooksApi.importSt(parsed, { name: baseName, scope: "global" });
    },
    onSuccess: (created) => {
      setImportError(null);
      invalidateAll(created.id);
      setSelectedId(created.id);
      setSearchParams({ book: created.id });
    },
    onError: (err) => {
      setImportError(err instanceof Error ? err.message : String(err));
    },
  });

  const saveEntry = useMutation({
    mutationFn: ({ bookId, entryId, payload }: { bookId: string; entryId?: string; payload: LoreEntryIn }) =>
      entryId ? lorebooksApi.updateEntry(bookId, entryId, payload) : lorebooksApi.addEntry(bookId, payload),
    onSuccess: () => {
      invalidateAll(selectedId);
      setEditingEntry(null);
    },
  });

  const duplicateEntry = useMutation({
    mutationFn: ({ bookId, entry }: { bookId: string; entry: LoreEntry }) => {
      const form = entryToForm(entry);
      const payload = formToPayload({ ...form, comment: `${form.comment || "条目"} (副本)` });
      return lorebooksApi.addEntry(bookId, payload);
    },
    onSuccess: () => invalidateAll(selectedId),
  });

  const batchToggleEntries = useMutation({
    mutationFn: ({ bookId, enabled }: { bookId: string; enabled: boolean }) =>
      lorebooksApi.batchToggleEntries(bookId, enabled),
    onSuccess: () => invalidateAll(selectedId),
  });

  const toggleEntry = useMutation({
    mutationFn: ({ bookId, entryId, enabled }: { bookId: string; entryId: string; enabled: boolean }) =>
      lorebooksApi.updateEntry(bookId, entryId, { enabled }),
    onSuccess: () => invalidateAll(selectedId),
  });

  const removeEntry = useMutation({
    mutationFn: ({ bookId, entryId }: { bookId: string; entryId: string }) =>
      lorebooksApi.deleteEntry(bookId, entryId),
    onSuccess: () => invalidateAll(selectedId),
  });

  const runSim = useMutation({
    mutationFn: () => {
      const parsedMsgs = parseSimMessages(simText);
      return lorebooksApi.test(selectedId, {
        messages: parsedMsgs,
        text: "",
        current_turn: simTurn,
        seed: simSeed,
        extra_scan_text: "",
        user_name: simUserName.trim() || "用户",
        char_name: simCharName.trim() || "助手",
      });
    },
    onSuccess: (data) => setSimResult(data),
  });

  const detail = detailQuery.data;
  const visibleEntries = useMemo(() => {
    const q = entrySearch.trim().toLowerCase();
    return (detail?.entries ?? []).filter((entry) => {
      if (!q) return true;
      return `${entry.comment} ${(entry.keys ?? []).join(" ")} ${entry.content}`.toLowerCase().includes(q);
    });
  }, [detail?.entries, entrySearch]);

  const openCreateEntry = () => {
    setEntryForm(entryToForm());
    saveEntry.reset();
    setEditingEntry({ mode: "create" });
  };

  const openEditEntry = (entry: LoreEntry) => {
    setEntryForm(entryToForm(entry));
    saveEntry.reset();
    setEditingEntry({ mode: "edit", entry });
  };

  const openEditMeta = () => {
    if (!detail) return;
    setMetaName(detail.name);
    setMetaDesc(detail.description ?? "");
    setMetaScope((detail.scope === "character" || detail.scope === "session" ? detail.scope : "global"));
    setMetaOwnerId(detail.owner_id ?? "");
    updateBook.reset();
    setEditingMeta(true);
  };

  return (
    <section className="mx-auto max-w-6xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title flex items-center gap-2"><BookOpen size={22} />世界书（Lorebook）</h1>
          <p className="mt-1 text-sm text-ui-dim">
            按关键词、递归扫描、@D 深度、Outlet 出口与粘性/冷却动态注入设定。完整兼容 SillyTavern World Info JSON 与角色卡内嵌世界书。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn subtle" disabled={importBook.isPending} onClick={() => importInput.current?.click()}>
            <Upload size={15} />{importBook.isPending ? "导入中…" : "导入酒馆 JSON"}
          </button>
          <input
            ref={importInput}
            type="file"
            accept=".json"
            className="hidden"
            aria-label="导入世界书 JSON"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) importBook.mutate(file);
            }}
          />
          <button type="button" className="btn primary" onClick={() => { createBook.reset(); setCreatingBook(true); }}>
            <Plus size={15} />新建世界书
          </button>
        </div>
      </header>

      {importError && <p className="error-banner">{importError}</p>}
      {booksQuery.error && <p className="error-banner">世界书加载失败：{booksQuery.error.message}</p>}

      <div className="grid gap-4 lg:grid-cols-[290px_minmax(0,1fr)]">
        {/* Left column: book list */}
        <aside className="space-y-3 rounded-xl border border-ui-line bg-ui-panel p-3">
          <div className="flex flex-wrap gap-1 text-xs">
            {[
              { id: "all", label: "全部" },
              { id: "global", label: "全局" },
              { id: "character", label: "角色" },
              { id: "session", label: "会话" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`btn text-xs !px-2.5 !py-1 ${scopeFilter === tab.id ? "primary" : "subtle"}`}
                onClick={() => setScopeFilter(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="sidebar-search !mb-0">
            <Search size={14} />
            <input
              aria-label="搜索世界书"
              placeholder="筛选世界书或角色名…"
              value={bookSearch}
              onChange={(e) => setBookSearch(e.target.value)}
            />
          </div>
          <div className="space-y-1.5 max-h-[65vh] overflow-y-auto pr-0.5">
            {booksQuery.isLoading && <p className="p-3 text-xs text-ui-dim">加载中…</p>}
            {filteredBooks.map((book) => {
              const active = book.id === selectedId;
              return (
                <button
                  key={book.id}
                  type="button"
                  onClick={() => { setSelectedId(book.id); setSearchParams({ book: book.id }); }}
                  className={`w-full rounded-lg border p-2.5 text-left transition ${
                    active ? "border-ui-accent bg-ui-bg" : "border-ui-line/60 bg-ui-bg/40 hover:border-ui-line"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <strong className="truncate text-sm text-ui-ink">{book.name}</strong>
                    <span className={`badge text-[10px] shrink-0 ${book.enabled ? "" : "opacity-50"}`}>
                      {scopeBadgeText(book.scope, book.owner_id)}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-ui-dim">
                    <span>{book.enabled_entry_count ?? 0} / {book.entry_count ?? 0} 条启用</span>
                    <span>{book.enabled ? "已开启" : "已停用"}</span>
                  </div>
                </button>
              );
            })}
            {!booksQuery.isLoading && filteredBooks.length === 0 && (
              <p className="p-4 text-center text-xs text-ui-dim">暂无世界书，可新建或导入酒馆 World Info JSON。</p>
            )}
          </div>
        </aside>

        {/* Right column: detail & entries */}
        <div className="space-y-4 rounded-xl border border-ui-line bg-ui-panel p-4">
          {!selectedId ? (
            <p className="py-12 text-center text-sm text-ui-dim">选择左侧世界书以查看和编辑条目。</p>
          ) : detailQuery.isLoading ? (
            <p className="py-12 text-center text-sm text-ui-dim">正在加载世界书…</p>
          ) : !detail ? (
            <p className="py-12 text-center text-sm text-ui-dim">世界书不存在或已被删除。</p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ui-line pb-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-semibold text-ui-ink">{detail.name}</h2>
                    <span className="badge">{scopeBadgeText(detail.scope, detail.owner_id)}</span>
                    <label className="flex items-center gap-1.5 text-xs text-ui-dim cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(detail.enabled)}
                        onChange={(e) => updateBook.mutate({ id: detail.id, patch: { enabled: e.target.checked } })}
                      />
                      <span>全局启用</span>
                    </label>
                  </div>
                  {detail.description && <p className="text-xs text-ui-dim">{detail.description}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="btn subtle text-xs" onClick={openEditMeta}>
                    <Settings2 size={14} />编辑信息
                  </button>
                  <button
                    type="button"
                    className="btn subtle text-xs"
                    onClick={() => {
                      setSimResult(null);
                      if (detail.scope === "character" && detail.owner_id) {
                        setSimCharName(charNameById.get(detail.owner_id) || "助手");
                      }
                      setSimOpen(true);
                    }}
                  >
                    <FlaskConical size={14} />触发模拟器
                  </button>
                  <a className="btn subtle text-xs" href={`/api/lorebooks/${detail.id}/export`} download>
                    <Download size={14} />导出 ST JSON
                  </a>
                  <button type="button" className="btn danger text-xs" onClick={() => setDeletingBook(detail)}>
                    <Trash2 size={14} />删除
                  </button>
                </div>
              </div>

              {/* Book-level config — keyed by detail.id so switching books resets input defaults cleanly */}
              <details key={detail.id} className="rounded-lg border border-ui-line bg-ui-bg/50 px-3 py-2 text-xs">
                <summary className="cursor-pointer font-medium text-ui-dim select-none">
                  扫描与预算配置（扫描深度 {detail.config?.scan_depth ?? 4} · 预算 {detail.config?.token_budget ?? 2048} tok · {detail.config?.recursive_scanning ? `递归 ${detail.config?.max_recursion_steps ?? 3} 层` : "关闭递归"}）
                </summary>
                <div className="mt-3 grid gap-3 sm:grid-cols-4">
                  <label className="field">
                    扫描深度（楼层数）
                    <input
                      type="number"
                      min={0}
                      max={200}
                      defaultValue={detail.config?.scan_depth ?? 4}
                      onBlur={(e) =>
                        updateBook.mutate({
                          id: detail.id,
                          patch: { config: mergeBookConfig(detail.config, { scan_depth: Math.max(0, Number(e.target.value) || 0) }) },
                        })
                      }
                    />
                  </label>
                  <label className="field">
                    Token 预算上限（0=不限）
                    <input
                      type="number"
                      min={0}
                      max={1000000}
                      defaultValue={detail.config?.token_budget ?? 2048}
                      onBlur={(e) =>
                        updateBook.mutate({
                          id: detail.id,
                          patch: { config: mergeBookConfig(detail.config, { token_budget: Math.max(0, Number(e.target.value) || 0) }) },
                        })
                      }
                    />
                  </label>
                  <label className="field">
                    最大递归层数
                    <input
                      type="number"
                      min={0}
                      max={10}
                      defaultValue={detail.config?.max_recursion_steps ?? 3}
                      onBlur={(e) =>
                        updateBook.mutate({
                          id: detail.id,
                          patch: { config: mergeBookConfig(detail.config, { max_recursion_steps: Math.max(0, Math.min(10, Number(e.target.value) || 0)) }) },
                        })
                      }
                    />
                  </label>
                  <div className="flex flex-col justify-center gap-1.5 pt-1">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(detail.config?.recursive_scanning)}
                        onChange={(e) =>
                          updateBook.mutate({
                            id: detail.id,
                            patch: { config: mergeBookConfig(detail.config, { recursive_scanning: e.target.checked }) },
                          })
                        }
                      />
                      <span>开启递归扫描</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(detail.config?.include_character_fields)}
                        onChange={(e) =>
                          updateBook.mutate({
                            id: detail.id,
                            patch: { config: mergeBookConfig(detail.config, { include_character_fields: e.target.checked }) },
                          })
                        }
                      />
                      <span>同时扫描角色卡字段</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(detail.config?.case_sensitive)}
                        onChange={(e) =>
                          updateBook.mutate({
                            id: detail.id,
                            patch: { config: mergeBookConfig(detail.config, { case_sensitive: e.target.checked }) },
                          })
                        }
                      />
                      <span>默认区分大小写</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(detail.config?.match_whole_words)}
                        onChange={(e) =>
                          updateBook.mutate({
                            id: detail.id,
                            patch: { config: mergeBookConfig(detail.config, { match_whole_words: e.target.checked }) },
                          })
                        }
                      />
                      <span>英文默认全词匹配</span>
                    </label>
                  </div>
                </div>
              </details>

              {/* Entry toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="sidebar-search !mb-0 flex-1 max-w-sm">
                  <Search size={14} />
                  <input
                    aria-label="筛选条目"
                    placeholder="按标题、关键词或正文筛选条目…"
                    value={entrySearch}
                    onChange={(e) => setEntrySearch(e.target.value)}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {(detail.entries?.length ?? 0) > 0 && (
                    <>
                      <button
                        type="button"
                        className="btn subtle text-xs"
                        disabled={batchToggleEntries.isPending}
                        onClick={() => batchToggleEntries.mutate({ bookId: detail.id, enabled: true })}
                      >
                        全部启用
                      </button>
                      <button
                        type="button"
                        className="btn subtle text-xs"
                        disabled={batchToggleEntries.isPending}
                        onClick={() => batchToggleEntries.mutate({ bookId: detail.id, enabled: false })}
                      >
                        全部停用
                      </button>
                    </>
                  )}
                  <button type="button" className="btn primary text-xs" onClick={openCreateEntry}>
                    <Plus size={14} />新增条目
                  </button>
                </div>
              </div>

              {/* Entry list */}
              <div className="space-y-2">
                {visibleEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className={`rounded-lg border p-3 transition ${
                      entry.enabled ? "border-ui-line bg-ui-bg/60" : "border-ui-line/50 bg-ui-bg/20 opacity-65"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="checkbox"
                        aria-label={`启用 ${entry.comment}`}
                        checked={Boolean(entry.enabled)}
                        onChange={(e) => toggleEntry.mutate({ bookId: detail.id, entryId: entry.id, enabled: e.target.checked })}
                      />
                      <strong className="text-sm text-ui-ink">{entry.comment || "未命名条目"}</strong>
                      {entry.constant && <span className="badge">常驻 (Constant)</span>}
                      <span className="badge">{posShortLabel(entry)}</span>
                      <span className="badge font-mono">order={entry.order ?? 100}</span>
                      {(entry.probability ?? 100) < 100 && <span className="badge">{entry.probability}%</span>}
                      {(entry.sticky ?? 0) > 0 && <span className="badge">粘性 {entry.sticky}</span>}
                      {(entry.cooldown ?? 0) > 0 && <span className="badge">冷却 {entry.cooldown}</span>}
                      {entry.group && <span className="badge">互斥组:{entry.group}</span>}
                      <div className="ml-auto flex items-center gap-1.5">
                        <button type="button" className="copy-button" onClick={() => openEditEntry(entry)}>
                          <Pencil size={13} />编辑
                        </button>
                        <button
                          type="button"
                          className="copy-button"
                          disabled={duplicateEntry.isPending}
                          onClick={() => duplicateEntry.mutate({ bookId: detail.id, entry })}
                        >
                          <Copy size={13} />复制
                        </button>
                        <button
                          type="button"
                          className="copy-button text-red-400"
                          onClick={() => removeEntry.mutate({ bookId: detail.id, entryId: entry.id })}
                        >
                          <Trash2 size={13} />删除
                        </button>
                      </div>
                    </div>
                    {(entry.keys?.length ?? 0) > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1 text-[11px]">
                        {entry.keys!.map((k, idx) => (
                          <span key={idx} className="rounded bg-ui-panel px-1.5 py-0.5 font-mono text-ui-dim border border-ui-line/60">
                            {k}
                          </span>
                        ))}
                      </div>
                    )}
                    <p className="mt-1.5 line-clamp-2 whitespace-pre-wrap text-xs leading-5 text-ui-dim">
                      {entry.content}
                    </p>
                  </div>
                ))}
                {visibleEntries.length === 0 && (
                  <p className="py-8 text-center text-xs text-ui-dim">
                    {entrySearch ? "没有匹配的条目。" : "该世界书还没有条目，点击「新增条目」开始编写。"}
                  </p>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Create Book Dialog */}
      {creatingBook && (
        <Dialog title="新建世界书" onClose={() => !createBook.isPending && setCreatingBook(false)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (newBookName.trim()) createBook.mutate();
            }}
          >
            <label className="field">
              名称
              <input value={newBookName} maxLength={200} autoFocus onChange={(e) => setNewBookName(e.target.value)} placeholder="例如：中土世界编年史" />
            </label>
            <label className="field">
              作用域
              <select
                className="rounded-lg border border-ui-line bg-ui-bg px-3 py-2 text-sm text-ui-ink"
                value={newBookScope}
                onChange={(e) => setNewBookScope(e.target.value as "global" | "session" | "character")}
              >
                <option value="global">全局（默认对所有对话生效，可在单会话中覆盖关闭）</option>
                <option value="session">会话私用（仅在手动绑定到指定对话时生效）</option>
                <option value="character">角色专属（仅当绑定角色在当前会话在场时自动生效）</option>
              </select>
            </label>
            {newBookScope === "character" && (
              <label className="field">
                所属角色卡
                <select
                  className="rounded-lg border border-ui-line bg-ui-bg px-3 py-2 text-sm text-ui-ink"
                  value={newBookOwnerId}
                  onChange={(e) => setNewBookOwnerId(e.target.value)}
                >
                  <option value="">请选择角色卡…</option>
                  {(charsQuery.data?.items ?? []).map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              简介（可选）
              <textarea rows={2} value={newBookDesc} onChange={(e) => setNewBookDesc(e.target.value)} placeholder="说明该世界书适用的题材或设定范围…" />
            </label>
            {createBook.error && <p className="error-banner">{createBook.error.message}</p>}
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setCreatingBook(false)}>取消</button>
              <button
                type="submit"
                className="btn primary"
                disabled={!newBookName.trim() || (newBookScope === "character" && !newBookOwnerId) || createBook.isPending}
              >
                {createBook.isPending ? "创建中…" : "创建"}
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {/* Edit Book Metadata Dialog */}
      {editingMeta && detail && (
        <Dialog title="编辑世界书信息" onClose={() => !updateBook.isPending && setEditingMeta(false)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!metaName.trim()) return;
              updateBook.mutate({
                id: detail.id,
                patch: {
                  name: metaName.trim(),
                  description: metaDesc.trim(),
                  scope: metaScope,
                  owner_id: metaScope === "character" && metaOwnerId ? metaOwnerId : null,
                },
              });
            }}
          >
            <label className="field">
              名称
              <input value={metaName} maxLength={200} autoFocus onChange={(e) => setMetaName(e.target.value)} />
            </label>
            <label className="field">
              作用域
              <select
                className="rounded-lg border border-ui-line bg-ui-bg px-3 py-2 text-sm text-ui-ink"
                value={metaScope}
                onChange={(e) => setMetaScope(e.target.value as "global" | "session" | "character")}
              >
                <option value="global">全局</option>
                <option value="session">会话私用</option>
                <option value="character">角色专属</option>
              </select>
            </label>
            {metaScope === "character" && (
              <label className="field">
                所属角色卡
                <select
                  className="rounded-lg border border-ui-line bg-ui-bg px-3 py-2 text-sm text-ui-ink"
                  value={metaOwnerId}
                  onChange={(e) => setMetaOwnerId(e.target.value)}
                >
                  <option value="">请选择角色卡…</option>
                  {(charsQuery.data?.items ?? []).map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              简介
              <textarea rows={2} value={metaDesc} onChange={(e) => setMetaDesc(e.target.value)} />
            </label>
            {updateBook.error && <p className="error-banner">{updateBook.error.message}</p>}
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setEditingMeta(false)}>取消</button>
              <button
                type="submit"
                className="btn primary"
                disabled={!metaName.trim() || (metaScope === "character" && !metaOwnerId) || updateBook.isPending}
              >
                {updateBook.isPending ? "保存中…" : "保存修改"}
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {/* Entry Editor Dialog */}
      {editingEntry && detail && (
        <Dialog
          title={editingEntry.mode === "create" ? "新增世界书条目" : "编辑世界书条目"}
          wide
          onClose={() => !saveEntry.isPending && setEditingEntry(null)}
        >
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              saveEntry.mutate({
                bookId: detail.id,
                entryId: editingEntry.entry?.id,
                payload: formToPayload(entryForm),
              });
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="field">
                条目标题（comment）
                <input
                  value={entryForm.comment}
                  onChange={(e) => setEntryForm({ ...entryForm, comment: e.target.value })}
                  placeholder="例如：黄金树与交界地"
                />
              </label>
              <label className="field">
                插入位置（position）
                <select
                  className="rounded-lg border border-ui-line bg-ui-bg px-3 py-2 text-sm text-ui-ink"
                  value={entryForm.position}
                  onChange={(e) => setEntryForm({ ...entryForm, position: Number(e.target.value) })}
                >
                  {POSITION_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>
            </div>

            {entryForm.position === 4 && (
              <div className="grid gap-3 sm:grid-cols-2 rounded-lg border border-ui-line bg-ui-bg/50 p-3">
                <label className="field">
                  注入深度（@D Depth，0 = 末尾）
                  <input
                    type="number"
                    min={0}
                    max={500}
                    value={entryForm.depth}
                    onChange={(e) => setEntryForm({ ...entryForm, depth: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  注入角色（role）
                  <select
                    className="rounded-lg border border-ui-line bg-ui-bg px-3 py-2 text-sm text-ui-ink"
                    value={entryForm.role}
                    onChange={(e) => setEntryForm({ ...entryForm, role: Number(e.target.value) })}
                  >
                    {ROLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>
              </div>
            )}

            {entryForm.position === 7 && (
              <label className="field">
                Outlet 名称（在预设中用 <code>{"{{outlet::名称}}"}</code> 引用）
                <input
                  value={entryForm.outlet_name}
                  onChange={(e) => setEntryForm({ ...entryForm, outlet_name: e.target.value })}
                  placeholder="例如：world_status"
                />
              </label>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="field">
                主关键词（逗号或换行分隔，支持 <code>/regex/i</code> 与 <code>{"{{char}}/{{user}}"}</code>）
                <input
                  value={entryForm.keysText}
                  onChange={(e) => setEntryForm({ ...entryForm, keysText: e.target.value })}
                  placeholder="黄金树, 交界地, /褪色者/i"
                />
              </label>
              <label className="field">
                辅助关键词（secondary keys，可选）
                <input
                  value={entryForm.secondaryKeysText}
                  onChange={(e) => setEntryForm({ ...entryForm, secondaryKeysText: e.target.value })}
                  placeholder="可选过滤词"
                />
              </label>
            </div>

            <label className="field">
              设定正文（content，支持 <code>{"{{char}}"}</code> / <code>{"{{user}}"}</code> 动态替换）
              <textarea
                rows={7}
                value={entryForm.content}
                onChange={(e) => setEntryForm({ ...entryForm, content: e.target.value })}
                placeholder="触发后注入到 Prompt 的设定文本…"
              />
            </label>

            <div className="flex flex-wrap gap-4 text-xs">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={entryForm.enabled} onChange={(e) => setEntryForm({ ...entryForm, enabled: e.target.checked })} />
                <span>启用条目</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={entryForm.constant} onChange={(e) => setEntryForm({ ...entryForm, constant: e.target.checked })} />
                <span>常驻触发（Constant，忽略关键词）</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={entryForm.use_regex} onChange={(e) => setEntryForm({ ...entryForm, use_regex: e.target.checked })} />
                <span>全部关键词作为正则</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={entryForm.exclude_recursion} onChange={(e) => setEntryForm({ ...entryForm, exclude_recursion: e.target.checked })} />
                <span>不参与递归被触发</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={entryForm.prevent_recursion} onChange={(e) => setEntryForm({ ...entryForm, prevent_recursion: e.target.checked })} />
                <span>本条目内容不触发下级递归</span>
              </label>
            </div>

            <details className="rounded-lg border border-ui-line bg-ui-bg/40 p-3 text-xs">
              <summary className="cursor-pointer font-medium text-ui-dim select-none">高级参数（顺序、概率、粘性/冷却、互斥组、辅词逻辑）</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <label className="field">
                  插入顺序（order）
                  <input type="number" value={entryForm.order} onChange={(e) => setEntryForm({ ...entryForm, order: Number(e.target.value) })} />
                </label>
                <label className="field">
                  触发概率（0-100%）
                  <input type="number" min={0} max={100} value={entryForm.probability} onChange={(e) => setEntryForm({ ...entryForm, probability: Number(e.target.value) })} />
                </label>
                <label className="field">
                  辅助词逻辑
                  <select
                    className="rounded-lg border border-ui-line bg-ui-bg px-2 py-2 text-xs text-ui-ink"
                    value={entryForm.selective_logic}
                    onChange={(e) => setEntryForm({ ...entryForm, selective_logic: Number(e.target.value) })}
                  >
                    {LOGIC_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  粘性保持轮数（sticky）
                  <input type="number" min={0} value={entryForm.sticky} onChange={(e) => setEntryForm({ ...entryForm, sticky: Number(e.target.value) })} />
                </label>
                <label className="field">
                  冷却轮数（cooldown）
                  <input type="number" min={0} value={entryForm.cooldown} onChange={(e) => setEntryForm({ ...entryForm, cooldown: Number(e.target.value) })} />
                </label>
                <label className="field">
                  延迟生效轮数（delay）
                  <input type="number" min={0} value={entryForm.delay} onChange={(e) => setEntryForm({ ...entryForm, delay: Number(e.target.value) })} />
                </label>
                <label className="field">
                  互斥组（group）
                  <input value={entryForm.group} onChange={(e) => setEntryForm({ ...entryForm, group: e.target.value })} placeholder="同组仅保留 1 条" />
                </label>
                <label className="field">
                  互斥权重（group_weight）
                  <input type="number" min={1} value={entryForm.group_weight} onChange={(e) => setEntryForm({ ...entryForm, group_weight: Number(e.target.value) })} />
                </label>
                <label className="field">
                  延后至递归第 N 层
                  <input type="number" min={0} max={10} value={entryForm.delay_until_recursion} onChange={(e) => setEntryForm({ ...entryForm, delay_until_recursion: Number(e.target.value) })} />
                </label>
              </div>
            </details>

            {saveEntry.error && <p className="error-banner">{saveEntry.error.message}</p>}
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setEditingEntry(null)}>取消</button>
              <button type="submit" className="btn primary" disabled={saveEntry.isPending}>
                {saveEntry.isPending ? "保存中…" : "保存条目"}
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {/* Trigger Simulator Dialog */}
      {simOpen && detail && (
        <Dialog title={`触发模拟器 · ${detail.name}`} wide onClose={() => setSimOpen(false)}>
          <div className="space-y-4">
            <label className="field">
              测试对话文本（支持多轮前缀，如 <code>user: ...</code> / <code>assistant: ...</code>）
              <textarea
                rows={4}
                value={simText}
                onChange={(e) => setSimText(e.target.value)}
                placeholder={"user: 我们去看看黄金树吧\nassistant: 那棵古树就在山谷尽头。"}
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-4 items-end">
              <label className="field">
                当前轮数
                <input type="number" min={1} value={simTurn} onChange={(e) => setSimTurn(Math.max(1, Number(e.target.value) || 1))} />
              </label>
              <label className="field">
                随机种子
                <input type="number" value={simSeed} onChange={(e) => setSimSeed(Number(e.target.value) || 42)} />
              </label>
              <label className="field">
                {"{{user}} 名称"}
                <input value={simUserName} onChange={(e) => setSimUserName(e.target.value)} />
              </label>
              <label className="field">
                {"{{char}} 名称"}
                <input value={simCharName} onChange={(e) => setSimCharName(e.target.value)} />
              </label>
            </div>
            <div>
              <button type="button" className="btn primary" disabled={runSim.isPending} onClick={() => runSim.mutate()}>
                <FlaskConical size={14} />{runSim.isPending ? "计算中…" : "运行触发模拟"}
              </button>
            </div>
            {runSim.error && <p className="error-banner">{runSim.error.message}</p>}
            {simResult && (() => {
              const trace = (simResult.trace ?? {}) as Record<string, unknown>;
              const activated = (Array.isArray(trace.activated) ? trace.activated : []) as Record<string, unknown>[];
              const dropped = (Array.isArray(trace.dropped_by_budget) ? trace.dropped_by_budget : []) as Record<string, unknown>[];
              const skippedDelay = (Array.isArray(trace.skipped_by_delay) ? trace.skipped_by_delay : []) as Record<string, unknown>[];
              const skippedGroup = (Array.isArray(trace.skipped_by_group) ? trace.skipped_by_group : []) as Record<string, unknown>[];
              const skippedProb = (Array.isArray(trace.skipped_by_probability) ? trace.skipped_by_probability : []) as Record<string, unknown>[];
              const outlets = simResult.outlets ?? {};
              return (
                <div className="space-y-3 rounded-lg border border-ui-line bg-ui-bg p-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="badge">已触发 {activated.length} 条</span>
                    {dropped.length > 0 && <span className="badge text-orange-400">超预算截断 {dropped.length} 条</span>}
                    {skippedDelay.length > 0 && <span className="badge">延迟跳过 {skippedDelay.length} 条</span>}
                    {skippedGroup.length > 0 && <span className="badge">互斥跳过 {skippedGroup.length} 条</span>}
                    {skippedProb.length > 0 && <span className="badge">概率未中 {skippedProb.length} 条</span>}
                    <span className="badge">
                      预算 {String(trace.tokens_used ?? 0)} / {String(trace.token_budget || "∞")} tok
                    </span>
                    <span className="badge">递归 {String(trace.recursion_steps_used ?? 0)} 层</span>
                  </div>
                  {activated.length > 0 ? (
                    <ul className="space-y-1">
                      {activated.map((item, idx) => (
                        <li key={idx} className="flex flex-wrap items-center gap-2 rounded border border-ui-line/60 bg-ui-panel px-2.5 py-1.5">
                          <strong>{String(item.title ?? "条目")}</strong>
                          <span className="badge">{String(item.reason ?? "")}</span>
                          {Boolean(item.matched_key) && <span className="font-mono text-ui-dim">命中: {String(item.matched_key)}</span>}
                          <span className="ml-auto font-mono text-ui-dim">order={String(item.order ?? 100)} · ~{String(item.tokens ?? 0)} tok</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-ui-dim">没有条目被触发。</p>
                  )}
                  {(simResult.before_char?.length || simResult.after_char?.length || simResult.depth_injections?.length || Object.keys(outlets).length > 0) && (
                    <details className="rounded border border-ui-line bg-ui-panel p-2.5" open>
                      <summary className="cursor-pointer font-medium text-ui-ink select-none">展开查看实际注入内容预览</summary>
                      <div className="mt-2 space-y-2">
                        {(simResult.before_char?.length ?? 0) > 0 && (
                          <div>
                            <span className="badge mb-1">角色前 (before_char)</span>
                            <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded bg-ui-bg p-2 font-mono text-[11px]">{simResult.before_char!.join("\n\n")}</pre>
                          </div>
                        )}
                        {(simResult.after_char?.length ?? 0) > 0 && (
                          <div>
                            <span className="badge mb-1">角色后 (after_char)</span>
                            <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded bg-ui-bg p-2 font-mono text-[11px]">{simResult.after_char!.join("\n\n")}</pre>
                          </div>
                        )}
                        {(simResult.depth_injections?.length ?? 0) > 0 && (
                          <div>
                            <span className="badge mb-1">@D 深度注入</span>
                            <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded bg-ui-bg p-2 font-mono text-[11px]">
                              {simResult.depth_injections!.map((d) => `[@D${String(d.depth)} ${String(d.role)} order=${String(d.order)}]\n${String(d.content)}`).join("\n\n")}
                            </pre>
                          </div>
                        )}
                        {Object.keys(outlets).length > 0 && (
                          <div>
                            <span className="badge mb-1">Outlet 出口</span>
                            <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded bg-ui-bg p-2 font-mono text-[11px]">
                              {Object.entries(outlets).map(([k, vals]) => `{{outlet::${k}}}\n${vals.join("\n\n")}`).join("\n\n")}
                            </pre>
                          </div>
                        )}
                      </div>
                    </details>
                  )}
                </div>
              );
            })()}
          </div>
        </Dialog>
      )}

      {/* Delete confirmation */}
      {deletingBook && (
        <Dialog title="删除世界书" onClose={() => !deleteBook.isPending && setDeletingBook(null)}>
          <p className="text-sm text-ui-dim leading-7">
            确认删除世界书「{deletingBook.name}」及其全部 {deletingBook.entry_count ?? 0} 条设定？此操作不可撤销。
          </p>
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setDeletingBook(null)}>取消</button>
            <button type="button" className="btn danger" disabled={deleteBook.isPending} onClick={() => deleteBook.mutate(deletingBook.id)}>
              {deleteBook.isPending ? "删除中…" : "确认删除"}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
