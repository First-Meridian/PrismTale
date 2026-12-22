import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DndContext, PointerSensor, KeyboardSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, CornerUpLeft, Eye, FileText, GripVertical, ListTree, LockKeyhole, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { Link } from "react-router-dom";
import type { PresetField, PreviewOut, Trace } from "../lib/api";
import { Dialog } from "./Dialog";
import type { Spec, SpecFragment, SpecLayer } from "../lib/presetTypes";
import { isFragmentFrozen, orderedPresetFragments, orderedPresetLayers, UNFROZEN_FIELDS, type PresetNodeKind } from "../lib/presetStructure";
import { CopyButton } from "./Markdown";
import { Select } from "./Select";
import { MacroText } from "./MacroText";
import "./PresetWorkspace.css";

const ANCHORS: Record<string, string> = { start: "请求开头", pre_history: "历史之前", post_history: "历史之后", end: "请求结尾" };
const positionOf = (layer: SpecLayer, fragment?: SpecFragment) => {
  const injection = fragment?.injection ?? layer.injection;
  const orderSuffix = injection.mode === "depth" && injection.order != null && injection.order !== 100 ? ` · 权重 ${injection.order}` : "";
  const position = injection.mode === "depth" ? `距末尾 ${injection.depth} 条${orderSuffix}` : ANCHORS[injection.anchor] || "按顺序 · 历史之前";
  return fragment && !fragment.injection ? `随所属块 · ${position}` : position;
};
const previewText = (message: PreviewOut["messages"][number]) => message.tool_calls ? JSON.stringify(message.tool_calls, null, 2) : message.content;

function StructureFragment({ fragment, layer, selected, query, onSelect, onToggle }: {
  fragment: SpecFragment; layer: SpecLayer; selected: boolean; query: string;
  onSelect: (id: string) => void; onToggle: (id: string, current: boolean) => void;
}) {
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (selected) row.current?.scrollIntoView({ block: "nearest" }); }, [selected]);
  const disabled = Boolean(query) || layer.fragments.length < 2;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: fragment.id, disabled });
  return <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }}
    className={`structure-fragment ${selected ? "selected" : ""} ${isDragging ? "dragging" : ""}`}>
    <button ref={setActivatorNodeRef} {...attributes} {...listeners} type="button" className="structure-drag" disabled={disabled}
      aria-label={`排序层 ${layer.name} / ${fragment.name}`}
      title={query ? "清空搜索后排序" : layer.fragments.length < 2 ? "此块只有一个层" : "拖动调整块内层顺序；空格开始，方向键移动，空格确认，Esc 取消"}><GripVertical size={12} /></button>
    <input type="checkbox" aria-label={`启用层 ${fragment.name}`} checked={fragment.enabled} onChange={() => onToggle(fragment.id, fragment.enabled)} />
    <button ref={row} className="structure-fragment-select" aria-current={selected ? "true" : undefined}
      aria-label={`编辑层 ${layer.name} / ${fragment.name}`} onClick={() => onSelect(fragment.id)} title={fragment.name}>
      <span className={!fragment.enabled || (!layer.enabled && !fragment.locked) ? "text-ui-dim line-through" : ""}>{fragment.name || "未命名层"}</span>
      {!isFragmentFrozen(fragment, layer.fill_field) && <small title="非冻结层 · 修改可同步至已有对话">可同步</small>}
      <small data-role={fragment.role}>{fragment.role}</small>{fragment.locked && <LockKeyhole size={12} />}
    </button>
  </li>;
}

function StructureLayer({ layer, selectedId, query, onSelect, onToggle, onRemove, onReorderFragment, onAdd, onEdit }: {
  layer: SpecLayer; selectedId: string; query: string; onSelect: (id: string) => void; onToggle: (id: string, current: boolean) => void;
  onRemove: () => void; onReorderFragment: (fromId: string, toId: string) => void;
  onAdd: () => void; onEdit: () => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const containsSelection = layer.fragments.some((fragment) => fragment.id === selectedId);
  useEffect(() => { if (containsSelection) setCollapsed(false); }, [selectedId, containsSelection]);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: layer.id, disabled: Boolean(query) });
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const fragments = orderedPresetFragments(layer.fragments);
  const onFragmentDragEnd = ({ active, over }: DragEndEvent) => {
    if (!query && over && active.id !== over.id) onReorderFragment(String(active.id), String(over.id));
  };
  return <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={`structure-layer ${isDragging ? "dragging" : ""}`}>
    <div className="structure-layer-heading">
      <button {...attributes} {...listeners} className="structure-drag" disabled={Boolean(query)} aria-label={`排序块 ${layer.name}`} title={query ? "清空搜索后排序" : "拖动或用键盘排序"}><GripVertical size={14} /></button>
      <input type="checkbox" aria-label={`启用块 ${layer.name}`} checked={layer.enabled} onChange={() => onToggle(layer.id, layer.enabled)} />
      <button onClick={() => setCollapsed(!collapsed)} aria-expanded={!collapsed || Boolean(query)} title={layer.name}>{collapsed && !query ? <ChevronRight size={13} /> : <ChevronDown size={13} />}<span>{layer.name}</span><small>{layer.fragments.length}</small></button>
      <button type="button" className="icon-button" aria-label={`编辑块 ${layer.name}`} onClick={onEdit}><Pencil size={13} /></button>
      <button type="button" className="icon-button" aria-label={`在块 ${layer.name} 中新增层`} onClick={() => { setCollapsed(false); onAdd(); }}><Plus size={14} /></button>
      <button type="button" className="icon-button is-destructive" aria-label={`删除块 ${layer.name}`} onClick={onRemove}><Trash2 size={13} /></button>
    </div>
    {(!collapsed || query) && <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onFragmentDragEnd}
      accessibility={{ screenReaderInstructions: { draggable: "按空格开始排序层，使用上下方向键调整块内顺序，再按空格确认，按 Escape 取消。" } }}>
      <SortableContext items={fragments.map((fragment) => fragment.id)} strategy={verticalListSortingStrategy}>
        <ul className="structure-fragments">{fragments.filter((fragment) => !query || `${layer.name} ${fragment.name} ${fragment.content}`.toLowerCase().includes(query)).map((fragment) =>
          <StructureFragment key={fragment.id} fragment={fragment} layer={layer} selected={selectedId === fragment.id} query={query} onSelect={onSelect} onToggle={onToggle} />)}</ul>
        {!fragments.length && <button className="text-button structure-empty-add" onClick={onAdd}>添加第一个层</button>}
      </SortableContext>
    </DndContext>}
  </li>;
}

export function PresetWorkspace({ spec, preview, pending, stale, error, globals, fields, previewGuidance = false, onPreviewGuidanceChange, onPatchFragment, onPatchLayer, onToggle, onDragEnd, onSettings, onRemove, onMoveFragment, onReorderFragment, onAddLayer, onTransferLayer }: {
  spec: Spec; preview?: PreviewOut; pending: boolean; stale: boolean; error?: string; globals?: Record<string, string>;
  fields: PresetField[];
  previewGuidance?: boolean;
  onPreviewGuidanceChange?: (value: boolean) => void;
  onPatchFragment: (id: string, patch: Partial<SpecFragment>) => void;
  onPatchLayer: (id: string, patch: Partial<SpecLayer>) => void;
  onToggle: (id: string, current: boolean) => void; onDragEnd: (event: DragEndEvent) => void;
  onSettings: (tab: "vars" | "tools") => void;
  onRemove: (kind: PresetNodeKind, id: string) => void;
  onMoveFragment: (id: string, direction: -1 | 1) => void;
  onReorderFragment: (fromId: string, toId: string) => void;
  onAddLayer: (blockId: string) => void;
  onTransferLayer: (id: string, blockId: string) => void;
}) {
  const layers = orderedPresetLayers(spec.layers);
  const [selectedId, setSelectedId] = useState("");
  const selected = layers.flatMap((layer) => layer.fragments.map((fragment) => ({ layer, fragment }))).find(({ fragment }) => fragment.id === selectedId)
    ?? layers.flatMap((layer) => orderedPresetFragments(layer.fragments).map((fragment) => ({ layer, fragment })))[0];
  const id = selected?.fragment.id ?? "";
  const selectedField = selected?.fragment.fill_field || selected?.layer.fill_field || "";
  const contextSlot = selectedField === "conversation_context";
  const replyInstruction = selectedField === "reply_instruction";
  const turnDirection = selectedField === "turn_direction";
  const replyRevision = selectedField === "reply_revision";
  const guidanceSlot = turnDirection || replyRevision;
  const injection = selected?.fragment.injection ?? selected?.layer.injection;
  const [pane, setPane] = useState<"edit" | "preview">("edit");
  const [structureOpen, setStructureOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [previewMode, setPreviewMode] = useState<"block" | "full">("block");
  const [focusRequest, setFocusRequest] = useState(0);
  const [removing, setRemoving] = useState<{ kind: PresetNodeKind; id: string; name: string } | null>(null);
  const [editingBlock, setEditingBlock] = useState<{ id: string; name: string } | null>(null);
  const [structureWidth, setStructureWidth] = useState<number>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("app-preset-layout") || "{}") as { sw?: number };
      return typeof saved.sw === "number" && saved.sw >= 190 && saved.sw <= 440 ? saved.sw : 268;
    } catch { return 268; }
  });
  const [sourceRatio, setSourceRatio] = useState<number>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("app-preset-layout") || "{}") as { sr?: number };
      return typeof saved.sr === "number" && saved.sr >= 0.28 && saved.sr <= 0.76 ? saved.sr : 0.52;
    } catch { return 0.52; }
  });
  const [structureCollapsed, setStructureCollapsed] = useState(false);
  const [previewCollapsed, setPreviewCollapsed] = useState(false);
  const [draggingDivider, setDraggingDivider] = useState<"structure" | "split" | null>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const panesMainRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem("app-preset-layout", JSON.stringify({ sw: Math.round(structureWidth), sr: Number(sourceRatio.toFixed(3)) }));
    } catch { /* ignore storage quota */ }
  }, [structureWidth, sourceRatio]);

  const startStructureResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startW = structureWidth;
    setDraggingDivider("structure");
    const onMove = (e: PointerEvent) => {
      const next = Math.min(440, Math.max(196, startW + (e.clientX - startX)));
      setStructureWidth(next);
    };
    const onUp = () => {
      setDraggingDivider(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const startSplitResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const container = panesMainRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;
    setDraggingDivider("split");
    const onMove = (e: PointerEvent) => {
      const ratio = (e.clientX - rect.left) / rect.width;
      setSourceRatio(Math.min(0.76, Math.max(0.28, ratio)));
    };
    const onUp = () => {
      setDraggingDivider(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  useEffect(() => {
    if (!structureOpen) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setStructureOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [structureOpen]);
  const editor = useRef<HTMLTextAreaElement>(null);
  const sourcePanel = useRef<HTMLElement>(null);
  const scrollPositions = useRef<Record<string, number>>({});
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  useLayoutEffect(() => {
    if (editor.current) editor.current.scrollTop = scrollPositions.current[id] ?? 0;
    if (sourcePanel.current) sourcePanel.current.scrollTop = 0;
  }, [id]);
  useEffect(() => {
    if (focusRequest) { editor.current?.focus({ preventScroll: true }); editor.current?.scrollIntoView({ block: "nearest" }); }
  }, [focusRequest]);
  const select = (nextId: string, focus = false) => {
    setSelectedId(nextId); setPane("edit"); setStructureOpen(false);
    if (focus) { setQuery(""); setFocusRequest((current) => current + 1); }
  };
  const reorderFragment = (fromId: string, toId: string) => {
    setSelectedId(id);
    onReorderFragment(fromId, toId);
  };
  const ownTraces = stale ? [] : (preview?.traces ?? []).filter((trace) => trace.frag === id);
  const report = preview?.report.items.find((item) => item.identifier === id);
  const rendered = preview?.rendered_fragments?.[id];
  const blocked = selected && (!selected.fragment.enabled || (!selected.layer.enabled && !selected.fragment.locked));
  const fieldOptions = (current: string) => fields.map((field) => ({ value: field.value, label: field.label, description: field.description,
    disabled: Boolean(field.value && field.value !== current && layers.some((layer) => layer.fill_field === field.value || layer.fragments.some((fragment) => fragment.fill_field === field.value))) }));
  const ownFragments = selected ? orderedPresetFragments(selected.layer.fragments) : [];
  const ownIndex = ownFragments.findIndex((fragment) => fragment.id === id);
  const macroSource = (trace: Trace) => {
    const name = trace.raw.slice(2, -2).trim().split(/::|\s+/)[0];
    if (trace.kind === "runtime") return "每轮按需填入";
    if (trace.kind === "unknown") return "未定义";
    if (trace.kind === "macro") return Object.prototype.hasOwnProperty.call(spec.macros ?? {}, name) ? "本预设宏" : Object.prototype.hasOwnProperty.call(globals ?? {}, name) ? "全局宏" : "宏表";
    if (trace.kind === "var" || ["getvar", "setvar", "incvar", "decvar", "delvar"].includes(trace.kind)) return "装配中的变量";
    if (["user", "char"].includes(trace.kind)) return "身份与角色";
    return "内置宏";
  };
  const sources = new Map(layers.flatMap((layer) => layer.fragments.map((fragment) => [fragment.id, { layer, fragment }] as const)));
  const needle = query.trim().toLowerCase();
  const visibleLayers = layers.filter((layer) => !needle || `${layer.name} ${layer.fragments.map((fragment) => `${fragment.name} ${fragment.content}`).join(" ")}`.toLowerCase().includes(needle));
  const workspaceStyle = {
    "--structure-w": `${structureWidth}px`,
    "--source-flex": String(Math.round(sourceRatio * 1000)),
    "--preview-flex": String(Math.round((1 - sourceRatio) * 1000)),
  } as React.CSSProperties;

  return <div
    ref={workspaceRef}
    style={workspaceStyle}
    className={`preset-workspace showing-${pane} ${structureOpen ? "structure-open" : ""} ${structureCollapsed ? "structure-collapsed" : ""} ${previewCollapsed ? "preview-collapsed" : ""} ${draggingDivider ? "is-resizing" : ""}`}
  >
    <div className="workspace-mobile-toolbar"><button className="btn subtle" aria-label="打开预设结构" aria-expanded={structureOpen} onClick={() => setStructureOpen(!structureOpen)}><ListTree size={15} /><span>结构</span></button><div className="workspace-view-tabs" aria-label="编辑器视图"><button aria-pressed={pane === "edit"} className={pane === "edit" ? "active" : ""} onClick={() => setPane("edit")}><FileText size={14} />编辑</button><button aria-pressed={pane === "preview"} className={pane === "preview" ? "active" : ""} onClick={() => setPane("preview")}><Eye size={14} />预览</button></div></div>
    <button className="structure-backdrop" aria-label="关闭预设结构" onClick={() => setStructureOpen(false)} />
    <aside className="preset-structure" aria-label="预设结构">
      <div className="workspace-panel-title">
        <h2>预设结构</h2>
        <button className="structure-close icon-button" aria-label="收起预设结构" onClick={() => setStructureOpen(false)}><X size={16} /></button>
        <span>{layers.length} 块 · {layers.reduce((sum, layer) => sum + layer.fragments.length, 0)} 层</span>
        <button type="button" className="icon-button workspace-pane-toggle" title="收起左侧结构树" aria-label="收起左侧结构树" onClick={() => setStructureCollapsed(true)}>
          <PanelLeftClose size={16} />
        </button>
      </div>
      <div className="structure-search"><Search size={14} /><input aria-label="搜索块或层" placeholder="搜索名称或正文" value={query} onChange={(event) => setQuery(event.target.value)} />{query && <button aria-label="清空结构搜索" onClick={() => setQuery("")}><X size={13} /></button>}</div>
      <div className="structure-scroll"><DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}><SortableContext items={layers.map((layer) => layer.id)} strategy={verticalListSortingStrategy}><ul>{visibleLayers.map((layer) => <StructureLayer key={layer.id} layer={layer} selectedId={id} query={needle} onSelect={select} onToggle={onToggle} onRemove={() => setRemoving({ kind: "block", id: layer.id, name: layer.name })} onReorderFragment={reorderFragment} onAdd={() => onAddLayer(layer.id)} onEdit={() => setEditingBlock({ id: layer.id, name: layer.name })} />)}</ul></SortableContext></DndContext>{!visibleLayers.length && <p className="workspace-empty">没有匹配的块或层</p>}</div>
      <p className="workspace-footnote">块收纳层 · 拖动排序 · 各层插入位置优先</p>
    </aside>

    {!structureCollapsed && (
      <div
        className={`workspace-resizer ${draggingDivider === "structure" ? "is-active" : ""}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整左侧结构栏宽度"
        title="拖动调整宽度 · 双击重置"
        onPointerDown={startStructureResize}
        onDoubleClick={() => setStructureWidth(268)}
      />
    )}

    <div ref={panesMainRef} className="preset-panes-main">
      <section ref={sourcePanel} className="preset-source" aria-label="原文编辑">
        <div className="workspace-panel-title">
          {structureCollapsed && (
            <button type="button" className="icon-button workspace-pane-toggle" title="展开左侧结构树" aria-label="展开左侧结构树" onClick={() => setStructureCollapsed(false)}>
              <PanelLeftOpen size={16} />
            </button>
          )}
          <h2>原文编辑</h2>
          <span>模板</span>
          <button
            type="button"
            className="icon-button workspace-pane-toggle"
            title={previewCollapsed ? "展开右侧装配预览" : "收起右侧预览（专注写作）"}
            aria-label={previewCollapsed ? "展开右侧装配预览" : "收起右侧预览"}
            onClick={() => setPreviewCollapsed((prev) => !prev)}
          >
            {previewCollapsed ? <PanelRightOpen size={16} /> : <PanelRightClose size={16} />}
          </button>
        </div>
      {selected ? <>
        <div className="fragment-properties">
          <div className="fragment-tools">
            <p className="fragment-breadcrumb">块：{selected.layer.name} <ChevronRight size={12} /> 层：{selected.fragment.name}</p>
            <button className="icon-button" aria-label="上移" title="上移" disabled={ownIndex <= 0} onClick={() => { setSelectedId(id); onMoveFragment(id, -1); }}><ArrowUp size={15} /></button>
            <button className="icon-button" aria-label="下移" title="下移" disabled={ownIndex >= ownFragments.length - 1} onClick={() => { setSelectedId(id); onMoveFragment(id, 1); }}><ArrowDown size={15} /></button>
            <button className="icon-button is-destructive" aria-label="删除层" title="删除层" onClick={() => setRemoving({ kind: "layer", id, name: selected.fragment.name })}><Trash2 size={15} /></button>
          </div>
          <div className="fragment-grid">
          <label className="field">层名称<input aria-label="层名称" value={selected.fragment.name} onChange={(event) => onPatchFragment(id, { name: event.target.value })} /></label>
          <label className="field">消息角色<Select label="层消息角色" disabled={contextSlot} value={selected.fragment.role} options={[{value:"system",label:contextSlot ? "由工具协议决定" : "System · 系统"},{value:"user",label:"User · 用户"},{value:"assistant",label:"Assistant · 助手"}]} onChange={(role) => onPatchFragment(id, { role })} /></label>
          <label className="field">所属块<Select label="层所属块" value={selected.layer.id} options={layers.map((block) => ({ value: block.id, label: block.name }))}
            onChange={(target) => { setSelectedId(id); onTransferLayer(id, target); }} /></label>
          <label className="field">层填充字段<Select label="层填充字段" value={selectedField}
            disabled={Boolean(selected.layer.fill_field) || !fields.length} options={fieldOptions(selectedField)}
            onChange={(fill_field) => {
              const meta = fields.find((field) => field.value === fill_field);
              onPatchFragment(id, {
                fill_field,
                frozen: null,
                ...(!selected.fragment.content.trim() && meta?.default_content ? { content: meta.default_content } : {}),
                ...(fill_field === "turn_direction" || fill_field === "reply_revision" ? { role: "user" } : {}),
              });
            }} /></label>
          </div>
          {Boolean(selectedField) && <p className="form-note">{contextSlot
            ? "动态上下文层：每轮填入有效历史和本轮用户消息，展开为相邻的工具调用记录与结果。正文保持留空。"
            : replyInstruction
              ? "可直接编辑回复提交引导，也可调整位置或停用；后端按本层正文发送，不会额外追加默认引导。提交工具和必要的协议衔接仍然生效。"
              : turnDirection
                ? "按需激活层：发消息附带本轮指导，或修改重写不参考原稿时在此位置发送；平时不发送。可用 {{guidance}} 指定指导插入位置（未写则自动附在层末尾）。"
                : replyRevision
                  ? "按需激活层：勾选参考当前回复修改重写时在此位置发送；平时不发送。可用 {{draft}} 与 {{guidance}} 指定原稿和修改意见位置（未写则自动附在层末尾）。"
                  : selected.fragment.content.trim()
                    ? "已有手写正文，创建会话时不能用资料库覆盖。"
                    : "留空即可在创建会话时选择对应资料填充。"}</p>}
          {!contextSlot && <label className="check-row">
            <input
              type="checkbox"
              aria-label="随会话冻结"
              checked={isFragmentFrozen(selected.fragment, selected.layer.fill_field)}
              onChange={(event) => {
                const next = event.target.checked;
                const defaultFrozen = !UNFROZEN_FIELDS.has(selectedField);
                onPatchFragment(id, { frozen: next === defaultFrozen ? null : next });
              }}
            />
            <span>随会话冻结<span className="text-ui-dim">（取消勾选后，后续修改可在已有对话中点击「同步预设」应用）</span></span>
          </label>}
          <details className="fragment-advanced"><summary>层插入位置与属性 · {positionOf(selected.layer, selected.fragment)}</summary><div className="space-y-4"><p>以下设置仅作用于当前层，同一块中的其他层可独立设置。</p>
            <label className="field">插入位置<Select label="层插入位置" value={!selected.fragment.injection ? "inherit" : injection!.mode === "depth" ? "depth" : injection!.mode === "ordered" ? "ordered" : injection!.anchor} options={[{value:"inherit",label:`随所属块顺序（${positionOf(selected.layer)}）`},{value:"ordered",label:"按层顺序 · 历史之前"}, ...Object.entries(ANCHORS).map(([value,label]) => ({value,label})),{value:"depth",label:"从消息末尾指定位置"}]} onChange={(value) => onPatchFragment(id, { injection: value === "inherit" ? null : { mode: value === "depth" || value === "ordered" ? value : "anchor", anchor: value === "depth" || value === "ordered" ? "" : value, depth: injection!.depth || 0 } })} /></label>
            {injection!.mode === "depth" && <div className="grid gap-3 sm:grid-cols-2">
              <label className="field">距末尾消息数（@D 深度）<input aria-label="距末尾消息数" type="number" min={0} step={1} value={injection!.depth} onChange={(event) => onPatchFragment(id, { injection: { ...injection!, depth: Math.max(0, Math.floor(Number(event.target.value) || 0)) } })} /></label>
              <label className="field">同深度排序权重（越小越靠前）<input aria-label="同深度排序权重" type="number" step={1} value={injection!.order ?? 100} onChange={(event) => onPatchFragment(id, { injection: { ...injection!, order: Math.floor(Number(event.target.value) || 0) } })} /></label>
            </div>}
            <label className="field">相邻消息合并<Select label="层消息合并" value={selected.fragment.collapse ?? selected.layer.collapse} options={[{value:"system",label:"合并相邻同角色消息"},{value:"auto",label:"仅合并同一块内的同角色消息"},{value:"never",label:"保持独立消息"}]} onChange={(collapse) => onPatchFragment(id, {collapse})} /></label>
            <label className="check-row"><input type="checkbox" checked={selected.fragment.locked} onChange={(event) => onPatchFragment(id, {locked:event.target.checked})} />关闭所属块时仍保留此层</label>
          </div></details>
        </div>
        {blocked && <p className="workspace-notice">此层已停用，可继续编辑；启用后才会参与装配。</p>}
        <div className="source-text-area"><label htmlFor="preset-content-source">内容原文 <span>{contextSlot ? "后端每轮填充，可调整此层位置" : "保留宏表达式，右侧检查求值结果"}</span><span className="fragment-length">{contextSlot ? "动态内容" : `${selected.fragment.content.length.toLocaleString()} 字`}</span></label><textarea id="preset-content-source" ref={editor} aria-label="内容原文" readOnly={contextSlot && !selected.fragment.content} placeholder={contextSlot ? "有效历史 + 本轮用户消息" : ""} spellCheck={false} value={selected.fragment.content} onChange={(event) => onPatchFragment(id, {content:event.target.value})} onScroll={(event) => { scrollPositions.current[id] = event.currentTarget.scrollTop; }} /></div>
        <details className="fragment-macros" key={id}><summary>宏检查 <span>{stale ? "更新中" : `${ownTraces.length} 次求值`}</span></summary>
          <p className="workspace-footnote">按完整预设的执行顺序求值；创建对话时冻结结果。</p>
          <div className="macro-highlight"><MacroText raw={selected.fragment.content} traces={ownTraces} /></div>
          {!blocked && !stale && ownTraces.length > 0 && <ul className="macro-evaluations">{ownTraces.map((trace,index) => <li key={`${trace.offset}-${index}`}><div><code className={trace.kind === "unknown" ? "macro-unresolved" : ""}>{trace.raw}</code><span>{macroSource(trace)}</span></div><pre>{trace.result === "" ? "（空值）" : trace.result}</pre>{trace.kind === "unknown" && <button className="text-button" onClick={() => onSettings("vars")}>在本预设定义</button>}</li>)}</ul>}
          <div className="macro-actions"><button className="text-button" onClick={() => onSettings("vars")}>查看本预设宏表</button><Link className="text-button" to="/settings">全局宏</Link><Link className="text-button" to="/characters">资料库</Link></div>
        </details>
      </> : <p className="workspace-empty">请在块中添加层。角色、世界观和文风都可作为独立层。</p>}
      </section>

      {!previewCollapsed && (
        <div
          className={`workspace-resizer ${draggingDivider === "split" ? "is-active" : ""}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整编辑与预览栏比例"
          title="拖动调整比例 · 双击重置"
          onPointerDown={startSplitResize}
          onDoubleClick={() => setSourceRatio(0.52)}
        />
      )}

      <section className="preset-preview" aria-label="只读装配预览" aria-busy={pending || stale}>
        <div className="workspace-panel-title">
          <h2>装配预览</h2>
          <span><LockKeyhole size={11} />只读</span>
          <button type="button" className="icon-button workspace-pane-toggle" title="收起右侧预览" aria-label="收起右侧预览" onClick={() => setPreviewCollapsed(true)}>
            <PanelRightClose size={16} />
          </button>
        </div>
      <div className="preview-mode-tabs" aria-label="预览范围"><button aria-pressed={previewMode === "block"} className={previewMode === "block" ? "active" : ""} onClick={() => setPreviewMode("block")}>当前层</button><button aria-pressed={previewMode === "full"} className={previewMode === "full" ? "active" : ""} onClick={() => setPreviewMode("full")}>完整请求</button></div>
      {onPreviewGuidanceChange && <label className="preview-options">
        <input type="checkbox" checked={previewGuidance} onChange={(event) => onPreviewGuidanceChange(event.target.checked)} />
        <span>预览指导与改稿层效果（填入示例指导与原稿）</span>
      </label>}
      <p className="preview-caption">{previewMode === "block" ? "来自完整装配，包含前序变量的影响。" : `${preview?.messages.length ?? 0} 条消息 · 约 ${(preview?.approx_tokens ?? 0).toLocaleString()} tokens`}</p>
      {(pending || stale) && <p className="workspace-notice" role="status">正在更新预览，以下为上次结果…</p>}
      {error && <p className="error-banner">预览失败：{error}</p>}
      <div className={`preview-scroll ${stale ? "preview-stale" : ""}`}>
        {previewMode === "block" ? selected && <article className="preview-message"><header><span className="preview-role" data-role={selected.fragment.role}>{selected.fragment.role}</span><h3>{selected.fragment.name}</h3>{rendered !== undefined && <CopyButton text={rendered} />}</header>
          {contextSlot ? <pre>每轮在此插入 conversation_context 工具消息。切换到完整请求可查看位置。</pre> : blocked ? <p className="workspace-empty">此层不参与装配。</p> : rendered !== undefined ? <>
            {guidanceSlot && !previewGuidance && <p className="workspace-notice">此层平时无指导或修改要求时不发送；勾选上方「预览指导与改稿层效果」可查看填入示例后的完整效果。</p>}
            <pre>{rendered || "（求值后为空，不发送正文）"}</pre>
          </> : <p className="workspace-empty">{error ? "暂时无法预览" : report?.state === "empty" ? "求值后为空" : "等待完整装配结果…"}</p>}
          <button className="source-link" onClick={() => select(id,true)}><CornerUpLeft size={13} />定位原文</button>
        </article> : <>{(preview?.messages ?? []).map((message,index) => <article className="preview-message" key={index}><header><span className="preview-role" data-role={message.role}>{message.role}</span><small>#{index + 1} · {previewText(message).length.toLocaleString()} 字</small><CopyButton text={previewText(message)} /></header>
          <div className="preview-sources">{message.source_ids?.map((sourceId,sourceIndex) => {
            const source = sources.get(sourceId);
            return source ? <button key={`${sourceId}-${sourceIndex}`} disabled={stale} className={sourceId === id ? "source-link selected" : "source-link"} title={`定位原文：${source.layer.name} / ${source.fragment.name}`} onClick={() => select(sourceId,true)}><CornerUpLeft size={12} />{source.layer.name} / {source.fragment.name}</button>
              : <span key={sourceIndex} className="text-ui-dim">{sourceId === "<tool_protocol>" ? "工具协议衔接" : "会话历史"}</span>;
          })}</div><pre>{previewText(message)}</pre>{message.tool_call_id && <small>tool_call_id: {message.tool_call_id}</small>}</article>)}{preview && !preview.messages.length && <p className="workspace-empty">没有可发送的内容。请启用层或补充正文。</p>}</>}
      </div><p className="workspace-footnote">草稿模拟结果；日期和模型以创建对话时为准。</p>
      </section>
    </div>
    {editingBlock && <Dialog title="编辑块" onClose={() => setEditingBlock(null)}><form onSubmit={(event) => { event.preventDefault(); if (editingBlock.name.trim()) { onPatchLayer(editingBlock.id, { name: editingBlock.name.trim() }); setEditingBlock(null); } }}>
      <label className="field">块名称<input autoFocus maxLength={200} value={editingBlock.name} onChange={(event) => setEditingBlock({ ...editingBlock, name: event.target.value })} /></label>
      <p className="form-note mt-3">块只收纳层。字段、正文和插入位置在各层中设置。</p>
      <div className="dialog-actions"><button type="button" className="btn" onClick={() => setEditingBlock(null)}>取消</button><button className="btn primary" disabled={!editingBlock.name.trim()}>保存</button></div>
    </form></Dialog>}
    {removing && <Dialog title={removing.kind === "block" ? "删除块" : "删除层"} onClose={() => setRemoving(null)}>
      <p>删除「{removing.name}」{removing.kind === "block" ? "及其中所有层" : ""}？修改保存为新版本后生效。</p>
      <div className="dialog-actions"><button className="btn" onClick={() => setRemoving(null)}>取消</button><button className="btn danger" onClick={() => { onRemove(removing.kind, removing.id); setRemoving(null); }}>删除</button></div>
    </Dialog>}
  </div>;
}
