import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Layers, LoaderCircle, MessageSquare, Moon, PanelLeftClose, PanelLeftOpen, Pin, Plus, Plug, Search, Settings as SettingsIcon, Sparkles, Sun, Trash2, Upload, Users } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { Dialog } from "./components/Dialog";
import { api, type Session } from "./lib/api";
import {
  createGenerationSoundTracker,
  reconcileServerSessions,
  recordLocalCompletion,
  recordLocalStart,
} from "./lib/generationSoundTracker";
import { playNotificationSound, unlockNotificationAudio } from "./lib/notificationSound";
import { createSidebarTracker, getSidebarSessionStatus, reconcileSidebarTracker, streamStatusSignature } from "./lib/sidebarSessionStatus";
import { useSoundSettingsStore } from "./stores/soundSettings";
import { useStreamStore } from "./stores/stream";
const Chat = lazy(() => import("./routes/Chat"));
import Home from "./routes/Home";
import NotFound from "./routes/NotFound";
const PresetEditor = lazy(() => import("./routes/PresetEditor"));
import Presets from "./routes/Presets";
const Providers = lazy(() => import("./routes/Providers"));
const Settings = lazy(() => import("./routes/Settings"));
const Materials = lazy(() => import("./routes/Materials"));
const Lorebooks = lazy(() => import("./routes/Lorebooks"));
const RegexRules = lazy(() => import("./routes/RegexRules"));

const NAV = [
  { to: "/presets", label: "预设库", icon: Layers },
  { to: "/lorebooks", label: "世界书", icon: BookOpen },
  { to: "/regex", label: "正则", icon: Sparkles },
  { to: "/characters", label: "资料库", icon: Users },
  { to: "/providers", label: "供应商", icon: Plug },
  { to: "/settings", label: "设置", icon: SettingsIcon },
];

export default function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem("app-theme") === "light" ? "light" : "dark");
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("app-sidebar") === "closed");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selecting, setSelecting] = useState(false);
  const [deleting, setDeleting] = useState<string[]>([]);
  const [importError, setImportError] = useState<string | null>(null);
  const [importingSession, setImportingSession] = useState(false);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const currentId = location.pathname.startsWith("/chat/") ? location.pathname.split("/")[2] : null;
  useStreamStore(streamStatusSignature);
  const statusTrackerRef = useRef(createSidebarTracker());
  const soundTrackerRef = useRef(createGenerationSoundTracker());
  const sessions = useQuery({
    queryKey: ["sessions"],
    queryFn: api.listSessions,
    refetchInterval: (q) => (q.state.data?.items.some((item) => item.active_run) ? 2000 : false),
  });
  const all = sessions.data?.items ?? [];
  statusTrackerRef.current = reconcileSidebarTracker(statusTrackerRef.current, {
    turns: useStreamStore.getState().turns,
    sessions: all,
    currentId,
  });

  useEffect(() => {
    const unlock = () => unlockNotificationAudio();
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  useEffect(() => {
    const syncLocal = (state: ReturnType<typeof useStreamStore.getState>) => {
      soundTrackerRef.current = recordLocalStart(soundTrackerRef.current, state.lastStarted);
      const result = recordLocalCompletion(soundTrackerRef.current, state.lastCompletion, Date.now());
      soundTrackerRef.current = result.tracker;
      if (result.outcome) {
        void playNotificationSound(result.outcome, useSoundSettingsStore.getState().settings);
      }
    };
    // Align tracker with any pre-existing signal seq on mount without replaying old sounds.
    const initial = useStreamStore.getState();
    if (initial.lastStarted) {
      soundTrackerRef.current = {
        ...soundTrackerRef.current,
        lastStartedSeq: Math.max(soundTrackerRef.current.lastStartedSeq, initial.lastStarted.seq),
      };
    }
    if (initial.lastCompletion) {
      soundTrackerRef.current = {
        ...soundTrackerRef.current,
        lastLocalSeq: Math.max(soundTrackerRef.current.lastLocalSeq, initial.lastCompletion.seq),
      };
    }
    return useStreamStore.subscribe(syncLocal);
  }, []);

  useEffect(() => {
    if (!sessions.data) return;
    const result = reconcileServerSessions(
      soundTrackerRef.current,
      sessions.data.items,
      useStreamStore.getState().turns,
      Date.now(),
    );
    soundTrackerRef.current = result.tracker;
    if (result.outcome) {
      void playNotificationSound(result.outcome, useSoundSettingsStore.getState().settings);
    }
  }, [sessions.data]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 220);
    return () => clearTimeout(timer);
  }, [query]);

  const searchHits = useQuery({
    queryKey: ["session-search", debouncedQuery],
    queryFn: () => api.searchSessions(debouncedQuery),
    enabled: debouncedQuery.length > 0,
  });

  const trimmedQuery = query.trim().toLowerCase();
  const hitBySessionId = new Map((searchHits.data?.items ?? []).map((hit) => [hit.session_id, hit]));
  const items = trimmedQuery
    ? all.filter(
        (item) =>
          `${item.title} ${item.model}`.toLowerCase().includes(trimmedQuery) ||
          (debouncedQuery === query.trim() && hitBySessionId.has(item.id)),
      )
    : all;

  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem("app-theme", theme); }, [theme]);
  useEffect(() => { localStorage.setItem("app-sidebar", collapsed ? "closed" : "open"); }, [collapsed]);
  useEffect(() => { setMobileOpen(false); }, [location.pathname]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault(); setCollapsed(false); setMobileOpen(true);
        requestAnimationFrame(() => search.current?.focus());
      }
      if (event.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const remove = useMutation({
    mutationFn: (ids: string[]) => api.bulkDeleteSessions(ids),
    onSuccess: (_data, ids) => {
      if (currentId && ids.includes(currentId)) navigate("/");
      setDeleting([]); setSelected(new Set()); setSelecting(false);
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });

  const togglePin = useMutation({
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) => api.updateSession(id, { pinned }),
    onSuccess: (updated) => {
      queryClient.setQueryData(["session", updated.id], updated);
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });

  const handleImportSessions = async (files: File[]) => {
    setImportingSession(true);
    setImportError(null);
    let lastImported: Session | null = null;
    const errors: string[] = [];
    for (const file of files) {
      try {
        const raw = JSON.parse(await file.text()) as unknown;
        lastImported = await api.importSession(raw);
      } catch (err) {
        errors.push(`${file.name}：${err instanceof Error ? err.message : String(err)}`);
      }
    }
    setImportingSession(false);
    void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    if (errors.length > 0) {
      setImportError(errors.join("\n"));
    } else if (lastImported) {
      setMobileOpen(false);
      navigate(`/chat/${lastImported.id}`);
    }
  };

  const toggle = (id: string) => setSelected((previous) => {
    const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next;
  });
  const compactRoute = location.pathname === "/" || Boolean(currentId) || /^\/presets\/.+/.test(location.pathname);

  return <div className={`app-shell ${collapsed ? "sidebar-collapsed" : ""} ${mobileOpen ? "sidebar-mobile-open" : ""}`}>
    {mobileOpen && <button className="sidebar-scrim" aria-label="关闭导航" onClick={() => setMobileOpen(false)} />}
    <aside className="app-sidebar" aria-label="主导航">
      <div className="brand-row"><Link className="brand" to="/"><Layers size={18} strokeWidth={1.6} /><span>PrismTale</span></Link><button className="icon-button sidebar-hide" title="收起侧栏" aria-label="收起侧栏" onClick={() => { setCollapsed(true); setMobileOpen(false); }}><PanelLeftClose size={16} /></button></div>
      <div className="flex items-center gap-1.5 mb-2.5">
        <Link to="/" className="new-chat flex-1 !mb-0" onClick={() => setMobileOpen(false)}><Plus size={16} /><span>新建对话</span></Link>
        <button type="button" className="icon-button sidebar-import-btn" title="从导出的 JSON 文件导入恢复对话" aria-label="导入对话" disabled={importingSession} onClick={() => importInput.current?.click()}><Upload size={15} /></button>
        <input ref={importInput} type="file" multiple accept=".json" className="hidden" aria-label="选择会话导入文件" onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length > 0) void handleImportSessions(files);
        }} />
      </div>
      <div className="sidebar-search"><Search size={15} /><input ref={search} aria-label="搜索会话" placeholder="搜标题或对话正文…" value={query} onChange={(event) => setQuery(event.target.value)} /><kbd>Ctrl K</kbd></div>
      <nav className="sidebar-nav">{NAV.map(({ to, label, icon: Icon }) => <NavLink to={to} key={to} className={({ isActive }) => isActive || (to === "/characters" && location.pathname.startsWith("/materials/")) ? "active" : ""}><Icon size={16} strokeWidth={1.7} />{label}</NavLink>)}</nav>
      <div className="session-heading"><span>对话 <span className="count">{all.length}</span></span><button className="text-button" onClick={() => { setSelecting(!selecting); setSelected(new Set()); }}>{selecting ? "完成" : "管理"}</button></div>
      {selecting && items.length > 0 && <label className="selection-bar"><input type="checkbox" checked={items.every((item) => selected.has(item.id))} onChange={(event) => setSelected(event.target.checked ? new Set(items.map((item) => item.id)) : new Set())} />选择搜索结果</label>}
      <div className="session-list">
        {sessions.isLoading && <p className="sidebar-empty">正在加载会话…</p>}
        {sessions.error && <div className="sidebar-empty">加载失败<button className="text-button" onClick={() => void sessions.refetch()}>重试</button></div>}
        {items.map((session) => {
          const searchHit = trimmedQuery ? hitBySessionId.get(session.id) : undefined;
          const targetHref = `/chat/${session.id}${searchHit?.message_id ? `?focus=${encodeURIComponent(searchHit.message_id)}` : ""}`;
          const rowStatus = getSidebarSessionStatus(statusTrackerRef.current, session.id, session.active_run);
          return <div key={session.id} className={`session-row ${currentId === session.id ? "active" : ""} ${session.pinned ? "session-pinned" : ""}`}>
            {selecting && <input type="checkbox" aria-label={`选择 ${session.title}`} checked={selected.has(session.id)} onChange={() => toggle(session.id)} />}
            <NavLink to={targetHref} title={`${session.title || "未命名会话"} · ${session.model}`}>
              <span>{session.title || "未命名会话"}</span>
              {searchHit?.snippet && <small className="text-[10px] text-ui-dim mt-0.5">{searchHit.snippet}</small>}
            </NavLink>
            {!selecting && <>
              {rowStatus === "generating" && (
                <span className="session-status session-status-loading" role="status" aria-label="正在生成回复" title="正在生成回复">
                  <LoaderCircle size={13} className="animate-spin" />
                </span>
              )}
              {rowStatus === "completed" && (
                <span className="session-status session-status-done" role="status" aria-label="回复生成完成" title="回复生成完成" />
              )}
              <button
                type="button"
                className={`icon-button session-pin ${session.pinned ? "pinned" : ""}`}
                aria-label={session.pinned ? `取消置顶 ${session.title}` : `置顶 ${session.title}`}
                title={session.pinned ? "取消置顶" : "置顶会话"}
                disabled={togglePin.isPending}
                onClick={() => togglePin.mutate({ id: session.id, pinned: !session.pinned })}
              >
                <Pin size={13} />
              </button>
              <button className="icon-button session-delete" aria-label={`删除 ${session.title}`} title="删除会话" onClick={() => { remove.reset(); setDeleting([session.id]); }}><Trash2 size={14} /></button>
            </>}
          </div>;
        })}
        {!sessions.isLoading && !sessions.error && items.length === 0 && <div className="sidebar-empty"><MessageSquare size={24} /><p>{query ? (searchHits.isFetching ? "正在检索消息正文…" : "没有找到匹配的会话或消息") : "从一个问题开始"}</p><small>{query ? "支持搜索会话标题、模型名称与对话正文" : "你的对话会保存在这里"}</small></div>}
      </div>
      {selected.size > 0 && <button className="btn danger mb-3" disabled={remove.isPending} onClick={() => { remove.reset(); setDeleting([...selected]); }}><Trash2 size={16} />删除选中（{selected.size}）</button>}
      <button className="theme-toggle" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? <Moon size={17} /> : <Sun size={17} />}<span>{theme === "dark" ? "深色外观" : "浅色外观"}</span><span className="text-xs text-ui-dim">切换</span></button>
    </aside>
    <div className="workspace">
      <div className="workspace-bar"><button className="icon-button" aria-label="展开侧栏" title="展开侧栏" onClick={() => { setCollapsed(false); setMobileOpen(true); }}><PanelLeftOpen size={19} /></button><Link to="/" className="font-semibold">PrismTale</Link><Link to="/" className="icon-button ml-auto" title="新建对话" aria-label="新建对话"><Plus size={19} /></Link></div>
      <main id="main-content" className={`app-main ${compactRoute ? "main-workspace" : "main-page"}`}>
        <Suspense fallback={<div className="page-state text-ui-dim">正在打开页面…</div>}><Routes>
          <Route path="/" element={<Home />} />
          <Route path="/chat/:sessionId" element={<Chat key={currentId} />} />
          <Route path="/presets" element={<Presets />} />
          <Route path="/presets/:presetId" element={<PresetEditor key={location.pathname} />} />
          <Route path="/lorebooks" element={<Lorebooks />} />
          <Route path="/regex" element={<RegexRules />} />
          <Route path="/providers" element={<Providers />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/characters" element={<Materials key="character" kind="character" />} />
          <Route path="/materials/world" element={<Materials key="world" kind="world_background" />} />
          <Route path="/materials/style" element={<Materials key="style" kind="writing_style" />} />
          <Route path="/materials/guidance" element={<Materials key="guidance" kind="guidance" />} />
          <Route path="*" element={<NotFound />} />
        </Routes></Suspense>
      </main>
    </div>
    {importError && <Dialog title="导入对话提示" onClose={() => setImportError(null)}><p className="error-banner whitespace-pre-wrap">{importError}</p><div className="dialog-actions"><button type="button" className="btn primary" onClick={() => setImportError(null)}>知道了</button></div></Dialog>}
    {deleting.length > 0 && <Dialog title="删除会话" onClose={() => { if (!remove.isPending) setDeleting([]); }}><p className="text-sm leading-7 text-ui-dim">确认删除 {deleting.length === 1 ? `「${all.find((item) => item.id === deleting[0])?.title || "未命名会话"}」` : `这 ${deleting.length} 个会话`}？消息和请求记录将一并删除，无法恢复。</p>{remove.error && <p className="error-banner">{String(remove.error)}</p>}<div className="dialog-actions"><button className="btn" disabled={remove.isPending} onClick={() => setDeleting([])}>取消</button><button className="btn danger" disabled={remove.isPending} onClick={() => remove.mutate(deleting)}><Trash2 size={16} />{remove.isPending ? "删除中…" : "确认删除"}</button></div></Dialog>}
  </div>;
}
