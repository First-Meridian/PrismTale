import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, CheckCircle2, Command, FileUp, Layers, LoaderCircle, LockKeyhole, LogOut, MessageSquare, Moon, PanelLeftClose, PanelLeftOpen, Pin, Plus, Plug, Search, Settings as SettingsIcon, Sparkles, Sun, Trash2, Upload, Users } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { CommandPalette } from "./components/CommandPalette";
import { Dialog } from "./components/Dialog";
import { api, authApi, importApi, type ImportInspectOut } from "./lib/api";
import {
  createGenerationSoundTracker,
  reconcileServerSessions,
  recordLocalCompletion,
  recordLocalStart,
} from "./lib/generationSoundTracker";
import { playNotificationSound, unlockNotificationAudio } from "./lib/notificationSound";
import { groupSessionsByDate } from "./lib/sessionGroups";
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

const IMPORT_SUMMARY_LABELS: Record<string, (val: unknown) => string> = {
  card_spec: (v) => `规格：${String(v).replace("chara_card_", "CC").toUpperCase()}`,
  has_avatar: (v) => (v ? "含角色头像" : "无内嵌头像"),
  asset_count: (v) => `内置资源：${String(v)} 个`,
  greetings_count: (v) => `开场白：${String(v)} 条`,
  worldbook_entries: (v) => `内嵌世界书：${String(v)} 条`,
  regex_count: (v) => `正则脚本：${String(v)} 条`,
  turns_count: (v) => `对话楼层：${String(v)} 层`,
  messages_with_swipes: (v) => `含多版本：${String(v)} 条`,
  character_name: (v) => `角色：${String(v)}`,
  user_name: (v) => `用户：${String(v)}`,
  qr_count: (v) => `快速回复：${String(v)} 条`,
  messages_count: (v) => `消息数：${String(v)} 条`,
  blocks_count: (v) => `提示词块：${String(v)} 个`,
  entries_count: (v) => `世界书条目：${String(v)} 条`,
};

function formatImportSummaryChip(key: string, value: unknown): string {
  const formatter = IMPORT_SUMMARY_LABELS[key];
  return formatter ? formatter(value) : `${key}: ${String(value)}`;
}

const RAIL_PRIMARY = [
  { to: "/presets", label: "预设库", icon: Layers },
  { to: "/lorebooks", label: "世界书", icon: BookOpen },
  { to: "/regex", label: "正则", icon: Sparkles },
  { to: "/characters", label: "资料库", icon: Users },
];

const RAIL_SYSTEM = [
  { to: "/providers", label: "供应商", icon: Plug },
  { to: "/settings", label: "设置", icon: SettingsIcon },
];

export default function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem("app-theme") === "light" ? "light" : "dark");
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("app-sidebar") === "closed");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selecting, setSelecting] = useState(false);
  const [deleting, setDeleting] = useState<string[]>([]);
  const [smartImportOpen, setSmartImportOpen] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importInspect, setImportInspect] = useState<ImportInspectOut | null>(null);
  const [importName, setImportName] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const currentId = location.pathname.startsWith("/chat/") ? location.pathname.split("/")[2] : null;
  useStreamStore(streamStatusSignature);
  const statusTrackerRef = useRef(createSidebarTracker());
  const soundTrackerRef = useRef(createGenerationSoundTracker());
  const authStatus = useQuery({
    queryKey: ["auth-status"],
    queryFn: authApi.status,
    retry: false,
    staleTime: 30000,
  });
  const authBlocked = Boolean(authStatus.data?.auth_enabled && !authStatus.data?.authenticated);
  const sessions = useQuery({
    queryKey: ["sessions"],
    queryFn: api.listSessions,
    enabled: !authStatus.isLoading && !authBlocked,
    refetchInterval: (q) => (q.state.data?.items.some((item) => item.active_run) ? 2000 : false),
  });
  const all = sessions.data?.items ?? [];
  statusTrackerRef.current = reconcileSidebarTracker(statusTrackerRef.current, {
    turns: useStreamStore.getState().turns,
    sessions: all,
    currentId,
  });

  useEffect(() => {
    const onUnauthorized = () => {
      void queryClient.invalidateQueries({ queryKey: ["auth-status"] });
    };
    window.addEventListener("prismtale:unauthorized", onUnauthorized);
    return () => window.removeEventListener("prismtale:unauthorized", onUnauthorized);
  }, [queryClient]);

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
  const items = useMemo(
    () =>
      trimmedQuery
        ? all.filter(
            (item) =>
              `${item.title} ${item.model}`.toLowerCase().includes(trimmedQuery) ||
              (debouncedQuery === query.trim() && hitBySessionId.has(item.id)),
          )
        : all,
    [all, trimmedQuery, debouncedQuery, query, hitBySessionId],
  );
  const sessionGroups = useMemo(() => groupSessionsByDate(items), [items]);

  useEffect(() => {
    const root = document.documentElement;
    if (root.dataset.theme && root.dataset.theme !== theme) {
      root.classList.add("theme-switching");
      root.dataset.theme = theme;
      requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove("theme-switching")));
    } else {
      root.dataset.theme = theme;
    }
    localStorage.setItem("app-theme", theme);
  }, [theme]);
  useEffect(() => { localStorage.setItem("app-sidebar", collapsed ? "closed" : "open"); }, [collapsed]);
  useEffect(() => { setMobileOpen(false); }, [location.pathname]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
      if (event.key === "Escape") {
        setMobileOpen(false);
        document.querySelectorAll<HTMLDetailsElement>("details.dropdown[open]").forEach((el) => {
          el.open = false;
        });
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      document.querySelectorAll<HTMLDetailsElement>("details.dropdown[open]").forEach((el) => {
        if (!target || !el.contains(target)) el.open = false;
      });
    };
    window.addEventListener("keydown", listener);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", listener);
      document.removeEventListener("pointerdown", onPointerDown);
    };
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

  const loginMutation = useMutation({
    mutationFn: (pwd: string) => authApi.login(pwd),
    onSuccess: () => {
      setLoginPassword("");
      setLoginError(null);
      void queryClient.invalidateQueries({ queryKey: ["auth-status"] });
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
    onError: (err) => {
      setLoginError(err instanceof Error ? err.message : String(err));
    },
  });

  const logoutMutation = useMutation({
    mutationFn: () => authApi.logout(),
    onSuccess: () => {
      queryClient.clear();
      void queryClient.invalidateQueries({ queryKey: ["auth-status"] });
    },
  });

  const resetSmartImport = () => {
    setImportFile(null);
    setImportInspect(null);
    setImportName("");
    setImportError(null);
    setDragOver(false);
  };

  const inspectSmartFile = async (file: File) => {
    setImportFile(file);
    setImportInspect(null);
    setImportError(null);
    setImportBusy(true);
    try {
      const result = await importApi.inspect(file);
      setImportInspect(result);
      setImportName(result.name || "");
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(false);
    }
  };

  const commitSmartImport = async () => {
    if (!importFile || importBusy) return;
    setImportBusy(true);
    setImportError(null);
    try {
      const result = await importApi.commit(importFile, importName.trim() || undefined);
      for (const key of ["sessions", "characters", "materials", "presets", "lorebooks", "regex-rules"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      setSmartImportOpen(false);
      resetSmartImport();
      setMobileOpen(false);
      if (result.route) navigate(result.route);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(false);
    }
  };

  const toggle = (id: string) => setSelected((previous) => {
    const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next;
  });
  const isChatArea = location.pathname === "/" || Boolean(currentId);
  const compactRoute = isChatArea || /^\/presets\/.+/.test(location.pathname);

  if (authStatus.isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-ui-bg text-ui-dim gap-2 text-sm">
        <LoaderCircle size={16} className="animate-spin" />
        <span>正在连接 PrismTale…</span>
      </div>
    );
  }

  if (authBlocked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-ui-bg p-6" style={{ backgroundImage: "radial-gradient(ellipse 65% 45% at 50% 20%, var(--ui-accent-soft), transparent 70%)" }}>
        <form
          className="w-full max-w-sm rounded-2xl border border-ui-line bg-ui-panel p-7 shadow-2xl space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (loginPassword && !loginMutation.isPending) loginMutation.mutate(loginPassword);
          }}
        >
          <div className="flex items-center gap-2.5">
            <span className="brand-mark"><Layers size={15} strokeWidth={2} /></span>
            <h1 className="text-base font-semibold text-ui-ink">PrismTale</h1>
            <span className="badge badge-accent ml-auto"><LockKeyhole size={11} />访问保护</span>
          </div>
          <p className="text-xs leading-6 text-ui-dim">
            服务端已配置访问密码（<code>APP_AUTH_PASSWORD</code>）。请输入密码以解锁本工作区。
          </p>
          <label className="field">
            访问密码
            <input
              type="password"
              autoFocus
              autoComplete="current-password"
              placeholder="输入访问密码…"
              value={loginPassword}
              disabled={loginMutation.isPending}
              onChange={(event) => setLoginPassword(event.target.value)}
            />
          </label>
          {loginError && <p className="error-banner !mt-0">{loginError}</p>}
          <button type="submit" className="btn primary w-full" disabled={!loginPassword || loginMutation.isPending}>
            {loginMutation.isPending ? "验证中…" : "登录进入"}
          </button>
        </form>
      </div>
    );
  }

  return <div className={`app-shell ${collapsed ? "sidebar-collapsed" : ""} ${mobileOpen ? "sidebar-mobile-open" : ""}`}>
    {mobileOpen && <button className="sidebar-scrim" aria-label="关闭导航" onClick={() => setMobileOpen(false)} />}
    <div className="app-nav-dock">
      <nav className="app-rail" aria-label="模块导航">
        <Link className="rail-brand" to="/" title="PrismTale 首页" aria-label="PrismTale 首页" onClick={() => setMobileOpen(false)}>
          <span className="brand-mark"><Layers size={15} strokeWidth={2} /></span>
        </Link>
        <div className="rail-group">
          <button
            type="button"
            className={`rail-item ${isChatArea ? "active" : ""}`}
            title={isChatArea ? (collapsed ? "展开对话列表" : "收起对话列表") : "返回对话工作区"}
            aria-label="对话工作区"
            onClick={() => {
              if (mobileOpen) {
                setMobileOpen(false);
                if (!isChatArea) navigate("/");
                return;
              }
              if (isChatArea) {
                setCollapsed((prev) => !prev);
              } else {
                setCollapsed(false);
                navigate("/");
              }
            }}
          >
            <MessageSquare size={18} strokeWidth={1.75} />
            <span className="rail-label">对话</span>
          </button>
          {RAIL_PRIMARY.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              title={label}
              aria-label={label}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) =>
                `rail-item ${isActive || (to === "/characters" && location.pathname.startsWith("/materials/")) || (to === "/presets" && location.pathname.startsWith("/presets/")) ? "active" : ""}`
              }
            >
              <Icon size={18} strokeWidth={1.75} />
              <span className="rail-label">{label}</span>
            </NavLink>
          ))}
        </div>

        <div className="rail-spacer" />

        <div className="rail-group rail-bottom">
          <button
            type="button"
            className="rail-item"
            title="全局搜索与命令面板 (Ctrl K)"
            aria-label="打开命令面板"
            onClick={() => setPaletteOpen(true)}
          >
            <Command size={17} strokeWidth={1.75} />
            <span className="rail-label">命令</span>
          </button>
          <button
            type="button"
            className="rail-item"
            title="智能导入：角色卡 / 预设 / 世界书 / 正则 / 对话记录"
            aria-label="智能导入文件"
            onClick={() => { resetSmartImport(); setSmartImportOpen(true); }}
          >
            <Upload size={17} strokeWidth={1.75} />
            <span className="rail-label">导入</span>
          </button>
          <div className="rail-divider" />
          {RAIL_SYSTEM.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              title={label}
              aria-label={label}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) => `rail-item ${isActive ? "active" : ""}`}
            >
              <Icon size={17} strokeWidth={1.75} />
              <span className="rail-label">{label}</span>
            </NavLink>
          ))}
          {authStatus.data?.auth_enabled && authStatus.data?.authenticated && (
            <button
              type="button"
              className="rail-item"
              title="退出登录并锁定"
              aria-label="退出登录"
              disabled={logoutMutation.isPending}
              onClick={() => logoutMutation.mutate()}
            >
              <LogOut size={17} strokeWidth={1.75} />
              <span className="rail-label">退出</span>
            </button>
          )}
          <button
            type="button"
            className="rail-item"
            title={theme === "dark" ? "切换为浅色外观" : "切换为深色外观"}
            aria-label={theme === "dark" ? "切换为浅色外观" : "切换为深色外观"}
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          >
            {theme === "dark" ? <Sun size={17} strokeWidth={1.75} /> : <Moon size={17} strokeWidth={1.75} />}
            <span className="rail-label">{theme === "dark" ? "浅色" : "深色"}</span>
          </button>
        </div>
      </nav>

      <aside className="app-sidebar" aria-label="会话列表">
        <div className="brand-row !mb-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[14px] font-semibold tracking-tight text-ui-ink">对话</span>
            <span className="count">{all.length}</span>
          </div>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              className="text-button !text-[11.5px]"
              onClick={() => { setSelecting(!selecting); setSelected(new Set()); }}
            >
              {selecting ? "完成" : "管理"}
            </button>
            <button
              type="button"
              className="icon-button sidebar-hide"
              title="收起会话列表"
              aria-label="收起会话列表"
              onClick={() => { setCollapsed(true); setMobileOpen(false); }}
            >
              <PanelLeftClose size={16} />
            </button>
          </div>
        </div>
        <div className="flex items-center gap-1.5 mb-2">
          <Link to="/" className="new-chat flex-1 !mb-0" onClick={() => setMobileOpen(false)}>
            <Plus size={15} />
            <span>新建对话</span>
          </Link>
        </div>
        <div className="sidebar-search">
          <Search size={14} />
          <input
            ref={search}
            aria-label="过滤会话"
            placeholder="筛选标题或正文…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button
            type="button"
            className="sidebar-kbd-btn"
            title="打开全局命令面板 (Ctrl K)"
            aria-label="打开全局命令面板"
            onClick={() => setPaletteOpen(true)}
          >
            <kbd>Ctrl K</kbd>
          </button>
        </div>
        {selecting && items.length > 0 && (
          <label className="selection-bar">
            <input
              type="checkbox"
              checked={items.every((item) => selected.has(item.id))}
              onChange={(event) => setSelected(event.target.checked ? new Set(items.map((item) => item.id)) : new Set())}
            />
            全选当前列表（{items.length}）
          </label>
        )}
        <div className="session-list">
          {sessions.isLoading && <p className="sidebar-empty">正在加载会话…</p>}
          {sessions.error && <div className="sidebar-empty">加载失败<button className="text-button" onClick={() => void sessions.refetch()}>重试</button></div>}
          {sessionGroups.map((group) => (
            <section key={group.key} className="session-group" aria-label={group.label}>
              <div className="session-group-label">{group.label}</div>
              {group.items.map((session) => {
                const searchHit = trimmedQuery ? hitBySessionId.get(session.id) : undefined;
                const targetHref = `/chat/${session.id}${searchHit?.message_id ? `?focus=${encodeURIComponent(searchHit.message_id)}` : ""}`;
                const rowStatus = getSidebarSessionStatus(statusTrackerRef.current, session.id, session.active_run);
                return (
                  <div key={session.id} className={`session-row ${currentId === session.id ? "active" : ""} ${session.pinned ? "session-pinned" : ""}`}>
                    {selecting && <input type="checkbox" aria-label={`选择 ${session.title}`} checked={selected.has(session.id)} onChange={() => toggle(session.id)} />}
                    <NavLink to={targetHref} title={`${session.title || "未命名会话"} · ${session.model}`}>
                      <span>{session.title || "未命名会话"}</span>
                      {searchHit?.snippet ? (
                        <small className="text-[10px] text-ui-dim mt-0.5">{searchHit.snippet}</small>
                      ) : (
                        <small className="session-row-sub">{session.model.split("/").pop() || session.model}</small>
                      )}
                    </NavLink>
                    {!selecting && (
                      <>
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
                      </>
                    )}
                  </div>
                );
              })}
            </section>
          ))}
          {!sessions.isLoading && !sessions.error && items.length === 0 && (
            <div className="sidebar-empty">
              <MessageSquare size={24} />
              <p>{query ? (searchHits.isFetching ? "正在检索消息正文…" : "没有找到匹配的会话或消息") : "从一个问题开始"}</p>
              <small>{query ? "支持搜索会话标题、模型名称与对话正文" : "你的对话会按时间分组保存在这里"}</small>
            </div>
          )}
        </div>
        {selected.size > 0 && (
          <button className="btn danger mt-2" disabled={remove.isPending} onClick={() => { remove.reset(); setDeleting([...selected]); }}>
            <Trash2 size={15} />删除选中（{selected.size}）
          </button>
        )}
      </aside>
    </div>
    <div className="workspace">
      <div className="workspace-bar">
        <button className="icon-button" aria-label="展开导航" title="展开导航" onClick={() => { setCollapsed(false); setMobileOpen(true); }}><PanelLeftOpen size={18} /></button>
        <Link to="/" className="brand"><span className="brand-mark"><Layers size={13} strokeWidth={2} /></span><span>PrismTale</span></Link>
        <button type="button" className="icon-button ml-auto" aria-label="搜索与命令" title="打开命令面板" onClick={() => setPaletteOpen(true)}><Search size={17} /></button>
        <Link to="/" className="icon-button" title="新建对话" aria-label="新建对话"><Plus size={18} /></Link>
      </div>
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
    {smartImportOpen && (
      <Dialog title="统一智能导入（自动识别格式）" wide onClose={() => { if (!importBusy) { setSmartImportOpen(false); resetSmartImport(); } }}>
        <div className="space-y-4">
          <p className="text-xs leading-6 text-ui-dim">
            支持拖拽或选择任意 SillyTavern / PrismTale 文件：角色卡（<code>.png</code> / <code>.charx</code> / CCv1–v3 <code>.json</code>）、预设、世界书、正则脚本、快捷回复（Quick Replies）、酒馆聊天记录（<code>.jsonl</code>）或 PrismTale 对话备份，系统将自动识别并预览兼容性报告。
          </p>
          <div
            role="button"
            tabIndex={0}
            className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors cursor-pointer ${dragOver ? "border-ui-accent bg-ui-soft" : "border-ui-line bg-ui-bg/60 hover:border-ui-dim"}`}
            onClick={() => importInput.current?.click()}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); importInput.current?.click(); } }}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const file = e.dataTransfer.files?.[0];
              if (file) void inspectSmartFile(file);
            }}
          >
            <FileUp size={26} className="mx-auto mb-2 text-ui-dim" />
            <p className="text-sm font-medium text-ui-ink">
              {importFile ? `已选择：${importFile.name}（${(importFile.size / 1024).toFixed(1)} KB）` : "点击选择或将文件拖拽到此区域"}
            </p>
            <p className="mt-1 text-xs text-ui-dim">支持 .png / .charx / .json / .jsonl · 最大 25 MB</p>
          </div>
          <input
            ref={importInput}
            type="file"
            accept=".png,.charx,.json,.jsonl"
            className="hidden"
            aria-label="选择智能导入文件"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void inspectSmartFile(file);
            }}
          />
          {importBusy && !importInspect && (
            <p className="flex items-center gap-2 text-xs text-ui-dim"><LoaderCircle size={14} className="animate-spin" />正在解析文件结构与兼容性…</p>
          )}
          {importError && <p className="error-banner !mt-0 whitespace-pre-wrap">{importError}</p>}
          {importInspect && (
            <div className="rounded-lg border border-ui-line bg-ui-bg p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <CheckCircle2 size={15} className="text-green-400" />
                <span className="font-semibold text-sm text-ui-ink">{importInspect.label}</span>
                <span className="badge font-mono">{importInspect.kind}</span>
              </div>
              <label className="field">
                导入后名称（可自定义）
                <input
                  value={importName}
                  maxLength={200}
                  disabled={importBusy}
                  onChange={(e) => setImportName(e.target.value)}
                />
              </label>
              {importInspect.summary && Object.keys(importInspect.summary).length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(importInspect.summary).map(([k, v]) => (
                    <span key={k} className="badge">{formatImportSummaryChip(k, v)}</span>
                  ))}
                </div>
              )}
              {(importInspect.compatibility ?? []).length > 0 && (
                <ul className="space-y-1 text-ui-dim list-disc pl-4">
                  {(importInspect.compatibility ?? []).map((item, idx) => <li key={idx}>{item}</li>)}
                </ul>
              )}
              {(importInspect.warnings ?? []).length > 0 && (
                <div className="warning-banner !mt-0 text-xs">
                  {(importInspect.warnings ?? []).map((w, idx) => <p key={idx}>· {w}</p>)}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="dialog-actions">
          {importFile && (
            <button type="button" className="btn subtle mr-auto" disabled={importBusy} onClick={() => importInput.current?.click()}>
              更换文件
            </button>
          )}
          <button type="button" className="btn" disabled={importBusy} onClick={() => { setSmartImportOpen(false); resetSmartImport(); }}>取消</button>
          <button
            type="button"
            className="btn primary"
            disabled={importBusy || !importFile || !importInspect}
            onClick={() => void commitSmartImport()}
          >
            {importBusy ? "导入中…" : "确认导入并前往"}
          </button>
        </div>
      </Dialog>
    )}
    <CommandPalette
      open={paletteOpen}
      theme={theme}
      sessions={all}
      onClose={() => setPaletteOpen(false)}
      onNavigate={(to) => navigate(to)}
      onToggleTheme={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
      onOpenImport={() => { resetSmartImport(); setSmartImportOpen(true); }}
    />
    {deleting.length > 0 && <Dialog title="删除会话" onClose={() => { if (!remove.isPending) setDeleting([]); }}><p className="text-sm leading-7 text-ui-dim">确认删除 {deleting.length === 1 ? `「${all.find((item) => item.id === deleting[0])?.title || "未命名会话"}」` : `这 ${deleting.length} 个会话`}？消息和请求记录将一并删除，无法恢复。</p>{remove.error && <p className="error-banner">{String(remove.error)}</p>}<div className="dialog-actions"><button className="btn" disabled={remove.isPending} onClick={() => setDeleting([])}>取消</button><button className="btn danger" disabled={remove.isPending} onClick={() => remove.mutate(deleting)}><Trash2 size={16} />{remove.isPending ? "删除中…" : "确认删除"}</button></div></Dialog>}
  </div>;
}
