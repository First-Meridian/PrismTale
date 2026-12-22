import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUp, Check, Layers, LoaderCircle, MessageSquare, Pin, Play, SlidersHorizontal, Sparkles, UserRound, Users, X } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { api, lorebooksApi, presetsApi } from "../lib/api";
import { Dialog } from "../components/Dialog";
import { GuidanceSnippetBar } from "../components/GuidanceSnippetBar";
import { Select } from "../components/Select";
import { SessionCharacters } from "../components/SessionCharacters";
import { SessionMaterialSelect } from "../components/SessionMaterialSelect";
import { runChatTurn } from "../lib/chatTurn";
import { clearDraft, readTextDraft, writeTextDraft } from "../lib/drafts";
import { appendGuidanceSnippet } from "../lib/guidanceSnippets";
import { playNotificationSound } from "../lib/notificationSound";
import { useSoundSettingsStore } from "../stores/soundSettings";

export default function Home() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const providers = useQuery({ queryKey: ["providers"], queryFn: api.listProviders });
  const presets = useQuery({ queryKey: ["presets"], queryFn: presetsApi.list });
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: api.listSessions });

  const [model, setModel] = useState(() => localStorage.getItem("app-last-model") || "");
  const [customModel, setCustomModel] = useState<string | null>(null);
  const [chosenProvider, setChosenProvider] = useState(() => localStorage.getItem("app-last-provider") || "");
  const [presetId, setPresetId] = useState("");
  const cards = useQuery({ queryKey: ["characters"], queryFn: api.listCharacters });
  const [userCardId, setUserCardId] = useState("");
  const [characterIds, setCharacterIds] = useState<string[]>([]);
  const worlds = useQuery({ queryKey: ["materials", "world_background"], queryFn: () => api.listMaterials("world_background") });
  const styles = useQuery({ queryKey: ["materials", "writing_style"], queryFn: () => api.listMaterials("writing_style") });
  const guidanceLibrary = useQuery({ queryKey: ["materials", "guidance"], queryFn: () => api.listMaterials("guidance") });
  const lorebooksQuery = useQuery({ queryKey: ["lorebooks"], queryFn: () => lorebooksApi.list() });
  const guidanceSnippets = guidanceLibrary.data?.items ?? [];
  const [worldCardId, setWorldCardId] = useState("");
  const [styleCardId, setStyleCardId] = useState("");
  const [lorebookIds, setLorebookIds] = useState<string[]>([]);
  const [protocol, setProtocol] = useState<"" | "classic_chat" | "tool_context">("");
  const [streamMode, setStreamMode] = useState<"default" | "on" | "off">("default");
  const [greetingChoice, setGreetingChoice] = useState<string>("auto");
  const preset = useQuery({ queryKey: ["preset", presetId], queryFn: () => presetsApi.detail(presetId), enabled: Boolean(presetId) });
  const [seed, setSeed] = useState("42");
  const [input, setInput] = useState(() => readTextDraft("app-new-chat-draft"));
  const [direction, setDirection] = useState(() => readTextDraft("app-new-chat-direction"));
  const [directionOpen, setDirectionOpen] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { setDraftError(writeTextDraft("app-new-chat-draft", input)); }, [input]);
  useEffect(() => { writeTextDraft("app-new-chat-direction", direction); }, [direction]);
  useLayoutEffect(() => {
    if (textarea.current) {
      textarea.current.style.height = "auto";
      textarea.current.style.height = `${Math.min(textarea.current.scrollHeight, 240)}px`;
    }
  }, [input]);

  const providerList = (providers.data?.items ?? []).filter((item) => item.enabled !== false);
  const providerId = providerList.some((item) => item.id === chosenProvider) ? chosenProvider : providerList[0]?.id || "";
  const currentProvider = providerList.find((item) => item.id === providerId);
  const models = [...new Set([...(currentProvider?.models ?? []), ...(currentProvider?.default_model ? [currentProvider.default_model] : [])])];
  // keep the provider's default model unless the user picked one from its list
  const picked = model && models.includes(model) ? model : (models.includes(currentProvider?.default_model ?? "") ? currentProvider?.default_model : models[0]);
  const effectiveModel = (models.length > 0 ? picked : customModel ?? currentProvider?.default_model) ?? "";
  const validSeed = seed.trim() === "" || Number.isSafeInteger(Number(seed));
  const selectedCharacters = (cards.data?.items ?? []).filter((card) => characterIds.includes(card.id));
  const availableGreetings = selectedCharacters.flatMap((card) =>
    (card.greetings ?? []).map((item) => ({
      value: `${card.id}:${item.index}`,
      cardId: card.id,
      cardName: card.name,
      index: item.index,
      label: selectedCharacters.length > 1 ? `${card.name} · ${item.label}` : item.label,
      text: item.text,
    })),
  );
  const resolvedGreeting = greetingChoice === "none"
    ? null
    : availableGreetings.find((item) => item.value === greetingChoice) ?? (greetingChoice === "auto" ? availableGreetings[0] ?? null : null);

  const create = useMutation({
    mutationFn: ({
      text,
      characterIdsOverride,
      greetingOverride,
    }: {
      text: string;
      direction?: string;
      characterIdsOverride?: string[];
      greetingOverride?: { cardId: string; cardName: string; index: number } | null;
    }) => {
      const effectiveCharacters = characterIdsOverride ?? characterIds;
      const effectiveGreeting = greetingOverride !== undefined ? greetingOverride : resolvedGreeting;
      return api.createSession({
        provider_id: providerId,
        model: effectiveModel.trim(),
        title: text ? text.slice(0, 36) : effectiveGreeting ? `${effectiveGreeting.cardName} · 新对话` : "新会话",
        preset_id: presetId || null,
        user_card_id: userCardId || null,
        character_ids: effectiveCharacters,
        world_card_id: worldCardId || null,
        style_card_id: styleCardId || null,
        ...(lorebookIds.length > 0 ? { lorebook_ids: lorebookIds } : {}),
        seed: seed.trim() === "" ? null : Number(seed),
        ...(protocol ? { protocol } : {}),
        ...(streamMode === "default" ? {} : { stream: streamMode === "on" }),
        ...(effectiveGreeting ? { greeting_card_id: effectiveGreeting.cardId, greeting_index: effectiveGreeting.index } : {}),
      });
    },
    onSuccess: (session, payload) => {
      localStorage.setItem("app-last-provider", session.provider_id ?? "");
      localStorage.setItem("app-last-model", session.model);
      if (payload.text) {
        clearDraft("app-new-chat-draft");
        clearDraft("app-new-chat-direction");
      }
      queryClient.setQueryData(["session", session.id], session);
      if (session.greeting) {
        void queryClient.invalidateQueries({ queryKey: ["messages", session.id] });
      } else {
        queryClient.setQueryData(["messages", session.id], { items: [] });
      }
      if (payload.text) void runChatTurn(queryClient, session.id, { text: payload.text, ...(payload.direction ? { direction: payload.direction } : {}) });
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      navigate(`/chat/${session.id}`);
    },
    onError: (_error, payload) => {
      if (payload.text) {
        void playNotificationSound("error", useSoundSettingsStore.getState().settings);
      }
    },
  });

  const selectedPreset = presets.data?.items.find((item) => item.id === presetId);
  const slots = presetId ? preset.data?.fill_slots : undefined;
  const validCards = (!userCardId || (cards.data?.items.some((card) => card.id === userCardId) && (!presetId || slots?.user_profile?.available)))
    && (!characterIds.length || (characterIds.every((id) => cards.data?.items.some((card) => card.id === id)) && (!presetId || slots?.character_profiles?.available)))
    && (!worldCardId || (worlds.data?.items.some((item) => item.id === worldCardId) && (!presetId || slots?.world_background?.available)))
    && (!styleCardId || (styles.data?.items.some((item) => item.id === styleCardId) && (!presetId || slots?.writing_style?.available)));
  const ready = Boolean(providerId && effectiveModel.trim() && validSeed && validCards && !create.isPending);
  const send = () => {
    if (ready && input.trim()) {
      create.mutate({ text: input.trim(), direction: direction.trim() || undefined });
    }
  };
  const handlePresetChange = (id: string) => {
    setPresetId(id);
    setUserCardId("");
    setCharacterIds([]);
    setWorldCardId("");
    setStyleCardId("");
    setGreetingChoice("auto");
  };
  const canPickCharacters = !presetId || Boolean(slots?.character_profiles?.available);
  const canPickUser = !presetId || Boolean(slots?.user_profile?.available);
  const canPickWorld = !presetId || Boolean(slots?.world_background?.available);
  const canPickStyle = !presetId || Boolean(slots?.writing_style?.available);
  const toggleCharacterCard = (id: string) => {
    if (!canPickCharacters || create.isPending) return;
    if (id === userCardId) setUserCardId("");
    setCharacterIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
    if (greetingChoice !== "none") setGreetingChoice("auto");
  };
  const quickLaunchCharacter = (card: NonNullable<typeof cards.data>["items"][number]) => {
    if (!providerId || !effectiveModel.trim() || !validSeed || !canPickCharacters || create.isPending) return;
    const firstGreeting = card.greetings?.[0];
    const nextChars = characterIds.includes(card.id) ? characterIds : [card.id];
    create.mutate({
      text: "",
      characterIdsOverride: nextChars,
      greetingOverride: firstGreeting ? { cardId: card.id, cardName: card.name, index: firstGreeting.index } : null,
    });
  };
  const quickCharacters = (cards.data?.items ?? []).slice(0, 6);
  const recentSessions = (sessions.data?.items ?? []).slice(0, 3);
  const advancedCount = Number(Boolean(protocol)) + Number(streamMode !== "default") + lorebookIds.length + Number(Boolean(worldCardId)) + Number(Boolean(styleCardId));

  return (
    <section className="new-conversation">
      <header className="new-conversation-toolbar">
        <div className="model-picker">
          <Select label="供应商" variant="ghost" value={providerId} disabled={create.isPending || providers.isLoading}
            placeholder={providers.isLoading ? "加载中…" : "选择供应商"}
            options={providerList.map((provider) => ({ value: provider.id, label: provider.name }))}
            onChange={(value) => { setChosenProvider(value); setModel(""); setCustomModel(null); }} />
          <span className="model-picker-divider" />
          {models.length ? <Select label="模型" variant="ghost" value={effectiveModel} disabled={create.isPending} searchable
            options={models.map((item) => ({ value: item, label: item.split("/").pop() || item, description: item.includes("/") ? item : undefined }))}
            onChange={setModel} /> : <input aria-label="模型名称" placeholder="输入模型名称" value={effectiveModel} disabled={create.isPending} onChange={(event) => setCustomModel(event.target.value)} />}
        </div>
        <button type="button" className="btn subtle btn-sm" title="全部会话选项（协议、流式、世界书、开场白、随机种子）" aria-label="对话选项" onClick={() => setOptionsOpen(true)}>
          <SlidersHorizontal size={15} />
          <span className="hidden sm:inline">高级选项</span>
          {advancedCount > 0 && <span className="badge badge-accent text-[10px] !py-0 !px-1.5">{advancedCount}</span>}
        </button>
      </header>
      <div className="new-conversation-center">
        <div className="new-conversation-content home-studio-content">
          <div className="home-hero-heading">
            <span className="home-hero-badge" aria-hidden="true"><Layers size={21} strokeWidth={1.9} /></span>
            <h1>有什么可以帮你？</h1>
            <p className="home-hero-sub">
              {selectedPreset
                ? `已选预设「${selectedPreset.name}」${selectedCharacters.length ? ` · ${selectedCharacters.length} 位出场角色` : ""}`
                : selectedCharacters.length
                  ? `已选 ${selectedCharacters.map((c) => c.name).join("、")}${resolvedGreeting ? " · 可直接携带开场白开聊" : ""}`
                  : "快速选择预设与角色卡，或直接输入开始自由对话"}
            </p>
          </div>

          <form className="composer home-composer" onSubmit={(event) => { event.preventDefault(); send(); }}>
            {selectedCharacters.length > 0 && (
              <div className="home-selected-strip" aria-label="已选出场角色">
                <span className="text-[11px] text-ui-dim inline-flex items-center gap-1 shrink-0"><Users size={12} />出场：</span>
                {selectedCharacters.map((card) => (
                  <span key={card.id} className="home-selected-chip">
                    {card.avatar_url && <img src={card.avatar_url} alt="" className="home-chip-avatar" />}
                    <span>{card.name}</span>
                    <button
                      type="button"
                      aria-label={`移除角色 ${card.name}`}
                      onClick={() => toggleCharacterCard(card.id)}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
                {resolvedGreeting && (
                  <button
                    type="button"
                    className="btn primary btn-sm ml-auto !py-1 !px-2.5 !text-[11.5px]"
                    disabled={!ready}
                    onClick={() => create.mutate({ text: "" })}
                  >
                    <Play size={11} fill="currentColor" />
                    <span>带开场白开聊</span>
                  </button>
                )}
              </div>
            )}
            <textarea ref={textarea} rows={3} aria-label="第一条消息" placeholder={resolvedGreeting ? "输入你的第一句开场，或点击上方「带开场白开聊」直接进入剧情…" : "输入消息…"} value={input} disabled={create.isPending}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); send(); } }} />
            {directionOpen && <div className="composer-direction">
              <div className="composer-direction-header">
                <span>本轮回复指导 · 仅首轮生成生效，不进入后续历史</span>
                <div className="flex flex-wrap items-center gap-2">
                  <Link className="text-button" to="/materials/guidance">管理常用词</Link>
                  {direction && <button type="button" className="text-button" onClick={() => setDirection("")}>清空</button>}
                </div>
              </div>
              {guidanceSnippets.length > 0 && <GuidanceSnippetBar
                snippets={guidanceSnippets}
                disabled={create.isPending}
                ariaLabel="常用指导词选择"
                onSelect={(content) => setDirection((current) => appendGuidanceSnippet(current, content))}
              />}
              <textarea
                rows={2}
                aria-label="本轮回复指导"
                placeholder="填写对本轮回复的额外指导…"
                value={direction}
                disabled={create.isPending}
                onChange={(event) => setDirection(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    send();
                  }
                }}
              />
            </div>}
            <div className="composer-bottom">
              <div className="home-inline-pills">
                <div className="home-pill-select" title="选择会话预设">
                  <Layers size={13} className="text-ui-dim shrink-0" />
                  <Select
                    label="预设"
                    variant="ghost"
                    value={presetId}
                    disabled={create.isPending}
                    searchable
                    options={[
                      { value: "", label: "无预设" },
                      ...(presets.data?.items ?? []).map((p) => ({
                        value: p.id,
                        label: p.name,
                        description: `v${p.version} · ${p.protocol === "classic_chat" ? "经典多轮" : "工具上下文"}`,
                      })),
                    ]}
                    onChange={handlePresetChange}
                  />
                </div>
                {(cards.data?.items ?? []).length > 0 && canPickUser && (
                  <div className="home-pill-select" title="选择你的用户人设卡">
                    <UserRound size={13} className="text-ui-dim shrink-0" />
                    <Select
                      label="用户人设"
                      variant="ghost"
                      value={userCardId}
                      disabled={create.isPending}
                      searchable
                      options={[
                        { value: "", label: "默认用户" },
                        ...(cards.data?.items ?? [])
                          .filter((c) => !characterIds.includes(c.id))
                          .map((c) => ({ value: c.id, label: c.name })),
                      ]}
                      onChange={setUserCardId}
                    />
                  </div>
                )}
                {(worlds.data?.items ?? []).length > 0 && canPickWorld && (
                  <div className="home-pill-select hidden sm:inline-flex" title="选择世界观设定">
                    <Select
                      label="世界观"
                      variant="ghost"
                      value={worldCardId}
                      disabled={create.isPending}
                      options={[
                        { value: "", label: "世界观：无" },
                        ...(worlds.data?.items ?? []).map((w) => ({ value: w.id, label: `世界观：${w.name}` })),
                      ]}
                      onChange={setWorldCardId}
                    />
                  </div>
                )}
                {(styles.data?.items ?? []).length > 0 && canPickStyle && (
                  <div className="home-pill-select hidden md:inline-flex" title="选择文风设定">
                    <Select
                      label="文风"
                      variant="ghost"
                      value={styleCardId}
                      disabled={create.isPending}
                      options={[
                        { value: "", label: "文风：无" },
                        ...(styles.data?.items ?? []).map((s) => ({ value: s.id, label: `文风：${s.name}` })),
                      ]}
                      onChange={setStyleCardId}
                    />
                  </div>
                )}
                <button type="button" className={`copy-button ${direction.trim() ? "composer-direction-active" : ""}`} aria-expanded={directionOpen} onClick={() => setDirectionOpen((open) => !open)}>
                  <Sparkles size={13} />
                  <span>{direction.trim() ? "已设指导" : "本轮指导"}</span>
                </button>
                <button type="button" className="copy-button" onClick={() => setOptionsOpen(true)} title="打开完整对话选项（协议、世界书、开场白、随机种子）">
                  <SlidersHorizontal size={13} />
                  <span>更多</span>
                </button>
              </div>
              <button className="send-button" type="submit" aria-label="发送消息" title="发送消息" disabled={!ready || !input.trim()}>{create.isPending ? <LoaderCircle size={17} className="animate-spin" /> : <ArrowUp size={18} />}</button>
            </div>
          </form>

          {providers.error && <p className="error-banner">供应商加载失败：{providers.error.message}<button className="text-button" onClick={() => void providers.refetch()}>重试</button></p>}
          {providers.data && !providerList.length && <p className="setup-hint">连接模型后即可开始。<Link to="/providers">添加供应商</Link></p>}
          {!validSeed && <p className="error-banner">随机种子必须为整数。<button className="text-button" onClick={() => setOptionsOpen(true)}>修改选项</button></p>}
          {!validCards && <p className="error-banner">所选资料或填充位置不可用。<button className="text-button" onClick={() => setOptionsOpen(true)}>修改资料选择</button></p>}
          {create.error && <p className="error-banner" role="alert">{create.error.message}</p>}
          {draftError && <p className="error-banner">{draftError}</p>}

          {/* Quick-Start Character Cards */}
          {quickCharacters.length > 0 && canPickCharacters && (
            <section className="home-section" aria-label="快速开局角色">
              <div className="home-section-head">
                <h2>快速开局角色</h2>
                <Link to="/characters" className="home-section-link">
                  <span>全部角色（{cards.data?.items.length ?? 0}）</span>
                  <ArrowRight size={13} />
                </Link>
              </div>
              <div className="home-char-grid">
                {quickCharacters.map((card) => {
                  const isPicked = characterIds.includes(card.id);
                  const greetingCount = card.greetings?.length ?? 0;
                  const monogram = (card.name.trim()[0] || "?").toUpperCase();
                  return (
                    <div key={card.id} className={`home-char-card ${isPicked ? "is-selected" : ""}`}>
                      <button
                        type="button"
                        className="home-char-card-main"
                        aria-pressed={isPicked}
                        disabled={create.isPending}
                        onClick={() => toggleCharacterCard(card.id)}
                      >
                        <div className="home-char-avatar">
                          {card.avatar_url ? (
                            <img src={card.avatar_url} alt={card.name} loading="lazy" />
                          ) : (
                            <span>{monogram}</span>
                          )}
                          {isPicked && (
                            <span className="home-char-check" aria-hidden="true"><Check size={11} /></span>
                          )}
                        </div>
                        <div className="home-char-meta">
                          <div className="home-char-name">{card.name}</div>
                          <div className="home-char-sub">
                            {(card.tags ?? []).length > 0
                              ? card.tags!.slice(0, 2).join(" · ")
                              : card.content.replace(/\s+/g, " ").slice(0, 36) || "角色设定卡"}
                          </div>
                        </div>
                      </button>
                      <div className="home-char-foot">
                        <span className="text-[11px] text-ui-dim">
                          {greetingCount > 0 ? `${greetingCount} 条开场白` : "点击加入出场"}
                        </span>
                        {greetingCount > 0 && (
                          <button
                            type="button"
                            className="home-char-launch"
                            disabled={!providerId || !effectiveModel.trim() || !validSeed || create.isPending}
                            title={`使用「${card.name}」的开场白立即开始新对话`}
                            onClick={() => quickLaunchCharacter(card)}
                          >
                            <Play size={10} fill="currentColor" />
                            <span>开聊</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Continue Recent Sessions */}
          {recentSessions.length > 0 && (
            <section className="home-section" aria-label="继续最近对话">
              <div className="home-section-head">
                <h2>继续最近对话</h2>
              </div>
              <div className="home-recent-grid">
                {recentSessions.map((item) => (
                  <Link key={item.id} to={`/chat/${item.id}`} className="home-recent-card">
                    <span className="home-recent-icon">
                      {item.pinned ? <Pin size={13} /> : <MessageSquare size={13} />}
                    </span>
                    <span className="home-recent-copy">
                      <span className="home-recent-title">{item.title || "未命名会话"}</span>
                      <span className="home-recent-model">{item.model.split("/").pop() || item.model}</span>
                    </span>
                    <ArrowRight size={13} className="text-ui-dim shrink-0" />
                  </Link>
                ))}
              </div>
            </section>
          )}

          <p className="new-conversation-hint">Enter 发送 · Shift + Enter 换行 · Ctrl K 全局命令面板</p>
        </div>
      </div>

      {optionsOpen && <Dialog title="对话选项" onClose={() => setOptionsOpen(false)}>
        <div className="space-y-5">
          <label className="field">预设<Select label="预设" value={presetId} onChange={handlePresetChange} disabled={create.isPending} searchable
            options={[{ value: "", label: "纯对话 · 不使用预设" }, ...(presets.data?.items ?? []).map((preset) => ({ value: preset.id, label: preset.name, description: `v${preset.version} · ${preset.layers} 块 · ${preset.fragments} 层 · ${preset.protocol === "classic_chat" ? "经典多轮" : "工具上下文"}` }))]} /></label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="field">对话协议
              <Select label="对话协议" value={protocol} disabled={create.isPending}
                onChange={(val) => setProtocol(val as "" | "classic_chat" | "tool_context")}
                options={[
                  { value: "", label: selectedPreset ? `跟随预设（${selectedPreset.protocol === "classic_chat" ? "经典多轮" : "工具上下文"}）` : "跟随默认（工具上下文）" },
                  { value: "classic_chat", label: "经典多轮（classic_chat）", description: "原生多轮 + @D 深度 + 预填充，完整兼容酒馆预设" },
                  { value: "tool_context", label: "工具上下文（tool_context）", description: "conversation_context + submit_reply 工具模式" },
                ]} />
            </label>
            <label className="field">流式传输
              <Select label="流式传输" value={streamMode} disabled={create.isPending}
                onChange={(val) => setStreamMode(val as "default" | "on" | "off")}
                options={[
                  { value: "default", label: "跟随预设设置" },
                  { value: "on", label: "开启流式输出（默认）" },
                  { value: "off", label: "关闭流式（等待完整响应）" },
                ]} />
            </label>
          </div>
          {presets.error && <p className="error-banner">预设加载失败：{presets.error.message}</p>}
          {preset.error && <p className="error-banner">预设字段加载失败：{preset.error.message}</p>}
          <SessionCharacters cards={cards.data?.items ?? []} slots={slots} disabled={create.isPending || cards.isLoading || Boolean(presetId && !preset.data)}
            userId={userCardId} participantIds={characterIds} onUser={setUserCardId} onParticipants={(ids) => { setCharacterIds(ids); if (greetingChoice !== "none") setGreetingChoice("auto"); }} />
          {availableGreetings.length > 0 && (
            <div className="space-y-2 rounded-lg border border-ui-line bg-ui-bg/60 p-3">
              <label className="field">角色开场白（第 0 楼）
                <Select
                  label="角色开场白"
                  value={resolvedGreeting ? resolvedGreeting.value : "none"}
                  disabled={create.isPending}
                  onChange={(val) => setGreetingChoice(val)}
                  options={[
                    { value: "none", label: "不使用开场白" },
                    ...availableGreetings.map((item) => ({
                      value: item.value,
                      label: item.label,
                      description: item.text.slice(0, 60),
                    })),
                  ]}
                />
              </label>
              {resolvedGreeting && (
                <p className="max-h-28 overflow-y-auto whitespace-pre-wrap rounded border border-ui-line bg-ui-panel p-2 text-xs leading-6 text-ui-dim">
                  {resolvedGreeting.text}
                </p>
              )}
            </div>
          )}
          {cards.error && <p className="error-banner">角色库加载失败：{cards.error.message}<button className="text-button" onClick={() => void cards.refetch()}>重试</button></p>}
          <SessionMaterialSelect label="世界观与背景设定" items={worlds.data?.items ?? []} slot={slots?.world_background} value={worldCardId}
            disabled={create.isPending || worlds.isLoading || Boolean(presetId && !preset.data)} onChange={setWorldCardId} />
          <SessionMaterialSelect label="文风及示例" items={styles.data?.items ?? []} slot={slots?.writing_style} value={styleCardId}
            disabled={create.isPending || styles.isLoading || Boolean(presetId && !preset.data)} onChange={setStyleCardId} />
          {(lorebooksQuery.data?.items ?? []).filter((b) => b.scope === "session").length > 0 && (
            <div className="space-y-2 rounded-lg border border-ui-line bg-ui-bg/50 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-ui-dim">额外绑定会话私用世界书（全局与角色世界书自动生效）</span>
                <Link to="/lorebooks" className="text-button">管理世界书</Link>
              </div>
              <div className="flex flex-wrap gap-2">
                {(lorebooksQuery.data?.items ?? []).filter((b) => b.scope === "session").map((book) => {
                  const checked = lorebookIds.includes(book.id);
                  return (
                    <label
                      key={book.id}
                      className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs cursor-pointer transition ${
                        checked ? "border-ui-accent/50 bg-ui-accent/10 text-ui-ink" : "border-ui-line bg-ui-panel text-ui-dim hover:border-ui-line"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={create.isPending}
                        onChange={(e) =>
                          setLorebookIds((prev) =>
                            e.target.checked ? [...prev, book.id] : prev.filter((id) => id !== book.id),
                          )
                        }
                      />
                      <span>{book.name}</span>
                      <small className="text-ui-dim">({book.enabled_entry_count ?? 0})</small>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
          {(worlds.error || styles.error) && <p className="error-banner">资料库加载失败：{worlds.error?.message || styles.error?.message}<button className="text-button" onClick={() => { void worlds.refetch(); void styles.refetch(); }}>重试</button></p>}
          <p className="text-xs text-ui-dim">世界观和文风各选一份，在<Link to="/materials/world" className="text-button">资料库</Link>管理正文和示例。</p>
          {!validCards && <p className="error-banner">所选资料或填充位置已不可用，请重新选择资料或预设。</p>}
          {Boolean(userCardId || characterIds.length || worldCardId || styleCardId) && <button className="text-button" disabled={create.isPending} onClick={() => { setUserCardId(""); setCharacterIds([]); setWorldCardId(""); setStyleCardId(""); setGreetingChoice("auto"); }}>清空资料选择</button>}
          {presetId && <p className="text-sm leading-6 text-ui-dim">创建时会将静态宏展开并冻结到本对话，未定义宏在宽松模式下将原样保留并提示。动态宏（如最新消息）按轮求值。</p>}
          <label className="field">冻结时的随机种子<input type="number" step="1" value={seed} disabled={create.isPending || !presetId} onChange={(event) => setSeed(event.target.value)} /><small>随机宏只在创建时求值一次。留空会生成并保存一个随机种子。</small></label>
          {!validSeed && <p className="error-banner">请填写整数，或留空。</p>}
          {create.error && <p className="error-banner">{create.error.message}</p>}
        </div>
        <div className="dialog-actions"><button className="btn subtle" disabled={!ready} onClick={() => create.mutate({ text: "" })}>{resolvedGreeting ? "携带开场白创建会话" : "创建空白会话"}</button><button className="btn primary" disabled={!validSeed} onClick={() => setOptionsOpen(false)}>完成</button></div>
      </Dialog>}
    </section>
  );
}
