import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Copy, Download, FlaskConical, Pencil, Plus, Search, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Dialog } from "../components/Dialog";
import { Select } from "../components/Select";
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
    } else if (selectedId && !booksQuery.isFetching && items.length > 0 && !items.some((b) => b.id === selectedId)) {
      // While refetching, the list is out of date: a book that was just created or imported is not in it yet.
      setSelectedId(items[0].id);
    }
  }, [booksQuery.data?.items, booksQuery.isFetching, selectedId]);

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
    <section className="page page-fill">
      <header className="page-header">
        <div className="page-heading">
          <h1 className="page-title">世界书</h1>
          <p className="page-description">
            按关键词、递归扫描、@D 深度、Outlet 出口与粘性/冷却动态注入设定。完整兼容 SillyTavern World Info JSON 与角色卡内嵌世界书。
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn" disabled={importBook.isPending} onClick={() => importInput.current?.click()}>
            <Upload size={16} />{importBook.isPending ? "导入中…" : "导入酒馆 JSON"}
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
            <Plus size={16} />新建世界书
          </button>
        </div>
      </header>

      {importError && <p className="error-banner notice">{importError}</p>}
      {booksQuery.error && <p className="error-banner notice">世界书加载失败：{booksQuery.error.message}</p>}

      <div className="materials-split is-stacking">
        {/* Left column: book list */}
        <aside className="materials-master" aria-label="世界书列表">
          <div className="materials-master-tools">
            <div className="segmented-tabs w-full" role="tablist" aria-label="按作用域筛选世界书">
              {[
                { id: "all", label: "全部" },
                { id: "global", label: "全局" },
                { id: "character", label: "角色" },
                { id: "session", label: "会话" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={scopeFilter === tab.id}
                  className={scopeFilter === tab.id ? "is-active" : ""}
                  onClick={() => setScopeFilter(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="materials-master-search">
              <Search size={15} />
              <input
                aria-label="搜索世界书"
                placeholder="筛选世界书或角色名…"
                value={bookSearch}
                onChange={(e) => setBookSearch(e.target.value)}
              />
            </div>
          </div>
          <ul className="materials-master-list">
            {booksQuery.isLoading && <li className="form-note p-3">加载中…</li>}
            {filteredBooks.map((book) => {
              const active = book.id === selectedId;
              return (
                <li key={book.id} className={`materials-list-item ${active ? "is-selected" : ""}`}>
                  <button
                    type="button"
                    aria-current={active ? "true" : undefined}
                    onClick={() => { setSelectedId(book.id); setSearchParams({ book: book.id }); }}
                    className="materials-item-select"
                  >
                    <span className="block min-w-0 flex-1">
                      <span className="materials-item-title">
                        <strong>{book.name}</strong>
                        {!book.enabled && <span className="badge">已停用</span>}
                      </span>
                      <span className="materials-item-facts block">
                        {scopeBadgeText(book.scope, book.owner_id)} · {book.enabled_entry_count ?? 0} / {book.entry_count ?? 0} 条启用
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
            {!booksQuery.isLoading && filteredBooks.length === 0 && (
              <li className="form-note p-4 text-center">暂无世界书，可新建或导入酒馆 World Info JSON。</li>
            )}
          </ul>
        </aside>

        {/* Right column: detail & entries */}
        <div className="materials-detail">
          {!selectedId ? (
            <div className="materials-detail-empty">
              <BookOpen size={28} strokeWidth={1.5} />
              <p>选择左侧世界书以查看和编辑条目。</p>
            </div>
          ) : detailQuery.isLoading ? (
            <p className="materials-detail-empty" role="status">正在加载世界书…</p>
          ) : !detail ? (
            <p className="materials-detail-empty">世界书不存在或已被删除。</p>
          ) : (
            <>
              <div className="materials-editor-header">
                <div className="materials-editor-title">
                  <h2>{detail.name}</h2>
                  <span className="badge">{scopeBadgeText(detail.scope, detail.owner_id)}</span>
                  <label className="inline-flex cursor-pointer items-center gap-2 whitespace-nowrap text-[13px] text-ui-dim">
                    <input
                      type="checkbox"
                      role="switch"
                      className="ui-switch"
                      checked={Boolean(detail.enabled)}
                      onChange={(e) => updateBook.mutate({ id: detail.id, patch: { enabled: e.target.checked } })}
                    />
                    <span>{detail.enabled ? "全局已启用" : "全局已停用"}</span>
                  </label>
                </div>
                <div className="materials-editor-actions">
                  <button
                    type="button"
                    className="btn subtle btn-sm"
                    onClick={() => {
                      setSimResult(null);
                      if (detail.scope === "character" && detail.owner_id) {
                        setSimCharName(charNameById.get(detail.owner_id) || "助手");
                      }
                      setSimOpen(true);
                    }}
                  >
                    <FlaskConical size={15} />触发模拟器
                  </button>
                  <button type="button" className="icon-button" aria-label="编辑信息" title="编辑信息" onClick={openEditMeta}>
                    <Pencil size={16} />
                  </button>
                  <a className="icon-button" aria-label="导出 ST JSON" title="导出 ST JSON" href={`/api/lorebooks/${detail.id}/export`} download>
                    <Download size={16} />
                  </a>
                  <button type="button" className="icon-button is-destructive" aria-label="删除世界书" title="删除世界书" onClick={() => setDeletingBook(detail)}>
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>

              <div className="materials-editor-scroll is-flush">
                {detail.description && <p className="detail-lead">{detail.description}</p>}

                {/* Book-level config — keyed by detail.id so switching books resets input defaults cleanly */}
                <details key={detail.id} className="detail-disclosure">
                  <summary>
                    扫描与预算配置
                    <span>扫描深度 {detail.config?.scan_depth ?? 4} · 预算 {detail.config?.token_budget ?? 2048} tokens · {detail.config?.recursive_scanning ? `递归 ${detail.config?.max_recursion_steps ?? 3} 层` : "关闭递归"}</span>
                  </summary>
                  <div className="fields-fit pt-4">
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
                    <div className="checks-fit">
                      <label className="check-row">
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
                      <label className="check-row">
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
                      <label className="check-row">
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
                      <label className="check-row">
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
                <div className="detail-toolbar">
                  <div className="materials-master-search">
                    <Search size={15} />
                    <input
                      aria-label="筛选条目"
                      placeholder="按标题、关键词或正文筛选条目…"
                      value={entrySearch}
                      onChange={(e) => setEntrySearch(e.target.value)}
                    />
                  </div>
                  {(detail.entries?.length ?? 0) > 0 && (
                    <>
                      <button
                        type="button"
                        className="btn subtle btn-sm"
                        disabled={batchToggleEntries.isPending}
                        onClick={() => batchToggleEntries.mutate({ bookId: detail.id, enabled: true })}
                      >
                        全部启用
                      </button>
                      <button
                        type="button"
                        className="btn subtle btn-sm"
                        disabled={batchToggleEntries.isPending}
                        onClick={() => batchToggleEntries.mutate({ bookId: detail.id, enabled: false })}
                      >
                        全部停用
                      </button>
                    </>
                  )}
                  <button type="button" className="btn btn-sm" onClick={openCreateEntry}>
                    <Plus size={15} />新增条目
                  </button>
                </div>

                {/* Entry list */}
                {visibleEntries.length > 0 ? (
                  <ul className="row-list is-flush">
                    {visibleEntries.map((entry) => (
                      <li key={entry.id} className={`row-item ${entry.enabled ? "" : "is-off"}`}>
                        <input
                          type="checkbox"
                          aria-label={`启用 ${entry.comment}`}
                          checked={Boolean(entry.enabled)}
                          onChange={(e) => toggleEntry.mutate({ bookId: detail.id, entryId: entry.id, enabled: e.target.checked })}
                        />
                        <div className="row-item-body">
                          <div className="row-item-title">
                            <button type="button" className="row-item-open" onClick={() => openEditEntry(entry)}>
                              <strong>{entry.comment || "未命名条目"}</strong>
                            </button>
                            {entry.constant && <span className="badge badge-accent">常驻</span>}
                            <span className="row-item-facts">
                              {[
                                posShortLabel(entry),
                                `顺序 ${entry.order ?? 100}`,
                                (entry.probability ?? 100) < 100 && `概率 ${entry.probability}%`,
                                (entry.sticky ?? 0) > 0 && `粘性 ${entry.sticky}`,
                                (entry.cooldown ?? 0) > 0 && `冷却 ${entry.cooldown}`,
                                entry.group && `互斥组 ${entry.group}`,
                              ].filter(Boolean).join(" · ")}
                            </span>
                          </div>
                          {(entry.keys?.length ?? 0) > 0 && (
                            <div className="keyword-list">
                              {entry.keys!.map((k, idx) => (
                                <span key={idx} className="keyword">{k}</span>
                              ))}
                            </div>
                          )}
                          {entry.content && <p className="row-item-text line-clamp-2 whitespace-pre-wrap">{entry.content}</p>}
                        </div>
                        <div className="row-item-actions">
                          <button type="button" className="icon-button" aria-label={`编辑 ${entry.comment}`} title="编辑" onClick={() => openEditEntry(entry)}>
                            <Pencil size={15} />
                          </button>
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`复制 ${entry.comment}`}
                            title="复制"
                            disabled={duplicateEntry.isPending}
                            onClick={() => duplicateEntry.mutate({ bookId: detail.id, entry })}
                          >
                            <Copy size={15} />
                          </button>
                          <button
                            type="button"
                            className="icon-button is-destructive"
                            aria-label={`删除 ${entry.comment}`}
                            title="删除"
                            onClick={() => removeEntry.mutate({ bookId: detail.id, entryId: entry.id })}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="materials-detail-empty">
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
              <Select
                label="世界书作用域"
                value={newBookScope}
                searchable={false}
                onChange={(val) => setNewBookScope(val as "global" | "session" | "character")}
                options={[
                  { value: "global", label: "全局", description: "默认对所有对话生效，可在单会话中覆盖关闭" },
                  { value: "session", label: "会话私用", description: "仅在手动绑定到指定对话时生效" },
                  { value: "character", label: "角色专属", description: "仅当绑定角色在当前会话在场时自动生效" },
                ]}
              />
            </label>
            {newBookScope === "character" && (
              <label className="field">
                所属角色卡
                <Select
                  label="所属角色卡"
                  value={newBookOwnerId}
                  searchable
                  placeholder="请选择角色卡…"
                  onChange={setNewBookOwnerId}
                  options={[
                    { value: "", label: "请选择角色卡…" },
                    ...(charsQuery.data?.items ?? []).map((c) => ({ value: c.id, label: c.name })),
                  ]}
                />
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
              <Select
                label="编辑作用域"
                value={metaScope}
                searchable={false}
                onChange={(val) => setMetaScope(val as "global" | "session" | "character")}
                options={[
                  { value: "global", label: "全局" },
                  { value: "session", label: "会话私用" },
                  { value: "character", label: "角色专属" },
                ]}
              />
            </label>
            {metaScope === "character" && (
              <label className="field">
                所属角色卡
                <Select
                  label="所属角色卡"
                  value={metaOwnerId}
                  searchable
                  placeholder="请选择角色卡…"
                  onChange={setMetaOwnerId}
                  options={[
                    { value: "", label: "请选择角色卡…" },
                    ...(charsQuery.data?.items ?? []).map((c) => ({ value: c.id, label: c.name })),
                  ]}
                />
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
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              saveEntry.mutate({
                bookId: detail.id,
                entryId: editingEntry.entry?.id,
                payload: formToPayload(entryForm),
              });
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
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
                <Select
                  label="插入位置"
                  value={String(entryForm.position)}
                  searchable={false}
                  onChange={(val) => setEntryForm({ ...entryForm, position: Number(val) })}
                  options={POSITION_OPTIONS.map((opt) => ({ value: String(opt.value), label: opt.label }))}
                />
              </label>
            </div>

            {entryForm.position === 4 && (
              <div className="grid gap-4 rounded-xl bg-ui-inset p-4 sm:grid-cols-2">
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
                  <Select
                    label="注入角色"
                    value={String(entryForm.role)}
                    searchable={false}
                    onChange={(val) => setEntryForm({ ...entryForm, role: Number(val) })}
                    options={ROLE_OPTIONS.map((opt) => ({ value: String(opt.value), label: opt.label }))}
                  />
                </label>
              </div>
            )}

            {entryForm.position === 7 && (
              <label className="field">
                <span>Outlet 名称（在预设中用 <code>{"{{outlet::名称}}"}</code> 引用）</span>
                <input
                  value={entryForm.outlet_name}
                  onChange={(e) => setEntryForm({ ...entryForm, outlet_name: e.target.value })}
                  placeholder="例如：world_status"
                />
              </label>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="field">
                <span>主关键词（逗号或换行分隔，支持 <code>/regex/i</code> 与 <code>{"{{char}}/{{user}}"}</code>）</span>
                <input
                  value={entryForm.keysText}
                  onChange={(e) => setEntryForm({ ...entryForm, keysText: e.target.value })}
                  placeholder="黄金树, 交界地, /褪色者/i"
                />
              </label>
              <label className="field">
                <span>辅助关键词（secondary keys，可选）</span>
                <input
                  value={entryForm.secondaryKeysText}
                  onChange={(e) => setEntryForm({ ...entryForm, secondaryKeysText: e.target.value })}
                  placeholder="可选过滤词"
                />
              </label>
            </div>

            <label className="field">
              <span>设定正文（content，支持 <code>{"{{char}}"}</code> / <code>{"{{user}}"}</code> 动态替换）</span>
              <textarea
                rows={7}
                value={entryForm.content}
                onChange={(e) => setEntryForm({ ...entryForm, content: e.target.value })}
                placeholder="触发后注入到 Prompt 的设定文本…"
              />
            </label>

            <div className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
              <label className="check-row">
                <input type="checkbox" checked={entryForm.enabled} onChange={(e) => setEntryForm({ ...entryForm, enabled: e.target.checked })} />
                <span>启用条目</span>
              </label>
              <label className="check-row">
                <input type="checkbox" checked={entryForm.constant} onChange={(e) => setEntryForm({ ...entryForm, constant: e.target.checked })} />
                <span>常驻触发（Constant，忽略关键词）</span>
              </label>
              <label className="check-row">
                <input type="checkbox" checked={entryForm.use_regex} onChange={(e) => setEntryForm({ ...entryForm, use_regex: e.target.checked })} />
                <span>全部关键词作为正则</span>
              </label>
              <label className="check-row">
                <input type="checkbox" checked={entryForm.exclude_recursion} onChange={(e) => setEntryForm({ ...entryForm, exclude_recursion: e.target.checked })} />
                <span>不参与递归被触发</span>
              </label>
              <label className="check-row">
                <input type="checkbox" checked={entryForm.prevent_recursion} onChange={(e) => setEntryForm({ ...entryForm, prevent_recursion: e.target.checked })} />
                <span>本条目内容不触发下级递归</span>
              </label>
            </div>

            <details className="ui-collapsible">
              <summary>高级参数（顺序、概率、粘性/冷却、互斥组、辅词逻辑）</summary>
              <div className="grid gap-4 pt-4 sm:grid-cols-3">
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
                  <Select
                    label="辅助词逻辑"
                    value={String(entryForm.selective_logic)}
                    searchable={false}
                    onChange={(val) => setEntryForm({ ...entryForm, selective_logic: Number(val) })}
                    options={LOGIC_OPTIONS.map((opt) => ({ value: String(opt.value), label: opt.label }))}
                  />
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
              <span>测试对话文本（支持多轮前缀，如 <code>user: ...</code> / <code>assistant: ...</code>）</span>
              <textarea
                rows={4}
                value={simText}
                onChange={(e) => setSimText(e.target.value)}
                placeholder={"user: 我们去看看黄金树吧\nassistant: 那棵古树就在山谷尽头。"}
              />
            </label>
            <div className="grid items-end gap-4 sm:grid-cols-4">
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
                <FlaskConical size={16} />{runSim.isPending ? "计算中…" : "运行触发模拟"}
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
              const facts = [
                dropped.length > 0 && `超预算截断 ${dropped.length} 条`,
                skippedDelay.length > 0 && `延迟跳过 ${skippedDelay.length} 条`,
                skippedGroup.length > 0 && `互斥跳过 ${skippedGroup.length} 条`,
                skippedProb.length > 0 && `概率未中 ${skippedProb.length} 条`,
                `预算 ${String(trace.tokens_used ?? 0)} / ${String(trace.token_budget || "∞")} tokens`,
                `递归 ${String(trace.recursion_steps_used ?? 0)} 层`,
              ].filter(Boolean).join(" · ");
              const injections = [
                { label: "角色前 (before_char)", text: (simResult.before_char ?? []).join("\n\n") },
                { label: "角色后 (after_char)", text: (simResult.after_char ?? []).join("\n\n") },
                {
                  label: "@D 深度注入",
                  text: (simResult.depth_injections ?? []).map((d) => `[@D${String(d.depth)} ${String(d.role)} order=${String(d.order)}]\n${String(d.content)}`).join("\n\n"),
                },
                {
                  label: "Outlet 出口",
                  text: Object.entries(outlets).map(([k, vals]) => `{{outlet::${k}}}\n${vals.join("\n\n")}`).join("\n\n"),
                },
              ].filter((item) => item.text);
              return (
                <section className="form-section border-t border-ui-line pt-5">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h3 className="form-section-title">已触发 {activated.length} 条</h3>
                    <span className={dropped.length > 0 ? "text-[13px] text-ui-warning" : "text-[13px] text-ui-dim"}>{facts}</span>
                  </div>
                  {activated.length > 0 ? (
                    <ul className="row-list">
                      {activated.map((item, idx) => (
                        <li key={idx} className="sim-hit">
                          <strong>{String(item.title ?? "条目")}</strong>
                          <span className="badge">{String(item.reason ?? "")}</span>
                          {Boolean(item.matched_key) && <span className="keyword">命中 {String(item.matched_key)}</span>}
                          <span className="row-item-facts ml-auto">顺序 {String(item.order ?? 100)} · 约 {String(item.tokens ?? 0)} tokens</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="form-note">没有条目被触发。</p>
                  )}
                  {injections.length > 0 && (
                    <details className="ui-collapsible" open>
                      <summary>实际注入内容预览</summary>
                      <div className="space-y-4 pt-3">
                        {injections.map((item) => (
                          <div key={item.label}>
                            <span className="field-label">{item.label}</span>
                            <pre className="code-output mt-1.5 !bg-ui-panel">{item.text}</pre>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </section>
              );
            })()}
          </div>
        </Dialog>
      )}

      {/* Delete confirmation */}
      {deletingBook && (
        <Dialog title="删除世界书" onClose={() => !deleteBook.isPending && setDeletingBook(null)}>
          <p className="form-note">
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
