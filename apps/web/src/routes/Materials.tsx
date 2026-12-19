import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, BookOpen, ChevronsUp, Download, GripVertical, ImagePlus, PackageOpen, Plus, Search, Sparkles, Trash2, Upload, Users } from "lucide-react";
import { useRef, useState } from "react";
import { api, type CharacterCard, type MaterialKind } from "../lib/api";
import { Link, NavLink } from "react-router-dom";
import { materialKinds } from "../lib/materialKinds";
import { Dialog } from "../components/Dialog";
import { MessageStats } from "../components/MessageStats";
import { usePersistentDraft } from "../lib/usePersistentDraft";
import { clearDraft } from "../lib/drafts";

type StructuredCardFields = {
  description: string;
  personality: string;
  scenario: string;
  mes_example: string;
  first_mes: string;
  alternate_greetings: string[];
  system_prompt: string;
  post_history_instructions: string;
  creator: string;
  creator_notes: string;
  character_version: string;
  extensions: Record<string, unknown>;
  character_book?: Record<string, unknown>;
};

function emptyStructured(fallbackContent = ""): StructuredCardFields {
  return {
    description: fallbackContent,
    personality: "",
    scenario: "",
    mes_example: "",
    first_mes: "",
    alternate_greetings: [],
    system_prompt: "",
    post_history_instructions: "",
    creator: "",
    creator_notes: "",
    character_version: "",
    extensions: {},
  };
}

function readStructured(card?: CharacterCard): StructuredCardFields {
  const raw = card?.card_data;
  if (!raw || typeof raw !== "object") return emptyStructured(card?.content ?? "");
  const getStr = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : "");
  const altRaw = Array.isArray(raw.alternate_greetings) ? raw.alternate_greetings.filter((item): item is string => typeof item === "string") : [];
  const extRaw = raw.extensions && typeof raw.extensions === "object" && !Array.isArray(raw.extensions) ? (raw.extensions as Record<string, unknown>) : {};
  const bookRaw = raw.character_book && typeof raw.character_book === "object" && !Array.isArray(raw.character_book) ? (raw.character_book as Record<string, unknown>) : undefined;
  return {
    description: getStr("description"),
    personality: getStr("personality"),
    scenario: getStr("scenario"),
    mes_example: getStr("mes_example"),
    first_mes: getStr("first_mes"),
    alternate_greetings: altRaw,
    system_prompt: getStr("system_prompt"),
    post_history_instructions: getStr("post_history_instructions"),
    creator: getStr("creator"),
    creator_notes: getStr("creator_notes"),
    character_version: getStr("character_version"),
    extensions: extRaw,
    ...(bookRaw ? { character_book: bookRaw } : {}),
  };
}

function compileStructuredText(data: StructuredCardFields): string {
  const pairs: [keyof StructuredCardFields, string][] = [
    ["description", "角色描述"],
    ["personality", "性格"],
    ["scenario", "场景"],
    ["mes_example", "对话示例"],
    ["first_mes", "开场参考"],
    ["system_prompt", "角色指令"],
    ["post_history_instructions", "补充指令"],
  ];
  return pairs
    .map(([key, label]) => {
      const value = data[key];
      return typeof value === "string" && value.trim() ? `${label}\n${value}` : "";
    })
    .filter(Boolean)
    .join("\n\n");
}

function CardEditor({ card, kind, onClose }: { card?: CharacterCard; kind: MaterialKind; onClose: () => void }) {
  const queryClient = useQueryClient();
  const meta = materialKinds[kind];
  const isCharacter = kind === "character";
  const hasStructured = isCharacter && Boolean(card?.card_data);
  const [editorMode, setEditorMode] = useState<"structured" | "raw">(isCharacter && (!card || hasStructured) ? "structured" : "raw");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(card?.avatar_url ?? null);
  const [avatarBust, setAvatarBust] = useState(0);
  const avatarInput = useRef<HTMLInputElement>(null);

  const initial = {
    name: card?.name ?? "",
    content: card?.content ?? "",
    tags: card?.tags ?? [],
    expected_revision: card?.revision ?? 1,
    card_data: isCharacter ? readStructured(card) : null,
  };
  const draft = usePersistentDraft(`app-material-${kind}-${card?.id ?? "new"}`, initial, initial);
  const value = draft.value;
  const structured = value.card_data ?? emptyStructured(value.content);

  const updateStructured = (patch: Partial<StructuredCardFields>) => {
    const nextData = { ...structured, ...patch };
    const compiled = compileStructuredText(nextData);
    draft.setValue({
      ...value,
      card_data: nextData,
      content: compiled || value.content,
    });
  };

  const uploadAvatar = useMutation({
    mutationFn: (file: File) => api.uploadMaterialAvatar(card!.id, file),
    onSuccess: (updated) => {
      setAvatarUrl(updated.avatar_url ?? null);
      setAvatarBust((n) => n + 1);
      void queryClient.invalidateQueries({ queryKey: ["characters"] });
      void queryClient.invalidateQueries({ queryKey: ["materials", kind] });
    },
  });

  const removeAvatar = useMutation({
    mutationFn: () => api.deleteMaterialAvatar(card!.id),
    onSuccess: () => {
      setAvatarUrl(null);
      setAvatarBust((n) => n + 1);
      void queryClient.invalidateQueries({ queryKey: ["characters"] });
      void queryClient.invalidateQueries({ queryKey: ["materials", kind] });
    },
  });

  const [linkedLoreId, setLinkedLoreId] = useState<string | null>(card?.linked_lorebook_id ?? null);
  const [linkedRxCount, setLinkedRxCount] = useState<number>(card?.linked_regex_count ?? 0);
  const [unpackNotice, setUnpackNotice] = useState<string>("");
  const unpackAssets = useMutation({
    mutationFn: (replace: boolean) => api.unpackMaterial(card!.id, replace),
    onSuccess: (res) => {
      setLinkedLoreId(res.lorebook_id ?? null);
      setLinkedRxCount(res.regex_rules_count ?? 0);
      setUnpackNotice(
        `拆包完成：世界书 ${res.lorebook_entries ?? 0} 条、角色正则 ${res.regex_rules_count ?? 0} 条。`,
      );
      void queryClient.invalidateQueries({ queryKey: ["characters"] });
      void queryClient.invalidateQueries({ queryKey: ["materials", kind] });
      void queryClient.invalidateQueries({ queryKey: ["lorebooks"] });
      void queryClient.invalidateQueries({ queryKey: ["regex-rules"] });
    },
  });

  const save = useMutation({
    mutationFn: (submitted: typeof initial) => {
      const useStructured = isCharacter && editorMode === "structured" && submitted.card_data;
      const effectiveContent = useStructured
        ? (compileStructuredText(submitted.card_data!) || submitted.content || submitted.card_data!.creator_notes || submitted.name)
        : submitted.content;
      const payload = {
        name: submitted.name,
        content: effectiveContent,
        tags: submitted.tags,
        kind,
        ...(useStructured
          ? { card_spec: (card?.card_spec && card.card_spec !== "native" ? card.card_spec : "chara_card_v3") as CharacterCard["card_spec"], card_data: submitted.card_data as unknown as Record<string, unknown> }
          : {}),
      };
      return card
        ? api.updateMaterial(card.id, { ...payload, expected_revision: submitted.expected_revision })
        : api.createMaterial(payload);
    },
    onSuccess: (_result, submitted) => {
      draft.saved(submitted);
      void queryClient.invalidateQueries({ queryKey: ["characters"] });
      void queryClient.invalidateQueries({ queryKey: ["materials", kind] });
      void queryClient.invalidateQueries({ queryKey: ["preset-sync"] });
      onClose();
    },
  });

  const effectivePreviewText = isCharacter && editorMode === "structured"
    ? compileStructuredText(structured)
    : value.content;
  const canSubmit = Boolean(value.name.trim() && (effectivePreviewText.trim() || structured.first_mes.trim() || structured.alternate_greetings.some((g) => g.trim())));

  return (
    <Dialog title={`${card ? "编辑" : "新建"}${meta.label}`} wide onClose={() => { if (!save.isPending) onClose(); }}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit && !save.isPending) save.mutate(structuredClone(value));
        }}
      >
        {isCharacter && (
          <div className="flex flex-wrap items-center gap-4 rounded-lg border border-ui-line bg-ui-bg/60 p-3">
            {avatarUrl ? (
              <img src={`${avatarUrl}?v=${avatarBust}`} alt={value.name || "角色头像"} className="character-avatar-preview" />
            ) : (
              <div className="character-avatar-placeholder"><Users size={26} /></div>
            )}
            <div className="flex-1 min-w-[200px] space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <strong className="text-sm">{value.name.trim() || "未命名角色"}</strong>
                {card?.card_spec && card.card_spec !== "native" && <span className="badge">{card.card_spec.replace("chara_card_", "CC").toUpperCase()}</span>}
                {card?.has_embedded_worldbook && <span className="badge">含内嵌世界书</span>}
                {(card?.embedded_regex_count ?? 0) > 0 && <span className="badge">含 {card?.embedded_regex_count} 条内嵌正则</span>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {card ? (
                  <>
                    <button type="button" className="btn subtle" disabled={uploadAvatar.isPending} onClick={() => avatarInput.current?.click()}>
                      <ImagePlus size={14} />{uploadAvatar.isPending ? "上传中…" : avatarUrl ? "更换头像" : "上传头像"}
                    </button>
                    {avatarUrl && (
                      <button type="button" className="btn subtle" disabled={removeAvatar.isPending} onClick={() => removeAvatar.mutate()}>
                        <Trash2 size={14} />移除头像
                      </button>
                    )}
                    {linkedLoreId && (
                      <Link className="btn subtle" to={`/lorebooks?book=${encodeURIComponent(linkedLoreId)}`}>
                        <BookOpen size={14} />查看绑定世界书
                      </Link>
                    )}
                    {linkedRxCount > 0 && (
                      <Link className="btn subtle" to={`/regex?owner_kind=character&owner_id=${encodeURIComponent(card.id)}`}>
                        <Sparkles size={14} />角色正则（{linkedRxCount}）
                      </Link>
                    )}
                    {(card.has_embedded_worldbook || (card.embedded_regex_count ?? 0) > 0) && (
                      <button
                        type="button"
                        className="btn subtle"
                        disabled={unpackAssets.isPending}
                        onClick={() => unpackAssets.mutate(Boolean(linkedLoreId || linkedRxCount > 0))}
                      >
                        <PackageOpen size={14} />
                        {unpackAssets.isPending ? "拆包中…" : linkedLoreId || linkedRxCount > 0 ? "重新拆包" : "拆包世界书与正则"}
                      </button>
                    )}
                    <a className="btn subtle" href={`/api/characters/${card.id}/export?format=png`} download>
                      <Download size={14} />导出 V3 PNG
                    </a>
                    <a className="btn subtle" href={`/api/characters/${card.id}/export?format=json`} download>
                      <Download size={14} />导出 V3 JSON
                    </a>
                    <input
                      ref={avatarInput}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      aria-label="上传角色头像"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (file) uploadAvatar.mutate(file);
                      }}
                    />
                  </>
                ) : (
                  <span className="text-xs text-ui-dim">保存角色卡后可上传头像或导出为酒馆 CCv3 PNG / JSON 卡。</span>
                )}
              </div>
              {unpackNotice && <p className="text-xs text-green-400">{unpackNotice}</p>}
              {(uploadAvatar.error || removeAvatar.error || unpackAssets.error) && (
                <p className="text-xs text-red-400">{uploadAvatar.error?.message || removeAvatar.error?.message || unpackAssets.error?.message}</p>
              )}
            </div>
          </div>
        )}

        <label className="field">
          名称
          <input value={value.name} maxLength={200} disabled={save.isPending} onChange={(event) => draft.setValue({ ...value, name: event.target.value })} />
        </label>

        {isCharacter && (
          <div className="flex items-center gap-2 border-b border-ui-line pb-2 text-xs">
            <button
              type="button"
              className={`btn ${editorMode === "structured" ? "primary" : "subtle"}`}
              onClick={() => setEditorMode("structured")}
            >
              结构化角色卡（CCv3）
            </button>
            <button
              type="button"
              className={`btn ${editorMode === "raw" ? "primary" : "subtle"}`}
              onClick={() => setEditorMode("raw")}
            >
              合并正文原文
            </button>
            <span className="ml-auto text-ui-dim">结构化字段支持自动匹配酒馆预设槽位与多开场白切换</span>
          </div>
        )}

        {isCharacter && editorMode === "structured" ? (
          <div className="space-y-4">
            <label className="field">
              角色描述（description）
              <textarea rows={6} value={structured.description} disabled={save.isPending} onChange={(e) => updateStructured({ description: e.target.value })} placeholder="角色外貌、身份、背景设定，可使用 {{char}} 和 {{user}}" />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="field">
                性格摘要（personality）
                <textarea rows={3} value={structured.personality} disabled={save.isPending} onChange={(e) => updateStructured({ personality: e.target.value })} placeholder="性格特征关键词或简述" />
              </label>
              <label className="field">
                当前场景（scenario）
                <textarea rows={3} value={structured.scenario} disabled={save.isPending} onChange={(e) => updateStructured({ scenario: e.target.value })} placeholder="故事发生的地点、时间与情境" />
              </label>
            </div>
            <label className="field">
              主开场白（first_mes · 创建会话时作为第 0 楼展示）
              <textarea rows={4} value={structured.first_mes} disabled={save.isPending} onChange={(e) => updateStructured({ first_mes: e.target.value })} placeholder="角色的第一条开场白，可使用 {{char}} 和 {{user}}" />
            </label>
            <div className="space-y-2 rounded-lg border border-ui-line bg-ui-bg/50 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-ui-dim">备用开场白（alternate_greetings · 共 {structured.alternate_greetings.length} 条）</span>
                <button
                  type="button"
                  className="btn subtle"
                  disabled={save.isPending}
                  onClick={() => updateStructured({ alternate_greetings: [...structured.alternate_greetings, ""] })}
                >
                  <Plus size={13} />添加备用开场白
                </button>
              </div>
              {structured.alternate_greetings.map((greeting, idx) => (
                <div key={idx} className="space-y-1">
                  <div className="flex items-center justify-between text-xs text-ui-dim">
                    <span>备用开场白 #{idx + 1}</span>
                    <button
                      type="button"
                      className="text-button text-red-300"
                      disabled={save.isPending}
                      onClick={() => updateStructured({ alternate_greetings: structured.alternate_greetings.filter((_, i) => i !== idx) })}
                    >
                      移除
                    </button>
                  </div>
                  <textarea
                    rows={3}
                    className="w-full rounded border border-ui-line bg-ui-bg p-2 text-xs text-ui-ink"
                    value={greeting}
                    disabled={save.isPending}
                    onChange={(e) => {
                      const next = [...structured.alternate_greetings];
                      next[idx] = e.target.value;
                      updateStructured({ alternate_greetings: next });
                    }}
                  />
                </div>
              ))}
              {structured.alternate_greetings.length === 0 && (
                <p className="text-xs text-ui-dim">暂无备用开场白。添加后可在新会话第 0 楼左右切换开场。</p>
              )}
            </div>
            <details className="rounded-lg border border-ui-line bg-ui-bg/40 p-3">
              <summary className="text-xs font-medium text-ui-dim">高级角色卡字段（对话示例 / 角色指令 / 创作者信息）</summary>
              <div className="mt-3 space-y-3">
                <label className="field">
                  对话示例（mes_example）
                  <textarea rows={4} value={structured.mes_example} disabled={save.isPending} onChange={(e) => updateStructured({ mes_example: e.target.value })} placeholder="<START>\n{{user}}: ...\n{{char}}: ..." />
                </label>
                <label className="field">
                  角色系统指令（system_prompt）
                  <textarea rows={3} value={structured.system_prompt} disabled={save.isPending} onChange={(e) => updateStructured({ system_prompt: e.target.value })} />
                </label>
                <label className="field">
                  历史后指令（post_history_instructions）
                  <textarea rows={3} value={structured.post_history_instructions} disabled={save.isPending} onChange={(e) => updateStructured({ post_history_instructions: e.target.value })} />
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="field">作者（creator）<input value={structured.creator} disabled={save.isPending} onChange={(e) => updateStructured({ creator: e.target.value })} /></label>
                  <label className="field">版本号（character_version）<input value={structured.character_version} disabled={save.isPending} onChange={(e) => updateStructured({ character_version: e.target.value })} /></label>
                </div>
                <label className="field">
                  创作者备注（creator_notes · 仅展示不发给模型）
                  <textarea rows={3} value={structured.creator_notes} disabled={save.isPending} onChange={(e) => updateStructured({ creator_notes: e.target.value })} />
                </label>
              </div>
            </details>
          </div>
        ) : (
          <label className="field">
            设定正文
            <textarea rows={14} value={value.content} disabled={save.isPending} onChange={(event) => draft.setValue({ ...value, content: event.target.value })} placeholder={meta.placeholder} />
          </label>
        )}

        <MessageStats text={effectivePreviewText} />
        <label className="field">
          标签（逗号分隔）
          <input value={value.tags.join(", ")} disabled={save.isPending} onChange={(event) => draft.setValue({ ...value, tags: event.target.value.split(/[,，]/) })} />
        </label>
        <p className="text-sm text-ui-dim">
          {meta.description}{kind === "guidance" ? "" : "保存到资料库后，可在创建会话时选择；已有会话保持冻结内容。"}
        </p>
        {draft.restored && <p className="warning-banner">已恢复未保存的草稿。</p>}
        {(save.error || draft.storageError) && <p className="error-banner">{save.error?.message || draft.storageError}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" disabled={save.isPending} onClick={onClose}>收起</button>
          <button type="button" className="btn" disabled={save.isPending} onClick={() => { draft.discard(); onClose(); }}>放弃草稿</button>
          <button className="btn primary" disabled={save.isPending || !canSubmit || !draft.dirty}>{save.isPending ? "保存中…" : "保存资料"}</button>
        </div>
      </form>
    </Dialog>
  );
}

function moveItem<T>(list: T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= list.length || toIndex >= list.length) {
    return list;
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export default function Materials({ kind = "character" }: { kind?: MaterialKind }) {
  const queryClient = useQueryClient();
  const meta = materialKinds[kind];
  const cards = useQuery({ queryKey: ["materials", kind], queryFn: () => api.listMaterials(kind) });
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<CharacterCard | "new" | null>(null);
  const [deleting, setDeleting] = useState<CharacterCard | null>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState("");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteMaterial(id),
    onSuccess: (_value, id) => {
      clearDraft(`app-material-${kind}-${id}`);
      setDeleting(null);
      void queryClient.invalidateQueries({ queryKey: ["characters"] });
      void queryClient.invalidateQueries({ queryKey: ["materials", kind] });
    },
  });
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.reorderMaterials(kind, ids),
    onMutate: async (ids) => {
      await queryClient.cancelQueries({ queryKey: ["materials", kind] });
      const previous = queryClient.getQueryData<{ items: CharacterCard[] }>(["materials", kind]);
      if (previous) {
        const byId = new Map(previous.items.map((item) => [item.id, item]));
        const ordered = ids
          .map((id, idx) => {
            const item = byId.get(id);
            return item ? { ...item, sort_order: idx + 1 } : null;
          })
          .filter((item): item is CharacterCard => item !== null);
        const remaining = previous.items.filter((item) => !ids.includes(item.id));
        queryClient.setQueryData(["materials", kind], { items: [...ordered, ...remaining] });
      }
      return { previous };
    },
    onError: (_err, _ids, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(["materials", kind], ctx.previous);
    },
    onSuccess: (result) => {
      queryClient.setQueryData(["materials", kind], result);
    },
  });
  const importFiles = async (files: File[]) => {
    setImporting(true);
    setImportResult("");
    let imported = 0;
    const errors: string[] = [];
    for (const file of files) {
      try {
        await api.importMaterial(file, kind);
        imported++;
      } catch (error) {
        errors.push(`${file.name}：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    setImportResult(`已导入 ${imported} / ${files.length} 份资料。${errors.length ? "\n" + errors.join("\n") : ""}`);
    setImporting(false);
    void queryClient.invalidateQueries({ queryKey: ["characters"] });
    void queryClient.invalidateQueries({ queryKey: ["materials", kind] });
  };
  const allItems = cards.data?.items ?? [];
  const trimmedQuery = query.trim().toLowerCase();
  const items = allItems.filter((card) => `${card.name} ${(card.tags ?? []).join(" ")}`.toLowerCase().includes(trimmedQuery));
  const rankById = new Map(allItems.map((card, index) => [card.id, index + 1]));
  const canReorder = kind === "guidance" && !trimmedQuery && allItems.length > 1;
  const moveCard = (fromIndex: number, toIndex: number) => {
    if (!canReorder || reorder.isPending) return;
    const next = moveItem(allItems, fromIndex, toIndex);
    if (next !== allItems) reorder.mutate(next.map((item) => item.id));
  };
  return (
    <section className="library-page mx-auto max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="page-title">资料库</h1>
        <div className="flex gap-2">
          <button className="btn" disabled={importing} onClick={() => input.current?.click()}><Upload size={15} />{importing ? "导入中…" : "导入资料"}</button>
          <button className="btn primary" onClick={() => setEditing("new")}><Plus size={15} />新建{meta.label}</button>
        </div>
      </div>
      <nav className="material-tabs" aria-label="资料分类">{Object.entries(materialKinds).map(([value, item]) => <NavLink key={value} to={item.path} aria-disabled={importing} onClick={(event) => { if (importing) event.preventDefault(); }}>{item.label}</NavLink>)}</nav>
      <p className="mt-3 text-sm text-ui-dim">{meta.description}{kind === "guidance" ? "支持拖拽或点击右侧排序按钮调整展示顺序，排在前面的指导词会优先展示在对话快捷栏的前三行。" : "创建会话时直接填入预设指定的空白位置并冻结。"}</p>
      <p className="mt-2 text-xs text-ui-dim">{kind === "character" ? "支持多选导入 SillyTavern CCv1/V2/V3 JSON 与 PNG（tEXt / iTXt / zTXt）角色卡，自动提取头像、多开场白并无损保留内嵌世界书与扩展；支持随时导出为 V3 PNG / JSON。" : "支持多选 JSON、Markdown 或 TXT 文件，直接保存正文。JSON 使用 name、content 和可选 tags 字段。"}</p>
      <input ref={input} type="file" multiple accept={kind === "character" ? ".json,.png" : ".json,.md,.txt"} className="hidden" aria-label="导入资料文件" onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length) void importFiles(files); }} />
      {importResult && <p className="warning-banner whitespace-pre-wrap mt-3" role="status">{importResult}</p>}
      {cards.error && <p className="error-banner">{cards.error.message}<button className="text-button" onClick={() => void cards.refetch()}>重试</button></p>}
      {reorder.error && <p className="error-banner">{reorder.error.message}</p>}
      <div className="library-search"><Search size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索名称或标签" aria-label="搜索资料" />{kind === "guidance" && trimmedQuery && <span className="text-ui-dim">清空搜索后可调整排序 ·</span>}<span>{items.length} 份</span></div>
      <ul className="preset-list">{items.map((card, index) => <li
        key={card.id}
        className={`preset-row ${canReorder ? "material-sortable-row" : ""} ${draggingId === card.id ? "material-dragging" : ""} ${dropTargetId === card.id && draggingId !== card.id ? "material-drop-target" : ""}`.trim()}
        draggable={canReorder && !reorder.isPending}
        onDragStart={(event) => {
          if (!canReorder || reorder.isPending) return;
          setDraggingId(card.id);
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", card.id);
        }}
        onDragOver={(event) => {
          if (!canReorder || !draggingId || draggingId === card.id) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          if (dropTargetId !== card.id) setDropTargetId(card.id);
        }}
        onDragLeave={() => { if (dropTargetId === card.id) setDropTargetId(null); }}
        onDrop={(event) => {
          event.preventDefault();
          const sourceId = draggingId || event.dataTransfer.getData("text/plain");
          setDraggingId(null);
          setDropTargetId(null);
          if (!canReorder || !sourceId || sourceId === card.id) return;
          const fromIdx = allItems.findIndex((item) => item.id === sourceId);
          const toIdx = allItems.findIndex((item) => item.id === card.id);
          moveCard(fromIdx, toIdx);
        }}
        onDragEnd={() => { setDraggingId(null); setDropTargetId(null); }}
      >
        <div className="preset-row-icon">
          {kind === "guidance" ? (
            <span className="material-rank-handle" title={canReorder ? "拖拽调整展示顺序" : undefined}>{canReorder && <GripVertical size={15} />}<small>#{rankById.get(card.id) ?? index + 1}</small></span>
          ) : card.avatar_url ? (
            <img src={`${card.avatar_url}?t=${card.updated_at}`} alt={card.name} className="character-avatar-thumb" loading="lazy" />
          ) : (
            <Users size={18} />
          )}
        </div>
        <div className="preset-row-info">
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <strong>{card.name}</strong>
              {kind === "character" && card.card_spec && card.card_spec !== "native" && <span className="badge">{card.card_spec.replace("chara_card_", "CC").toUpperCase()}</span>}
              {kind === "character" && (card.greetings?.length ?? 0) > 0 && <span className="badge">{card.greetings?.length} 条开场白</span>}
              {kind === "character" && card.linked_lorebook_id ? (
                <Link className="badge hover:underline" to={`/lorebooks?book=${encodeURIComponent(card.linked_lorebook_id)}`} title="查看已拆包的角色世界书">
                  世界书
                </Link>
              ) : kind === "character" && card.has_embedded_worldbook ? (
                <span className="badge" title="编辑卡片可一键拆包">内嵌世界书</span>
              ) : null}
              {kind === "character" && (card.linked_regex_count ?? 0) > 0 ? (
                <Link className="badge hover:underline" to={`/regex?owner_kind=character&owner_id=${encodeURIComponent(card.id)}`} title="查看已拆包的角色正则">
                  {card.linked_regex_count} 角色正则
                </Link>
              ) : kind === "character" && (card.embedded_regex_count ?? 0) > 0 ? (
                <span className="badge" title="编辑卡片可一键拆包">{card.embedded_regex_count} 内嵌正则</span>
              ) : null}
            </div>
            {kind === "guidance" && <p className="text-xs text-ui-dim mt-1 line-clamp-2">{card.content}</p>}
            <p className="text-xs text-ui-dim mt-1">{(card.tags ?? []).join(" · ") || "无标签"} · v{card.revision}</p>
            <MessageStats text={card.content} />
          </div>
        </div>
        <div className="preset-row-actions">
          {kind === "guidance" && !trimmedQuery && allItems.length > 1 && <>
            <button type="button" className="icon-button" aria-label={`置顶 ${card.name}`} title="移到第一位" disabled={index === 0 || Boolean(reorder.isPending)} onClick={() => moveCard(index, 0)}><ChevronsUp size={15} /></button>
            <button type="button" className="icon-button" aria-label={`上移 ${card.name}`} title="上移一位" disabled={index === 0 || Boolean(reorder.isPending)} onClick={() => moveCard(index, index - 1)}><ArrowUp size={15} /></button>
            <button type="button" className="icon-button" aria-label={`下移 ${card.name}`} title="下移一位" disabled={index === items.length - 1 || Boolean(reorder.isPending)} onClick={() => moveCard(index, index + 1)}><ArrowDown size={15} /></button>
          </>}
          {kind === "character" && (
            <details className="dropdown">
              <summary className="btn subtle" aria-label={`导出 ${card.name}`}><Download size={14} />导出</summary>
              <div className="dropdown-menu">
                <a className="block w-full rounded-md px-2.5 py-2 text-left text-xs hover:bg-ui-hover" href={`/api/characters/${card.id}/export?format=png`} download>导出 V3 PNG 角色卡</a>
                <a className="block w-full rounded-md px-2.5 py-2 text-left text-xs hover:bg-ui-hover" href={`/api/characters/${card.id}/export?format=json`} download>导出 V3 JSON 角色卡</a>
              </div>
            </details>
          )}
          <button className="btn subtle" onClick={() => setEditing(card)}>编辑</button>
          <button className="btn subtle" onClick={() => { remove.reset(); setDeleting(card); }}>删除</button>
        </div>
      </li>)}</ul>
      {!cards.isLoading && !cards.error && !items.length && <p className="page-state text-ui-dim">还没有匹配的资料，可新建或导入。</p>}
      {editing && <CardEditor key={editing === "new" ? "new" : editing.id} kind={kind} card={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
      {deleting && <Dialog title="删除资料" onClose={() => { if (!remove.isPending) setDeleting(null); }}><p>{kind === "guidance" ? `删除常用指导词「${deleting.name}」？已发送消息中的历史指导记录不受影响。` : `删除「${deleting.name}」？已创建会话中的资料快照会保留。`}</p>
        {remove.error && <p className="error-banner">{remove.error.message}</p>}<div className="dialog-actions"><button className="btn" disabled={remove.isPending} onClick={() => setDeleting(null)}>取消</button><button className="btn danger" disabled={remove.isPending} onClick={() => remove.mutate(deleting.id)}>删除</button></div></Dialog>}
    </section>
  );
}
