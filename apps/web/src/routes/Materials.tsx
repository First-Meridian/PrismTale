import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ChevronsUp, GripVertical, Plus, Search, Upload, Users } from "lucide-react";
import { useRef, useState } from "react";
import { api, type CharacterCard, type MaterialKind } from "../lib/api";
import { NavLink } from "react-router-dom";
import { materialKinds } from "../lib/materialKinds";
import { Dialog } from "../components/Dialog";
import { MessageStats } from "../components/MessageStats";
import { usePersistentDraft } from "../lib/usePersistentDraft";
import { clearDraft } from "../lib/drafts";

function CardEditor({ card, kind, onClose }: { card?: CharacterCard; kind: MaterialKind; onClose: () => void }) {
  const queryClient = useQueryClient();
  const meta = materialKinds[kind];
  const initial = { name: card?.name ?? "", content: card?.content ?? "", tags: card?.tags ?? [], expected_revision: card?.revision ?? 1 };
  const draft = usePersistentDraft(`mychat-material-${kind}-${card?.id ?? "new"}`, initial, initial);
  const save = useMutation({ mutationFn: (body: typeof initial) => card ? api.updateMaterial(card.id, { ...body, kind }) : api.createMaterial({ name: body.name, content: body.content, tags: body.tags, kind }),
    onSuccess: (_result, submitted) => {
      draft.saved(submitted);
      void queryClient.invalidateQueries({ queryKey: ["characters"] });
      void queryClient.invalidateQueries({ queryKey: ["materials", kind] });
      void queryClient.invalidateQueries({ queryKey: ["preset-sync"] });
      onClose();
    } });
  const value = draft.value;
  return <Dialog title={`${card ? "编辑" : "新建"}${meta.label}`} wide onClose={() => { if (!save.isPending) onClose(); }}>
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (value.name.trim() && value.content.trim() && !save.isPending) save.mutate(structuredClone(value)); }}>
      <label className="field">名称<input value={value.name} maxLength={200} disabled={save.isPending} onChange={(event) => draft.setValue({ ...value, name: event.target.value })} /></label>
      <label className="field">设定正文<textarea rows={14} value={value.content} disabled={save.isPending} onChange={(event) => draft.setValue({ ...value, content: event.target.value })} placeholder={meta.placeholder} /></label>
      <MessageStats text={value.content} />
      <label className="field">标签（逗号分隔）<input value={value.tags.join(", ")} disabled={save.isPending} onChange={(event) => draft.setValue({ ...value, tags: event.target.value.split(/[,，]/) })} /></label>
      <p className="text-sm text-loom-dim">{meta.description}{kind === "guidance" ? "" : "保存到资料库后，可在创建会话时选择；已有会话保持冻结内容。"}</p>
      {draft.restored && <p className="warning-banner">已恢复未保存的草稿。</p>}
      {(save.error || draft.storageError) && <p className="error-banner">{save.error?.message || draft.storageError}</p>}
      <div className="dialog-actions"><button type="button" className="btn" disabled={save.isPending} onClick={onClose}>收起</button>
        <button type="button" className="btn" disabled={save.isPending} onClick={() => { draft.discard(); onClose(); }}>放弃草稿</button>
        <button className="btn primary" disabled={save.isPending || !value.name.trim() || !value.content.trim() || !draft.dirty}>{save.isPending ? "保存中…" : "保存资料"}</button></div>
    </form>
  </Dialog>;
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
  const remove = useMutation({ mutationFn: (id: string) => api.deleteMaterial(id), onSuccess: (_value, id) => {
    clearDraft(`mychat-material-${kind}-${id}`); setDeleting(null);
    void queryClient.invalidateQueries({ queryKey: ["characters"] });
    void queryClient.invalidateQueries({ queryKey: ["materials", kind] });
  } });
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
    setImporting(true); setImportResult("");
    let imported = 0;
    const errors: string[] = [];
    for (const file of files) {
      try { await api.importMaterial(file, kind); imported++; }
      catch (error) { errors.push(`${file.name}：${error instanceof Error ? error.message : String(error)}`); }
    }
    setImportResult(`已导入 ${imported} / ${files.length} 份资料。${errors.length ? "\n" + errors.join("\n") : ""}`);
    setImporting(false); void queryClient.invalidateQueries({ queryKey: ["characters"] });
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
  return <section className="library-page mx-auto max-w-4xl">
    <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="page-title">资料库</h1><div className="flex gap-2">
      <button className="btn" disabled={importing} onClick={() => input.current?.click()}><Upload size={15} />{importing ? "导入中…" : "导入资料"}</button>
      <button className="btn primary" onClick={() => setEditing("new")}><Plus size={15} />新建{meta.label}</button></div></div>
    <nav className="material-tabs" aria-label="资料分类">{Object.entries(materialKinds).map(([value, item]) => <NavLink key={value} to={item.path} aria-disabled={importing} onClick={(event) => { if (importing) event.preventDefault(); }}>{item.label}</NavLink>)}</nav>
    <p className="mt-3 text-sm text-loom-dim">{meta.description}{kind === "guidance" ? "支持拖拽或点击右侧排序按钮调整展示顺序，排在前面的指导词会优先展示在对话快捷栏的前三行。" : "创建会话时直接填入预设指定的空白位置并冻结。"}</p>
    <p className="mt-2 text-xs text-loom-dim">{kind === "character" ? "支持多选 JSON / PNG 卡，逐张导入。酒馆卡的描述、性格、场景和示例整理为正文；图片资源、世界书与扩展不自动执行。" : "支持多选 JSON、Markdown 或 TXT 文件，直接保存正文。JSON 使用 name、content 和可选 tags 字段。"}</p>
    <input ref={input} type="file" multiple accept={kind === "character" ? ".json,.png" : ".json,.md,.txt"} className="hidden" aria-label="导入资料文件" onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length) void importFiles(files); }} />
    {importResult && <p className="warning-banner whitespace-pre-wrap mt-3" role="status">{importResult}</p>}
    {cards.error && <p className="error-banner">{cards.error.message}<button className="text-button" onClick={() => void cards.refetch()}>重试</button></p>}
    {reorder.error && <p className="error-banner">{reorder.error.message}</p>}
    <div className="library-search"><Search size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索名称或标签" aria-label="搜索资料" />{kind === "guidance" && trimmedQuery && <span className="text-loom-dim">清空搜索后可调整排序 ·</span>}<span>{items.length} 份</span></div>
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
      <div className="preset-row-icon">{kind === "guidance" ? <span className="material-rank-handle" title={canReorder ? "拖拽调整展示顺序" : undefined}>{canReorder && <GripVertical size={15} />}<small>#{rankById.get(card.id) ?? index + 1}</small></span> : <Users size={18} />}</div>
      <div className="preset-row-info"><div><strong>{card.name}</strong>{kind === "guidance" && <p className="text-xs text-loom-dim mt-1 line-clamp-2">{card.content}</p>}<p className="text-xs text-loom-dim mt-1">{(card.tags ?? []).join(" · ") || "无标签"} · v{card.revision}</p><MessageStats text={card.content} /></div></div>
      <div className="preset-row-actions">
        {kind === "guidance" && !trimmedQuery && allItems.length > 1 && <>
          <button type="button" className="icon-button" aria-label={`置顶 ${card.name}`} title="移到第一位" disabled={index === 0 || Boolean(reorder.isPending)} onClick={() => moveCard(index, 0)}><ChevronsUp size={15} /></button>
          <button type="button" className="icon-button" aria-label={`上移 ${card.name}`} title="上移一位" disabled={index === 0 || Boolean(reorder.isPending)} onClick={() => moveCard(index, index - 1)}><ArrowUp size={15} /></button>
          <button type="button" className="icon-button" aria-label={`下移 ${card.name}`} title="下移一位" disabled={index === items.length - 1 || Boolean(reorder.isPending)} onClick={() => moveCard(index, index + 1)}><ArrowDown size={15} /></button>
        </>}
        <button className="btn subtle" onClick={() => setEditing(card)}>编辑</button>
        <button className="btn subtle" onClick={() => { remove.reset(); setDeleting(card); }}>删除</button>
      </div>
    </li>)}</ul>
    {!cards.isLoading && !cards.error && !items.length && <p className="page-state text-loom-dim">还没有匹配的资料，可新建或导入。</p>}
    {editing && <CardEditor key={editing === "new" ? "new" : editing.id} kind={kind} card={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    {deleting && <Dialog title="删除资料" onClose={() => { if (!remove.isPending) setDeleting(null); }}><p>{kind === "guidance" ? `删除常用指导词「${deleting.name}」？已发送消息中的历史指导记录不受影响。` : `删除「${deleting.name}」？已创建会话中的资料快照会保留。`}</p>
      {remove.error && <p className="error-banner">{remove.error.message}</p>}<div className="dialog-actions"><button className="btn" disabled={remove.isPending} onClick={() => setDeleting(null)}>取消</button><button className="btn danger" disabled={remove.isPending} onClick={() => remove.mutate(deleting.id)}>删除</button></div></Dialog>}
  </section>;
}
