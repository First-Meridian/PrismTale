import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BookOpen,
  ChevronsUp,
  Download,
  FileText,
  GripVertical,
  ImagePlus,
  PackageOpen,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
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

function CardEditorPane({
  card,
  kind,
  onClose,
  onSaved,
  onRequestDelete,
}: {
  card?: CharacterCard;
  kind: MaterialKind;
  onClose: () => void;
  onSaved: (saved: CharacterCard) => void;
  onRequestDelete?: (card: CharacterCard) => void;
}) {
  const queryClient = useQueryClient();
  const meta = materialKinds[kind];
  const isCharacter = kind === "character";
  const hasStructured = isCharacter && Boolean(card?.card_data);
  const [editorMode, setEditorMode] = useState<"structured" | "raw">(isCharacter && (!card || hasStructured) ? "structured" : "raw");
  const [charTab, setCharTab] = useState<"basic" | "greetings" | "advanced">("basic");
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
      setUnpackNotice(`拆包完成：世界书 ${res.lorebook_entries ?? 0} 条、角色正则 ${res.regex_rules_count ?? 0} 条。`);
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
          ? {
              card_spec: (card?.card_spec && card.card_spec !== "native" ? card.card_spec : "chara_card_v3") as CharacterCard["card_spec"],
              card_data: submitted.card_data as unknown as Record<string, unknown>,
            }
          : {}),
      };
      return card
        ? api.updateMaterial(card.id, { ...payload, expected_revision: submitted.expected_revision })
        : api.createMaterial(payload);
    },
    onSuccess: (result, submitted) => {
      draft.saved({ ...submitted, expected_revision: result.revision });
      void queryClient.invalidateQueries({ queryKey: ["characters"] });
      void queryClient.invalidateQueries({ queryKey: ["materials", kind] });
      void queryClient.invalidateQueries({ queryKey: ["preset-sync"] });
      onSaved(result);
    },
  });

  const effectivePreviewText = isCharacter && editorMode === "structured" ? compileStructuredText(structured) : value.content;
  const canSubmit = Boolean(
    value.name.trim() && (effectivePreviewText.trim() || structured.first_mes.trim() || structured.alternate_greetings.some((g) => g.trim())),
  );
  const greetingCount = (structured.first_mes.trim() ? 1 : 0) + structured.alternate_greetings.length;

  return (
    <form
      className="materials-editor-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit && !save.isPending) save.mutate(structuredClone(value));
      }}
    >
      <header className="materials-editor-header">
        <button type="button" className="icon-button materials-back-btn" aria-label="返回列表" onClick={onClose}>
          <ArrowLeft size={16} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold text-ui-ink truncate">
              {card ? value.name.trim() || card.name : `新建${meta.label}`}
            </h2>
            {card && <span className="badge font-mono">v{card.revision}</span>}
            {draft.dirty && <span className="badge badge-accent">未保存</span>}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {card && onRequestDelete && (
            <button type="button" className="btn subtle btn-sm text-red-400" disabled={save.isPending} onClick={() => onRequestDelete(card)}>
              <Trash2 size={14} />
              <span className="hidden sm:inline">删除</span>
            </button>
          )}
          {draft.dirty && (
            <button type="button" className="btn subtle btn-sm" disabled={save.isPending} onClick={() => draft.discard()}>
              放弃修改
            </button>
          )}
          <button type="submit" className="btn primary btn-sm" disabled={save.isPending || !canSubmit || !draft.dirty}>
            {save.isPending ? "保存中…" : "保存资料"}
          </button>
        </div>
      </header>

      <div className="materials-editor-scroll space-y-4">
        {isCharacter && (
          <div className="flex flex-wrap items-center gap-4 rounded-xl border border-ui-line bg-ui-inset p-3.5">
            {avatarUrl ? (
              <img src={`${avatarUrl}?v=${avatarBust}`} alt={value.name || "角色头像"} className="character-avatar-preview" />
            ) : (
              <div className="character-avatar-placeholder"><Users size={26} /></div>
            )}
            <div className="flex-1 min-w-[200px] space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <strong className="text-sm">{value.name.trim() || "未命名角色"}</strong>
                {card?.card_spec && card.card_spec !== "native" && <span className="badge">{card.card_spec.replace("chara_card_", "CC").toUpperCase()}</span>}
                {card?.has_embedded_worldbook && <span className="badge">含内嵌世界书</span>}
                {(card?.embedded_regex_count ?? 0) > 0 && <span className="badge">含 {card?.embedded_regex_count} 条内嵌正则</span>}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {card ? (
                  <>
                    <button type="button" className="btn btn-sm" disabled={uploadAvatar.isPending} onClick={() => avatarInput.current?.click()}>
                      <ImagePlus size={13} />{uploadAvatar.isPending ? "上传中…" : avatarUrl ? "更换头像" : "上传头像"}
                    </button>
                    {avatarUrl && (
                      <button type="button" className="btn subtle btn-sm" disabled={removeAvatar.isPending} onClick={() => removeAvatar.mutate()}>
                        <Trash2 size={13} />移除头像
                      </button>
                    )}
                    {linkedLoreId && (
                      <Link className="btn subtle btn-sm" to={`/lorebooks?book=${encodeURIComponent(linkedLoreId)}`}>
                        <BookOpen size={13} />绑定世界书
                      </Link>
                    )}
                    {linkedRxCount > 0 && (
                      <Link className="btn subtle btn-sm" to={`/regex?owner_kind=character&owner_id=${encodeURIComponent(card.id)}`}>
                        <Sparkles size={13} />角色正则（{linkedRxCount}）
                      </Link>
                    )}
                    {(card.has_embedded_worldbook || (card.embedded_regex_count ?? 0) > 0) && (
                      <button
                        type="button"
                        className="btn subtle btn-sm"
                        disabled={unpackAssets.isPending}
                        onClick={() => unpackAssets.mutate(Boolean(linkedLoreId || linkedRxCount > 0))}
                      >
                        <PackageOpen size={13} />
                        {unpackAssets.isPending ? "拆包中…" : linkedLoreId || linkedRxCount > 0 ? "重新拆包" : "拆包世界书与正则"}
                      </button>
                    )}
                    <details className="dropdown">
                      <summary className="btn subtle btn-sm" aria-label={`导出 ${card.name}`}><Download size={13} />导出</summary>
                      <div className="dropdown-menu">
                        <a href={`/api/characters/${card.id}/export?format=png`} download>导出 V3 PNG 角色卡</a>
                        <a href={`/api/characters/${card.id}/export?format=json`} download>导出 V3 JSON 角色卡</a>
                      </div>
                    </details>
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

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="field">
            名称
            <input value={value.name} maxLength={200} disabled={save.isPending} onChange={(event) => draft.setValue({ ...value, name: event.target.value })} />
          </label>
          <label className="field">
            标签（逗号分隔）
            <input value={value.tags.join(", ")} disabled={save.isPending} placeholder="如：奇幻, 现代, 第一人称" onChange={(event) => draft.setValue({ ...value, tags: event.target.value.split(/[,，]/) })} />
          </label>
        </div>

        {isCharacter && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ui-line pb-2">
            {editorMode === "structured" ? (
              <div className="segmented-tabs" role="tablist" aria-label="角色卡字段分组">
                <button type="button" role="tab" aria-selected={charTab === "basic"} className={charTab === "basic" ? "is-active" : ""} onClick={() => setCharTab("basic")}>
                  基础设定
                </button>
                <button type="button" role="tab" aria-selected={charTab === "greetings"} className={charTab === "greetings" ? "is-active" : ""} onClick={() => setCharTab("greetings")}>
                  开场白 ({greetingCount})
                </button>
                <button type="button" role="tab" aria-selected={charTab === "advanced"} className={charTab === "advanced" ? "is-active" : ""} onClick={() => setCharTab("advanced")}>
                  高级与创作者
                </button>
              </div>
            ) : (
              <span className="text-xs font-medium text-ui-dim">纯文本合并正文模式</span>
            )}
            <div className="segmented-tabs" role="tablist" aria-label="角色卡编辑模式">
              <button
                type="button"
                role="tab"
                aria-selected={editorMode === "structured"}
                className={editorMode === "structured" ? "is-active" : ""}
                onClick={() => setEditorMode("structured")}
              >
                结构化 CCv3
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editorMode === "raw"}
                className={editorMode === "raw" ? "is-active" : ""}
                onClick={() => setEditorMode("raw")}
              >
                合并原文
              </button>
            </div>
          </div>
        )}

        {isCharacter && editorMode === "structured" ? (
          <>
            {charTab === "basic" && (
              <div className="space-y-3.5">
                <label className="field">
                  角色描述（description）
                  <textarea rows={8} value={structured.description} disabled={save.isPending} onChange={(e) => updateStructured({ description: e.target.value })} placeholder="角色外貌、身份、背景设定，可使用 {{char}} 和 {{user}}" />
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="field">
                    性格摘要（personality）
                    <textarea rows={4} value={structured.personality} disabled={save.isPending} onChange={(e) => updateStructured({ personality: e.target.value })} placeholder="性格特征关键词或简述" />
                  </label>
                  <label className="field">
                    当前场景（scenario）
                    <textarea rows={4} value={structured.scenario} disabled={save.isPending} onChange={(e) => updateStructured({ scenario: e.target.value })} placeholder="故事发生的地点、时间与情境" />
                  </label>
                </div>
              </div>
            )}

            {charTab === "greetings" && (
              <div className="space-y-3.5">
                <label className="field">
                  主开场白（first_mes · 创建会话时作为第 0 楼展示）
                  <textarea rows={6} value={structured.first_mes} disabled={save.isPending} onChange={(e) => updateStructured({ first_mes: e.target.value })} placeholder="角色的第一条开场白，可使用 {{char}} 和 {{user}}" />
                </label>
                <div className="space-y-2.5 rounded-xl border border-ui-line bg-ui-inset p-3.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-ui-ink">备用开场白（alternate_greetings · 共 {structured.alternate_greetings.length} 条）</span>
                    <button
                      type="button"
                      className="btn btn-sm"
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
                          className="text-button text-red-400"
                          disabled={save.isPending}
                          onClick={() => updateStructured({ alternate_greetings: structured.alternate_greetings.filter((_, i) => i !== idx) })}
                        >
                          移除
                        </button>
                      </div>
                      <textarea
                        rows={4}
                        className="ui-textarea text-xs"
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
              </div>
            )}

            {charTab === "advanced" && (
              <div className="space-y-3.5">
                <label className="field">
                  对话示例（mes_example）
                  <textarea rows={5} value={structured.mes_example} disabled={save.isPending} onChange={(e) => updateStructured({ mes_example: e.target.value })} placeholder="<START>\n{{user}}: ...\n{{char}}: ..." />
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
            )}
          </>
        ) : (
          <label className="field">
            设定正文
            <textarea rows={16} value={value.content} disabled={save.isPending} onChange={(event) => draft.setValue({ ...value, content: event.target.value })} placeholder={meta.placeholder} />
          </label>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-ui-line">
          <MessageStats text={effectivePreviewText} />
          <p className="text-[11px] text-ui-dim">
            {kind === "guidance" ? "排在前面的指导词会优先展示在对话快捷栏。" : "保存到资料库后可在创建会话时选用；已有会话保持冻结快照。"}
          </p>
        </div>

        {draft.restored && <p className="warning-banner !mt-2">已恢复未保存的草稿。</p>}
        {(save.error || draft.storageError) && <p className="error-banner !mt-2">{save.error?.message || draft.storageError}</p>}
      </div>
    </form>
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
  const [selectedId, setSelectedId] = useState<string | "new" | null>(null);
  const [deleting, setDeleting] = useState<CharacterCard | null>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState("");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const allItems = cards.data?.items ?? [];
  const effectiveSelectedId =
    selectedId !== null
      ? selectedId
      : typeof window !== "undefined" && window.innerWidth >= 960
        ? allItems[0]?.id ?? null
        : null;

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteMaterial(id),
    onSuccess: (_value, id) => {
      clearDraft(`app-material-${kind}-${id}`);
      setDeleting(null);
      setSelectedId((prev) => (prev === id ? null : prev));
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

  const trimmedQuery = query.trim().toLowerCase();
  const items = allItems.filter((card) => `${card.name} ${(card.tags ?? []).join(" ")}`.toLowerCase().includes(trimmedQuery));
  const rankById = new Map(allItems.map((card, index) => [card.id, index + 1]));
  const canReorder = kind === "guidance" && !trimmedQuery && allItems.length > 1;
  const moveCard = (fromIndex: number, toIndex: number) => {
    if (!canReorder || reorder.isPending) return;
    const next = moveItem(allItems, fromIndex, toIndex);
    if (next !== allItems) reorder.mutate(next.map((item) => item.id));
  };

  const activeCard = effectiveSelectedId && effectiveSelectedId !== "new" ? allItems.find((c) => c.id === effectiveSelectedId) ?? null : null;
  const showingDetail = effectiveSelectedId === "new" || Boolean(activeCard);

  return (
    <section className={`materials-page mx-auto max-w-6xl ${showingDetail ? "has-detail" : ""}`}>
      <header className="materials-topbar">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="page-title">资料库</h1>
            <nav className="material-tabs !mt-0" aria-label="资料分类">
              {Object.entries(materialKinds).map(([value, item]) => (
                <NavLink key={value} to={item.path} aria-disabled={importing} onClick={(event) => { if (importing) event.preventDefault(); }}>
                  {item.label}
                </NavLink>
              ))}
            </nav>
          </div>
          <p className="mt-2 text-xs leading-5 text-ui-dim">
            {meta.description}
            {kind === "guidance"
              ? "支持拖拽或排序按钮调整展示顺序，排在前面的指导词会优先展示在对话快捷栏。"
              : "创建会话时可直接填入预设槽位并冻结。"}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button type="button" className="btn" disabled={importing} onClick={() => input.current?.click()}>
            <Upload size={15} />{importing ? "导入中…" : "导入资料"}
          </button>
          <button type="button" className="btn primary" onClick={() => setSelectedId("new")}>
            <Plus size={15} />新建{meta.label}
          </button>
        </div>
      </header>

      <input
        ref={input}
        type="file"
        multiple
        accept={kind === "character" ? ".json,.png" : ".json,.md,.txt"}
        className="hidden"
        aria-label="导入资料文件"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length) void importFiles(files);
        }}
      />
      {importResult && <p className="warning-banner whitespace-pre-wrap !mt-3" role="status">{importResult}</p>}
      {cards.error && <p className="error-banner !mt-3">{cards.error.message}<button className="text-button" onClick={() => void cards.refetch()}>重试</button></p>}
      {reorder.error && <p className="error-banner !mt-3">{reorder.error.message}</p>}

      <div className="materials-split">
        <aside className="materials-master" aria-label={`${meta.label}列表`}>
          <div className="materials-master-search">
            <Search size={15} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`搜索${meta.label}名称或标签…`}
              aria-label="搜索资料"
            />
            <span className="text-[11px] text-ui-dim shrink-0">{items.length} 份</span>
          </div>
          {kind === "guidance" && trimmedQuery && (
            <p className="px-3 py-1.5 text-[11px] text-ui-dim border-b border-ui-line">清空搜索后可拖拽或调整排序</p>
          )}

          <ul className="materials-master-list">
            {items.map((card, index) => {
              const isSelected = effectiveSelectedId === card.id;
              return (
                <li
                  key={card.id}
                  className={`materials-list-item ${isSelected ? "is-selected" : ""} ${canReorder ? "material-sortable-row" : ""} ${draggingId === card.id ? "material-dragging" : ""} ${dropTargetId === card.id && draggingId !== card.id ? "material-drop-target" : ""}`.trim()}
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
                  <button
                    type="button"
                    className="materials-item-select"
                    aria-current={isSelected ? "true" : undefined}
                    onClick={() => setSelectedId(card.id)}
                  >
                    <div className="materials-item-avatar">
                      {kind === "guidance" ? (
                        <span className="material-rank-handle" title={canReorder ? "拖拽调整展示顺序" : undefined}>
                          {canReorder && <GripVertical size={13} />}
                          <small>#{rankById.get(card.id) ?? index + 1}</small>
                        </span>
                      ) : card.avatar_url ? (
                        <img src={`${card.avatar_url}?t=${card.updated_at}`} alt={card.name} loading="lazy" />
                      ) : (
                        <span className="materials-item-monogram">{(card.name.trim()[0] || "?").toUpperCase()}</span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <strong className="text-[13px] font-medium text-ui-ink truncate">{card.name}</strong>
                        {kind === "character" && card.card_spec && card.card_spec !== "native" && (
                          <span className="badge !py-0 !px-1.5 text-[10px] shrink-0">{card.card_spec.replace("chara_card_", "CC").toUpperCase()}</span>
                        )}
                      </div>
                      <p className="text-[11px] text-ui-dim truncate mt-0.5">
                        {kind === "guidance"
                          ? card.content
                          : (card.tags ?? []).length > 0
                            ? (card.tags ?? []).join(" · ")
                            : card.content.replace(/\s+/g, " ").slice(0, 48) || "无正文"}
                      </p>
                      <div className="flex flex-wrap items-center gap-1 mt-1">
                        <span className="text-[10px] text-ui-dim font-mono">v{card.revision}</span>
                        {kind === "character" && (card.greetings?.length ?? 0) > 0 && (
                          <span className="badge !py-0 !px-1.5 text-[10px]">{card.greetings?.length} 开场白</span>
                        )}
                        {kind === "character" && (card.linked_lorebook_id || card.has_embedded_worldbook) && (
                          <span className="badge !py-0 !px-1.5 text-[10px]">世界书</span>
                        )}
                        {kind === "character" && ((card.linked_regex_count ?? 0) > 0 || (card.embedded_regex_count ?? 0) > 0) && (
                          <span className="badge !py-0 !px-1.5 text-[10px]">正则</span>
                        )}
                      </div>
                    </div>
                  </button>

                  {kind === "guidance" && !trimmedQuery && allItems.length > 1 && (
                    <div className="materials-item-reorder">
                      <button type="button" className="icon-button !w-6 !h-6" aria-label={`置顶 ${card.name}`} title="移到第一位" disabled={index === 0 || Boolean(reorder.isPending)} onClick={() => moveCard(index, 0)}><ChevronsUp size={13} /></button>
                      <button type="button" className="icon-button !w-6 !h-6" aria-label={`上移 ${card.name}`} title="上移一位" disabled={index === 0 || Boolean(reorder.isPending)} onClick={() => moveCard(index, index - 1)}><ArrowUp size={13} /></button>
                      <button type="button" className="icon-button !w-6 !h-6" aria-label={`下移 ${card.name}`} title="下移一位" disabled={index === items.length - 1 || Boolean(reorder.isPending)} onClick={() => moveCard(index, index + 1)}><ArrowDown size={13} /></button>
                    </div>
                  )}
                </li>
              );
            })}
            {!cards.isLoading && !cards.error && items.length === 0 && (
              <li className="px-4 py-12 text-center text-xs text-ui-dim">
                还没有匹配的{meta.label}，可点击右上角新建或导入。
              </li>
            )}
          </ul>
        </aside>

        <div className="materials-detail" aria-label="资料编辑区">
          {effectiveSelectedId === "new" ? (
            <CardEditorPane
              key={`new-${kind}`}
              kind={kind}
              onClose={() => setSelectedId(null)}
              onSaved={(saved) => setSelectedId(saved.id)}
            />
          ) : activeCard ? (
            <CardEditorPane
              key={`${activeCard.id}-${activeCard.revision}`}
              kind={kind}
              card={activeCard}
              onClose={() => setSelectedId(null)}
              onSaved={(saved) => setSelectedId(saved.id)}
              onRequestDelete={(c) => { remove.reset(); setDeleting(c); }}
            />
          ) : (
            <div className="materials-detail-empty">
              <FileText size={28} className="text-ui-dim opacity-60" />
              <p className="text-sm font-medium text-ui-ink">选择左侧{meta.label}开始编辑</p>
              <p className="text-xs text-ui-dim max-w-sm text-center leading-6">
                {kind === "character"
                  ? "支持多选导入 SillyTavern CCv1/V2/V3 JSON 与 PNG 角色卡，自动提取头像、多开场白并支持一键拆包世界书与正则。"
                  : "支持多选 JSON、Markdown 或 TXT 文件，直接保存正文并用于对话装配。"}
              </p>
              <button type="button" className="btn primary btn-sm" onClick={() => setSelectedId("new")}>
                <Plus size={14} />新建{meta.label}
              </button>
            </div>
          )}
        </div>
      </div>

      {deleting && (
        <Dialog title="删除资料" onClose={() => { if (!remove.isPending) setDeleting(null); }}>
          <p className="text-sm leading-7 text-ui-dim">
            {kind === "guidance"
              ? `删除常用指导词「${deleting.name}」？已发送消息中的历史指导记录不受影响。`
              : `删除「${deleting.name}」？已创建会话中的资料快照会保留。`}
          </p>
          {remove.error && <p className="error-banner">{remove.error.message}</p>}
          <div className="dialog-actions">
            <button type="button" className="btn" disabled={remove.isPending} onClick={() => setDeleting(null)}>取消</button>
            <button type="button" className="btn danger" disabled={remove.isPending} onClick={() => remove.mutate(deleting.id)}>删除</button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
