import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  CornerDownLeft,
  Layers,
  LoaderCircle,
  MessageSquare,
  Moon,
  Pin,
  Plug,
  Plus,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  Sun,
  Upload,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, lorebooksApi, presetsApi, type Session } from "../lib/api";

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  description?: string;
  badge?: string;
  icon: "chat" | "pin" | "plus" | "import" | "theme" | "preset" | "character" | "lorebook" | "regex" | "provider" | "settings";
  onSelect: () => void;
}

export function CommandPalette({
  open,
  theme,
  sessions,
  onClose,
  onNavigate,
  onToggleTheme,
  onOpenImport,
}: {
  open: boolean;
  theme: string;
  sessions: Session[];
  onClose: () => void;
  onNavigate: (to: string) => void;
  onToggleTheme: () => void;
  onOpenImport: () => void;
}) {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setQuery("");
      setDebouncedQuery("");
      setActiveIndex(0);
      if (!dialog.open) dialog.showModal();
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => clearTimeout(timer);
  }, [query]);

  const searchHits = useQuery({
    queryKey: ["session-search", debouncedQuery],
    queryFn: () => api.searchSessions(debouncedQuery),
    enabled: open && debouncedQuery.length > 0,
  });

  const presetsQuery = useQuery({
    queryKey: ["presets"],
    queryFn: presetsApi.list,
    enabled: open,
    staleTime: 30000,
  });

  const charactersQuery = useQuery({
    queryKey: ["characters"],
    queryFn: api.listCharacters,
    enabled: open,
    staleTime: 30000,
  });

  const lorebooksQuery = useQuery({
    queryKey: ["lorebooks"],
    queryFn: () => lorebooksApi.list(),
    enabled: open,
    staleTime: 30000,
  });

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const result: PaletteItem[] = [];

    const actions: PaletteItem[] = [
      {
        id: "act-new",
        group: "快速操作",
        label: "新建对话",
        description: "返回工作台首页开始新会话",
        badge: "首页",
        icon: "plus",
        onSelect: () => { onClose(); onNavigate("/"); },
      },
      {
        id: "act-import",
        group: "快速操作",
        label: "统一智能导入",
        description: "导入角色卡、预设、世界书、正则或酒馆对话",
        badge: "导入",
        icon: "import",
        onSelect: () => { onClose(); onOpenImport(); },
      },
      {
        id: "act-theme",
        group: "快速操作",
        label: theme === "dark" ? "切换为浅色外观" : "切换为深色外观",
        description: "即时切换界面深浅配色主题",
        badge: theme === "dark" ? "浅色" : "深色",
        icon: "theme",
        onSelect: () => { onToggleTheme(); onClose(); },
      },
      {
        id: "nav-presets",
        group: "页面导航",
        label: "预设库",
        description: "管理与编辑提示词预设工作区",
        icon: "preset",
        onSelect: () => { onClose(); onNavigate("/presets"); },
      },
      {
        id: "nav-characters",
        group: "页面导航",
        label: "资料库（角色 / 世界观 / 文风 / 指导词）",
        description: "管理角色卡与写作设定资料",
        icon: "character",
        onSelect: () => { onClose(); onNavigate("/characters"); },
      },
      {
        id: "nav-lorebooks",
        group: "页面导航",
        label: "世界书",
        description: "管理关键词触发的世界书条目",
        icon: "lorebook",
        onSelect: () => { onClose(); onNavigate("/lorebooks"); },
      },
      {
        id: "nav-regex",
        group: "页面导航",
        label: "正则规则",
        description: "管理文本替换、渲染美化与过滤规则",
        icon: "regex",
        onSelect: () => { onClose(); onNavigate("/regex"); },
      },
      {
        id: "nav-providers",
        group: "页面导航",
        label: "模型供应商",
        description: "配置 API 端点、密钥、代理与可用模型",
        icon: "provider",
        onSelect: () => { onClose(); onNavigate("/providers"); },
      },
      {
        id: "nav-settings",
        group: "页面导航",
        label: "系统设置",
        description: "提示音、HTML 渲染安全、全局宏、日志与备份",
        icon: "settings",
        onSelect: () => { onClose(); onNavigate("/settings"); },
      },
    ];

    // 1. Sessions (title/model match + full-text hits)
    const hitMap = new Map((searchHits.data?.items ?? []).map((hit) => [hit.session_id, hit]));
    const matchedSessions = q
      ? sessions.filter(
          (s) =>
            `${s.title ?? ""} ${s.model}`.toLowerCase().includes(q) ||
            (debouncedQuery === query.trim() && hitMap.has(s.id)),
        )
      : sessions.slice(0, 6);

    for (const s of matchedSessions.slice(0, q ? 10 : 6)) {
      const hit = q ? hitMap.get(s.id) : undefined;
      const href = `/chat/${s.id}${hit?.message_id ? `?focus=${encodeURIComponent(hit.message_id)}` : ""}`;
      result.push({
        id: `session-${s.id}`,
        group: q ? "匹配的会话与消息" : "最近对话",
        label: s.title || "未命名会话",
        description: hit?.snippet || s.model,
        badge: s.pinned ? "置顶" : undefined,
        icon: s.pinned ? "pin" : "chat",
        onSelect: () => { onClose(); onNavigate(href); },
      });
    }

    // 2. Presets (when searching)
    if (q) {
      for (const p of (presetsQuery.data?.items ?? []).filter((item) => item.name.toLowerCase().includes(q)).slice(0, 5)) {
        result.push({
          id: `preset-${p.id}`,
          group: "预设库",
          label: p.name,
          description: `v${p.version} · ${p.layers} 块 · ${p.fragments} 层`,
          badge: p.protocol === "classic_chat" ? "经典多轮" : "工具上下文",
          icon: "preset",
          onSelect: () => { onClose(); onNavigate(`/presets/${p.id}`); },
        });
      }

      // 3. Characters
      for (const c of (charactersQuery.data?.items ?? [])
        .filter((item) => item.name.toLowerCase().includes(q) || (item.tags ?? []).some((t) => t.toLowerCase().includes(q)))
        .slice(0, 5)) {
        result.push({
          id: `char-${c.id}`,
          group: "角色卡",
          label: c.name,
          description: (c.tags ?? []).length > 0 ? c.tags!.slice(0, 3).join(" · ") : c.content.slice(0, 60),
          badge: (c.greetings?.length ?? 0) > 0 ? `${c.greetings!.length} 开场白` : undefined,
          icon: "character",
          onSelect: () => { onClose(); onNavigate("/characters"); },
        });
      }

      // 4. Lorebooks
      for (const b of (lorebooksQuery.data?.items ?? []).filter((item) => item.name.toLowerCase().includes(q)).slice(0, 5)) {
        result.push({
          id: `lore-${b.id}`,
          group: "世界书",
          label: b.name,
          description: `${b.enabled_entry_count ?? 0}/${b.entry_count ?? 0} 条启用`,
          badge: b.scope === "global" ? "全局" : b.scope === "character" ? "角色" : "会话",
          icon: "lorebook",
          onSelect: () => { onClose(); onNavigate("/lorebooks"); },
        });
      }
    }

    // 5. Actions & Navigation
    const matchedActions = q
      ? actions.filter((a) => `${a.label} ${a.description ?? ""} ${a.badge ?? ""}`.toLowerCase().includes(q))
      : actions;
    result.push(...matchedActions);

    return result;
  }, [query, debouncedQuery, sessions, searchHits.data, presetsQuery.data, charactersQuery.data, lorebooksQuery.data, theme, onClose, onNavigate, onOpenImport, onToggleTheme]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-palette-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const grouped = useMemo(() => {
    const map = new Map<string, { item: PaletteItem; flatIndex: number }[]>();
    items.forEach((item, flatIndex) => {
      const bucket = map.get(item.group) ?? [];
      bucket.push({ item, flatIndex });
      map.set(item.group, bucket);
    });
    return [...map.entries()];
  }, [items]);

  const renderIcon = (kind: PaletteItem["icon"]) => {
    switch (kind) {
      case "pin": return <Pin size={16} strokeWidth={1.75} />;
      case "plus": return <Plus size={16} strokeWidth={1.75} />;
      case "import": return <Upload size={16} strokeWidth={1.75} />;
      case "theme": return theme === "dark" ? <Sun size={16} strokeWidth={1.75} /> : <Moon size={16} strokeWidth={1.75} />;
      case "preset": return <Layers size={16} strokeWidth={1.75} />;
      case "character": return <Users size={16} strokeWidth={1.75} />;
      case "lorebook": return <BookOpen size={16} strokeWidth={1.75} />;
      case "regex": return <Sparkles size={16} strokeWidth={1.75} />;
      case "provider": return <Plug size={16} strokeWidth={1.75} />;
      case "settings": return <SettingsIcon size={16} strokeWidth={1.75} />;
      default: return <MessageSquare size={16} strokeWidth={1.75} />;
    }
  };

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="ui-dialog command-palette-dialog"
      {...({ closedby: "any" } as Record<string, string>)}
      aria-label="全局命令面板"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="command-palette-input-row">
        <Search size={18} className="text-ui-faint shrink-0" />
        <input
          ref={inputRef}
          type="search"
          aria-label="搜索会话、消息、预设、角色、世界书或执行命令"
          placeholder="搜索会话、消息正文、预设、角色、世界书或快捷命令…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIndex((prev) => (items.length ? (prev + 1) % items.length : 0));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIndex((prev) => (items.length ? (prev - 1 + items.length) % items.length : 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              items[activeIndex]?.onSelect();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            }
          }}
        />
        {searchHits.isFetching && <LoaderCircle size={16} className="animate-spin text-ui-dim shrink-0" />}
        <button type="button" className="icon-button" aria-label="关闭命令面板" onClick={onClose}>
          <X size={16} />
        </button>
      </div>

      <div ref={listRef} className="command-palette-list" role="listbox" aria-label="命令与搜索结果">
        {grouped.map(([groupName, entries]) => (
          <div key={groupName} className="command-palette-group">
            <div className="command-palette-group-title">{groupName}</div>
            {entries.map(({ item, flatIndex }) => {
              const active = flatIndex === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-palette-index={flatIndex}
                  className={`command-palette-item ${active ? "is-active" : ""}`}
                  onMouseEnter={() => setActiveIndex(flatIndex)}
                  onClick={item.onSelect}
                >
                  <span className="command-palette-icon">{renderIcon(item.icon)}</span>
                  <span className="command-palette-copy">
                    <span className="command-palette-label">{item.label}</span>
                    {item.description && <span className="command-palette-desc">{item.description}</span>}
                  </span>
                  {item.badge && <span className="badge shrink-0">{item.badge}</span>}
                  {active && <CornerDownLeft size={14} className="text-ui-faint shrink-0" />}
                </button>
              );
            })}
          </div>
        ))}
        {items.length === 0 && (
          <div className="command-palette-empty">
            未找到匹配「{query}」的会话、资源或操作
          </div>
        )}
      </div>

      <footer className="command-palette-footer">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> 打开</span>
        <span><kbd>Esc</kbd> 关闭</span>
      </footer>
    </dialog>
  );
}
