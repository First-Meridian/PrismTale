import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, BookOpen, Check, CopyPlus, Database, Download, Eye, EyeOff, FileText, Layers, LockKeyhole, LoaderCircle, MoreHorizontal, Pencil, Plus, RefreshCw, Replace, RotateCcw, ScanSearch, SlidersHorizontal, Square, Trash2, UserCog, Users, Wand2 } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Dialog } from "../components/Dialog";
import { DeleteMessageDialog } from "../components/DeleteMessageDialog";
import { DocumentMessageEditor } from "../components/DocumentMessageEditor";
import { GuidanceSnippetBar } from "../components/GuidanceSnippetBar";
import { SessionReplaceDialog } from "../components/SessionReplaceDialog";
import { Select } from "../components/Select";
import { MessageVersions } from "../components/MessageVersions";
import { MessageStats } from "../components/MessageStats";
import { MessageNavigation } from "../components/MessageNavigation";
import { LongMessageNavigation } from "../components/LongMessageNavigation";
import { ContextPanel } from "../components/ContextPanel";
import { DocumentProgress } from "../components/DocumentProgress";
import { StreamingReply } from "../components/StreamingReply";
import { RunTimeline, TurnActivity } from "../components/RunTimeline";
import { ConversationDocument } from "../components/ConversationDocument";
import { Inspector } from "../components/Inspector";
import { FrozenPreset } from "../components/FrozenPreset";
import { CopyButton, type ChatMessageSummaryItem } from "../components/Markdown";
import { api, lorebooksApi, variablesApi, type CharacterCard, type Message, type Run, type SamplingSettings, type SessionCharacterItem, type SessionCharactersUpdateIn, type SessionMaterialsUpdateIn } from "../lib/api";
import { activeRun, hasPendingRun, runChatTurn } from "../lib/chatTurn";
import { readTextDraft, writeTextDraft } from "../lib/drafts";
import { appendGuidanceSnippet } from "../lib/guidanceSnippets";
import type { DisplayRegexRule, PostprocessConfig, RenderPreferences } from "../lib/messageContent";
import { useMessageNavigation } from "../lib/useMessageNavigation";
import { useSessionCopy } from "../lib/useSessionCopy";
import { useMessageDeletion } from "../lib/useMessageDeletion";
import { regenerationView } from "../lib/regeneration";
import { indexChatMessages } from "../lib/chatMessages";
import { EMPTY_TURN, useStreamStore } from "../stores/stream";

const NO_MESSAGES: Message[] = [];
const NO_RUNS: Run[] = [];
const NO_SNIPPETS: CharacterCard[] = [];
const NO_CHARACTERS: SessionCharacterItem[] = [];
const NO_DISPLAY_RULES: DisplayRegexRule[] = [];
const EMPTY_VARS: Record<string, unknown> = {};

function readDirectionStorage(key: string): string {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) ?? "" : "";
  } catch {
    return "";
  }
}

function writeDirectionStorage(key: string, value: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* Ignore storage quota errors for optional direction draft. */
  }
}

export default function Chat() {
  const { sessionId = "" } = useParams();
  const queryClient = useQueryClient();
  const session = useQuery({ queryKey: ["session", sessionId], queryFn: () => api.getSession(sessionId) });
  const messages = useQuery({ queryKey: ["messages", sessionId], queryFn: () => api.listMessages(sessionId) });
  const providers = useQuery({ queryKey: ["providers"], queryFn: api.listProviders });
  const guidanceLibrary = useQuery({ queryKey: ["materials", "guidance"], queryFn: () => api.listMaterials("guidance") });
  const guidanceSnippets = guidanceLibrary.data?.items ?? NO_SNIPPETS;
  const provider = providers.data?.items.find((item) => item.id === session.data?.provider_id);
  const modelOptions = [...new Set([session.data?.model ?? "", ...(provider?.models ?? [])])].filter(Boolean);
  const turn = useStreamStore((state) => state.turns[sessionId] ?? EMPTY_TURN);
  const [input, setInput] = useState(() => readTextDraft(`app-draft-${sessionId}`));
  const [direction, setDirection] = useState(() => readDirectionStorage(`app-direction-${sessionId}`));
  const [directionOpen, setDirectionOpen] = useState(false);
  const [selectedChoice, setSelectedChoice] = useState<{ text: string; description: string } | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [inspector, setInspector] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [presetOpen, setPresetOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [savingSnippet, setSavingSnippet] = useState<{ name: string; content: string; tags: string } | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [documentOpen, setDocumentOpen] = useState(false);
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [samplingOpen, setSamplingOpen] = useState(false);
  const [charactersOpen, setCharactersOpen] = useState(false);
  const [lorebooksOpen, setLorebooksOpen] = useState(false);
  const [materialsOpen, setMaterialsOpen] = useState(false);
  const [variablesOpen, setVariablesOpen] = useState(false);
  const [materialsDraft, setMaterialsDraft] = useState<{ user_card_id: string; world_card_id: string; style_card_id: string }>({
    user_card_id: "",
    world_card_id: "",
    style_card_id: "",
  });
  const [variablesDraft, setVariablesDraft] = useState("{}");
  const [variablesJsonError, setVariablesJsonError] = useState("");
  const [preImpersonateDraft, setPreImpersonateDraft] = useState<string | null>(null);
  const [characterSearch, setCharacterSearch] = useState("");
  const preferences = useQuery({
    queryKey: ["settings", "preferences"],
    queryFn: () => api.getPreferences(),
    staleTime: 60000,
  });
  const renderPrefs = useMemo<RenderPreferences>(() => ({
    allowExternalMedia: Boolean(preferences.data?.allow_external_media),
    enableHtmlRender: preferences.data?.enable_html_render ?? true,
    enableIframeSandbox: preferences.data?.enable_iframe_sandbox ?? true,
    iframeRenderDepth: preferences.data?.iframe_render_depth ?? 4,
  }), [
    preferences.data?.allow_external_media,
    preferences.data?.enable_html_render,
    preferences.data?.enable_iframe_sandbox,
    preferences.data?.iframe_render_depth,
  ]);
  const displayRegexRules = (session.data?.display_regex_rules as DisplayRegexRule[] | undefined) ?? NO_DISPLAY_RULES;
  const sessionLorebooksQuery = useQuery({
    queryKey: ["session-lorebooks", sessionId],
    queryFn: () => api.getSessionLorebooks(sessionId),
    enabled: lorebooksOpen,
  });
  const allLorebooksQuery = useQuery({
    queryKey: ["lorebooks"],
    queryFn: () => lorebooksApi.list(),
    enabled: lorebooksOpen,
  });
  const characterLibrary = useQuery({
    queryKey: ["characters"],
    queryFn: () => api.listCharacters(),
    enabled: charactersOpen || materialsOpen,
  });
  const worldLibrary = useQuery({
    queryKey: ["materials", "world_background"],
    queryFn: () => api.listMaterials("world_background"),
    enabled: materialsOpen,
  });
  const styleLibrary = useQuery({
    queryKey: ["materials", "writing_style"],
    queryFn: () => api.listMaterials("writing_style"),
    enabled: materialsOpen,
  });
  const sessionVariablesQuery = useQuery({
    queryKey: ["session-variables", sessionId],
    queryFn: () => variablesApi.get(sessionId),
    enabled: Boolean(sessionId),
  });
  const sessionVariables = (sessionVariablesQuery.data?.variables as Record<string, unknown> | undefined) ?? EMPTY_VARS;
  const variableCount = useMemo(() => Object.keys(sessionVariables).length, [sessionVariables]);
  const sessionCharacters = session.data?.characters ?? NO_CHARACTERS;
  const primaryCharName = useMemo(
    () => sessionCharacters.find((item) => item.active)?.name ?? sessionCharacters[0]?.name ?? "助手",
    [sessionCharacters],
  );
  const sessionUserName = session.data?.user_name || "用户";
  const activeCharacterIdsKey = useMemo(
    () => sessionCharacters.filter((item) => item.active).map((item) => item.id).join(","),
    [sessionCharacters],
  );
  const activeCharacterCount = useMemo(
    () => sessionCharacters.filter((item) => item.active).length,
    [sessionCharacters],
  );
  const [samplingDraft, setSamplingDraft] = useState<{
    protocol: "tool_context" | "classic_chat";
    stream: boolean;
    temperature: string;
    top_p: string;
    top_k: string;
    min_p: string;
    top_a: string;
    max_tokens: string;
    frequency_penalty: string;
    presence_penalty: string;
    repetition_penalty: string;
    stop: string;
    reasoning_effort: string;
    thinking_budget: string;
  }>({
    protocol: "tool_context",
    stream: true,
    temperature: "",
    top_p: "",
    top_k: "",
    min_p: "",
    top_a: "",
    max_tokens: "",
    frequency_penalty: "",
    presence_penalty: "",
    repetition_penalty: "",
    stop: "",
    reasoning_effort: "",
    thinking_budget: "",
  });
  const [nextProvider, setNextProvider] = useState("");
  const [nextModel, setNextModel] = useState("");
  const [previewText, setPreviewText] = useState("");
  const [previewDirection, setPreviewDirection] = useState("");
  const runQuery = useQuery({ queryKey: ["runs", sessionId], queryFn: () => api.listRuns(sessionId),
    refetchInterval: (query) => turn.running || query.state.data?.items.some((run) => activeRun(run.status)) ? 1500 : 15000 });
  const recentRuns = runQuery.data?.items ?? NO_RUNS;
  const currentRun = recentRuns.find((item) => activeRun(item.status));
  const latestRun = recentRuns[0];
  const busy = turn.running || Boolean(currentRun);
  const waitingForInput = currentRun?.kind !== "summary" && !turn.inputSaved && !turn.previewText && !turn.reasoningText
    && !(currentRun?.id === turn.requestId && currentRun?.user_message_id);
  const estimate = useQuery({
    queryKey: ["context", sessionId, previewText, previewDirection, session.data?.model, session.data?.context, activeCharacterIdsKey, messages.dataUpdatedAt],
    queryFn: () => api.contextPreview(sessionId, previewText, previewDirection),
    enabled: Boolean(session.data?.provider_id) && !session.data?.preset_freeze_error && !busy,
    placeholderData: (previousData, previousQuery) => (previousQuery?.queryKey?.[1] === sessionId ? previousData : undefined),
    gcTime: 15000,
  });
  const presetSync = useQuery({
    queryKey: ["preset-sync", sessionId, session.data?.frozen_preset?.digest],
    queryFn: () => api.getPresetSync(sessionId),
    enabled: Boolean(session.data?.frozen_preset) && session.data?.mode !== "plain" && !busy,
  });
  useEffect(() => { const timer = setTimeout(() => { setPreviewText(input); setPreviewDirection(direction); }, 700); return () => clearTimeout(timer); }, [input, direction]);
  useEffect(() => {
    if (currentRun && !turn.running) {
      const timer = setTimeout(() => void runChatTurn(queryClient, sessionId, { resumeId: currentRun.id }), turn.error ? 1500 : 0);
      return () => clearTimeout(timer);
    }
  }, [currentRun?.id, turn.running, queryClient, sessionId, turn.error]);
  const observedRun = useRef("");
  useEffect(() => {
    const signature = `${latestRun?.id}:${latestRun?.status}`;
    if (latestRun && !activeRun(latestRun.status) && observedRun.current !== signature) {
      void queryClient.invalidateQueries({ queryKey: ["messages", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["session", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["document", sessionId] });
      observedRun.current = signature;
    }
  }, [latestRun?.id, latestRun?.status, queryClient, sessionId]);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState("");
  const [exportError, setExportError] = useState("");
  const [exporting, setExporting] = useState(false);
  const copySession = useSessionCopy(sessionId);
  const deletion = useMessageDeletion(sessionId);
  const [deleting, setDeleting] = useState<Message | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const follow = useRef(true);
  const viewport = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const items = messages.data?.items ?? NO_MESSAGES;
  const indexed = useMemo(() => indexChatMessages(items), [items]);
  const chatMessagesSummary = useMemo<ChatMessageSummaryItem[]>(
    () =>
      indexed.visible.map((m, idx) => ({
        message_id: idx,
        id: m.id,
        role: m.role,
        is_user: m.role === "user",
        name: m.role === "user" ? sessionUserName : primaryCharName,
        message: m.content,
      })),
    [indexed.visible, sessionUserName, primaryCharName],
  );
  const regeneration = useMemo(() => regenerationView(items, turn, recentRuns), [items, turn, recentRuns]);
  const isRegeneratingTurn = Boolean(regeneration) || turn.kind === "regenerate" || turn.kind === "continue" || Boolean(turn.regenerating) || currentRun?.kind === "regenerate" || currentRun?.kind === "continue";
  const savingContext = useIsMutating({ mutationKey: ["document-edit", sessionId] }) > 0;
  const pauseFollow = useCallback(() => { follow.current = false; setAtBottom(false); }, []);
  const navigation = useMessageNavigation(viewport, messages.data, Boolean(session.data), pauseFollow);
  const positionedRegeneration = useRef("");
  const appliedFocus = useRef("");
  useLayoutEffect(() => {
    if (!regeneration || !session.data || positionedRegeneration.current === regeneration.key) return;
    navigation.jump(regeneration.userMessageId);
    positionedRegeneration.current = regeneration.key;
  }, [regeneration?.key, regeneration?.userMessageId, Boolean(session.data), navigation.jump]);
  useLayoutEffect(() => {
    if (!session.data || items.length === 0 || typeof window === "undefined") return;
    const focusParam = new URLSearchParams(window.location.search).get("focus");
    if (!focusParam) return;
    const focusKey = `${sessionId}:${focusParam}`;
    if (appliedFocus.current === focusKey) return;
    const found = indexed.byId.get(focusParam);
    const userAnchor = found ? (found.role === "user" ? found.id : (found.reply_to_id || found.id)) : focusParam;
    navigation.jump(userAnchor);
    appliedFocus.current = focusKey;
  }, [sessionId, Boolean(session.data), items.length, indexed.byId, navigation.jump]);
  const jumpLatest = () => {
    navigation.resume(); follow.current = true; setAtBottom(true);
    if (viewport.current) viewport.current.scrollTo({ top: viewport.current.scrollHeight, behavior: "instant" });
  };
  const committedReplyId = turn.committedReplyId || currentRun?.message_id;
  const replyAlreadyVisible = Boolean(committedReplyId && indexed.byId.has(committedReplyId));
  const hasRunTimeline = recentRuns.some((run) => run.id === turn.requestId);
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["session", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    void queryClient.invalidateQueries({ queryKey: ["document", sessionId] });
  };
  const rename = useMutation({ mutationFn: (value: string) => api.renameSession(sessionId, value), onSuccess: () => { invalidate(); setRenaming(false); } });
  const setting = useMutation({ mutationFn: (body: { model?: string; mode?: string; protocol?: "tool_context" | "classic_chat"; stream?: boolean; provider_id?: string; sampling?: SamplingSettings }) => api.updateSession(sessionId, body), onSuccess: (updated) => {
    queryClient.setQueryData(["session", updated.id], updated);
    invalidate();
    void queryClient.invalidateQueries({ queryKey: ["context", sessionId] });
    setConnectionOpen(false);
    setSamplingOpen(false);
  } });
  const switchGreeting = useMutation({
    mutationFn: (body: { card_id?: string | null; greeting_index?: number | null }) =>
      api.switchSessionGreeting(sessionId, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["messages", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["session", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["session-preset", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["context", sessionId] });
    },
  });
  const freeze = useMutation({ mutationFn: () => api.retryPresetFreeze(sessionId), onSuccess: () => { invalidate(); void queryClient.invalidateQueries({ queryKey: ["session-preset", sessionId] }); void queryClient.invalidateQueries({ queryKey: ["preset-sync", sessionId] }); void queryClient.invalidateQueries({ queryKey: ["context", sessionId] }); } });
  const applySync = useMutation({
    mutationFn: () => api.applyPresetSync(sessionId),
    onSuccess: (updated) => {
      queryClient.setQueryData(["session", updated.id], updated);
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ["session-preset", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["preset-sync", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["context", sessionId] });
      setSyncOpen(false);
    },
  });
  const updateCharacters = useMutation({
    mutationFn: (body: SessionCharactersUpdateIn) => api.updateSessionCharacters(sessionId, body),
    onSuccess: (updated) => {
      queryClient.setQueryData(["session", updated.id], updated);
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["session-preset", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["preset-sync", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["session-lorebooks", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["context", sessionId] });
    },
  });
  const updateSessionLorebooks = useMutation({
    mutationFn: (items: { lorebook_id: string; enabled: boolean; priority: number }[]) =>
      api.putSessionLorebooks(sessionId, items),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["session-lorebooks", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["session", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["context", sessionId] });
    },
  });
  const updateMaterials = useMutation({
    mutationFn: (body: SessionMaterialsUpdateIn) => api.updateSessionMaterials(sessionId, body),
    onSuccess: (updated) => {
      queryClient.setQueryData(["session", updated.id], updated);
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ["session-preset", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["context", sessionId] });
      setMaterialsOpen(false);
    },
  });
  const saveVariables = useMutation({
    mutationFn: ({ variables, merge = false }: { variables: Record<string, unknown>; merge?: boolean }) =>
      variablesApi.put(sessionId, variables, merge),
    onSuccess: (updated) => {
      queryClient.setQueryData(["session-variables", sessionId], updated);
      void queryClient.invalidateQueries({ queryKey: ["context", sessionId] });
    },
  });
  const restoreVariables = useMutation({
    mutationFn: (messageId: string) => variablesApi.restore(sessionId, messageId),
    onSuccess: (updated) => {
      queryClient.setQueryData(["session-variables", sessionId], updated);
      setVariablesDraft(JSON.stringify(updated.variables ?? {}, null, 2));
      setVariablesJsonError("");
      void queryClient.invalidateQueries({ queryKey: ["context", sessionId] });
    },
  });
  const impersonate = useMutation({
    mutationFn: (hint: string) => api.impersonate(sessionId, hint),
    onSuccess: (res) => {
      setPreImpersonateDraft(input);
      setInput(res.content);
      requestAnimationFrame(() => {
        const element = textarea.current;
        element?.focus();
        element?.setSelectionRange(element.value.length, element.value.length);
      });
    },
  });
  const toggleSessionCharacter = (cardId: string) => {
    if (busy || updateCharacters.isPending) return;
    const currentActive = sessionCharacters.filter((item) => item.active).map((item) => item.id);
    const nextActive = currentActive.includes(cardId)
      ? currentActive.filter((id) => id !== cardId)
      : [...currentActive, cardId];
    updateCharacters.mutate({ active_ids: nextActive });
  };
  const patchMessage = useMutation({
    mutationFn: ({ id, ...body }: { id: string; selected?: boolean; excluded?: boolean }) => api.patchMessage(sessionId, id, body),
    onSuccess: () => {
      void messages.refetch();
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ["session-variables", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["context", sessionId] });
    },
  });
  const clearHistory = useMutation({
    mutationFn: () => api.clearMessages(sessionId),
    onSuccess: () => {
      setClearOpen(false);
      setEditingId(null);
      setDeleting(null);
      queryClient.setQueryData(["messages", sessionId], { items: [] });
      queryClient.setQueryData(["runs", sessionId], { items: [] });
      queryClient.setQueryData(["document", sessionId], JSON.stringify({ messages: [] }));
      try {
        useStreamStore.getState()?.patch?.(sessionId, { ...EMPTY_TURN });
        if (typeof localStorage !== "undefined") localStorage.removeItem(`app-pending-run-${sessionId}`);
      } catch {
        /* Ignore storage cleanup errors. */
      }
      for (const key of ["messages", "runs", "user-runs", "run-trace", "run-event", "logs", "document", "context", "session", "session-variables"]) {
        void queryClient.invalidateQueries({ queryKey: [key, sessionId] });
      }
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });
  const saveSnippet = useMutation({
    mutationFn: (payload: { name: string; content: string; tags: string[] }) =>
      api.createMaterial({ kind: "guidance", ...payload }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["materials", "guidance"] });
      setSavingSnippet(null);
    },
  });
  const requestSaveSnippet = useCallback((content: string) => {
    const trimmed = content.trim();
    if (!trimmed) return;
    setSavingSnippet({ name: trimmed.replace(/\s+/g, " ").slice(0, 18), content: trimmed, tags: "" });
  }, []);
  const requestDelete = useCallback((message: Message) => { deletion.reset(); setDeleting(message); }, [deletion.reset]);
  const startEdit = useCallback((message: Message) => setEditingId(message.id), []);
  const closeEdit = useCallback(() => setEditingId(null), []);
  const selectReply = useCallback((id: string) => patchMessage.mutate({ id, selected: true }), [patchMessage.mutate]);
  const toggleExclude = useCallback((message: Message) => patchMessage.mutate({ id: message.id, excluded: !message.excluded }), [patchMessage.mutate]);
  const handleUpdateVariables = useCallback((vars: Record<string, unknown>, merge: boolean) => {
    if (!saveVariables.mutateAsync) return Promise.resolve(vars);
    return saveVariables.mutateAsync({ variables: vars, merge }).then((res) => (res?.variables ?? vars) as Record<string, unknown>);
  }, [saveVariables.mutateAsync]);
  const branchReply = useCallback((messageId: string) => copySession.mutate({ messageId }), [copySession.mutate]);
  const handleSwitchGreeting = useCallback((cardId: string | null, index: number | null) => {
    switchGreeting.mutate({ card_id: cardId, greeting_index: index });
  }, [switchGreeting.mutate]);
  const canSwitchGreeting = useMemo(() => !items.some((item) => item.role === "user"), [items]);
  const showDocument = useCallback(() => setDocumentOpen(true), []);
  const stop = useMutation({ mutationFn: async () => {
    useStreamStore.getState().patch(sessionId, { phase: "stopping" });
    return api.stop(sessionId);
  }, onError: () => useStreamStore.getState().patch(sessionId, { phase: "running" }), onSuccess: () => {
    void queryClient.invalidateQueries({ queryKey: ["runs", sessionId] });
  } });
  useEffect(() => { setDraftError(writeTextDraft(`app-draft-${sessionId}`, input)); }, [sessionId, input]);
  useEffect(() => { writeDirectionStorage(`app-direction-${sessionId}`, direction); }, [sessionId, direction]);
  useLayoutEffect(() => {
    if (textarea.current) { textarea.current.style.height = "auto"; textarea.current.style.height = `${Math.min(textarea.current.scrollHeight, 220)}px`; }
  }, [input]);
  useLayoutEffect(() => {
    if (follow.current && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [messages.data, turn.text, turn.previewText, turn.reasoningText, turn.pendingUser, turn.tools.length, turn.phase]);

  const run = useCallback((text?: string, messageId?: string, extra?: { direction?: string; instruction?: string; includeDraft?: boolean; continueMessageId?: string }) => {
    const targetMsgId = extra?.continueMessageId ?? messageId;
    if (targetMsgId) {
      const targetRow = indexed.byId.get(targetMsgId);
      const userId = targetRow?.reply_to_id || targetRow?.id;
      pauseFollow();
      if (userId) navigation.jump(userId);
    } else { navigation.resume(); follow.current = true; setAtBottom(true); }
    stop.reset();
    return runChatTurn(queryClient, sessionId, {
      text,
      messageId,
      ...(extra?.continueMessageId ? { continueMessageId: extra.continueMessageId } : {}),
      baselineSeq: indexed.lastSeq,
      ...(extra?.direction ? { direction: extra.direction } : {}),
      ...(extra?.instruction ? { instruction: extra.instruction, includeDraft: extra.includeDraft } : {}),
    });
  }, [indexed, navigation.jump, navigation.resume, pauseFollow, queryClient, sessionId, stop.reset]);
  const regenerateReply = useCallback((id: string, options?: { instruction: string; includeDraft: boolean }) => {
    void run(undefined, id, options);
  }, [run]);
  const continueReply = useCallback((id: string) => {
    void run(undefined, undefined, { continueMessageId: id });
  }, [run]);
  const canSend = !busy && !savingContext && !copySession.isPending && !deletion.isPending && !updateCharacters.isPending && !session.data?.preset_freeze_error && Boolean(session.data?.provider_id)
    && provider?.enabled !== false && !setting.isPending && !patchMessage.isPending && Boolean(messages.data) && !messages.isError;
  const send = (content = input, clearDraft = true) => {
    const text = content.trim();
    const turnDirection = clearDraft ? direction.trim() : "";
    // The preview belongs to the composer draft; the server checks a selected choice's budget.
    if (!text || !canSend || (clearDraft && estimate.data?.exceeds_limit)) return;
    if (clearDraft) {
      setInput("");
      setDirection("");
      setDirectionOpen(false);
      setPreImpersonateDraft(null);
    }
    void run(text, undefined, turnDirection ? { direction: turnDirection } : undefined);
  };
  const sendChoice = useCallback((content: string) => { const text = content.trim(); if (text && canSend) void run(text); }, [canSend, run]);
  const chooseReply = useCallback((text: string, description: string) => setSelectedChoice({ text, description }), []);
  const copyChoiceToInput = () => {
    if (!selectedChoice?.description) return;
    setInput(selectedChoice.description);
    setSelectedChoice(null);
    requestAnimationFrame(() => {
      const element = textarea.current;
      element?.focus();
      element?.setSelectionRange(element.value.length, element.value.length);
    });
  };
  const issueRun = regeneration?.run ?? latestRun;
  const retry = () => {
    if (!issueRun) return;
    if (regeneration) navigation.jump(regeneration.userMessageId);
    void runChatTurn(queryClient, sessionId, { retryOf: issueRun.id });
  };
  const runIssues = <>
    {!busy && issueRun && ["error", "cancelled", "interrupted", "blocked"].includes(issueRun.status) && <div className="warning-banner"><span>{issueRun.error || "上一轮已停止"}</span>{issueRun.kind !== "summary" && <button className="btn ml-3" disabled={setting.isPending || savingContext || deletion.isPending} onClick={retry}>重试这一轮（不重复发送问题）</button>}</div>}
    {turn.error && <div className="error-banner" role="alert"><p>{turn.error}</p><p className="mt-1 text-xs">已保存的消息仍保留在当前会话中。</p>{turn.failedInput && !hasPendingRun(sessionId) && <button className="btn mt-2" onClick={() => { setInput((current) => current ? `${current}\n\n${turn.failedInput}` : turn.failedInput); if (turn.failedDirection) { setDirection((current) => current ? `${current}\n${turn.failedDirection}` : turn.failedDirection!); setDirectionOpen(true); } useStreamStore.getState().patch(sessionId, { failedInput: "", failedDirection: "" }); }}>恢复输入内容</button>}</div>}
    {!busy && hasPendingRun(sessionId) && <div className="warning-banner">上次连接未确认完成。<button className="btn ml-3" onClick={() => void runChatTurn(queryClient, sessionId, { resendPending: true })}>重新连接原请求</button></div>}
  </>;
  const exportChat = async (format: "markdown" | "json" | "jsonl") => {
    setExportError(""); setExporting(true);
    try {
      const response = await fetch(`/api/sessions/${sessionId}/export?format=${format}`);
      if (!response.ok) throw new Error("导出失败，请重试");
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a"); anchor.href = url;
      anchor.download = `${(session.data?.title || "对话").replace(/[<>:"/\\|?*]/g, "_")}.${format === "markdown" ? "md" : format}`;
      anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setExportError(String(error)); }
    finally { setExporting(false); }
  };

  if (session.isLoading) return <div className="page-state"><LoaderCircle className="animate-spin" />正在打开对话…</div>;
  if (session.error) return <div className="page-state"><p>无法打开这条会话</p><p className="text-sm text-ui-dim">{session.error.message}</p><Link className="btn" to="/">返回首页</Link></div>;
  return <section className="chat-layout">
    <header className="chat-header">
      <div className="chat-title"><h1>{session.data?.title || "新对话"}</h1><button className="icon-button" title="重命名会话" aria-label="重命名会话" onClick={() => { setTitle(session.data?.title || ""); rename.reset(); setRenaming(true); }}><Pencil size={15} /></button></div>
      <div className="chat-header-actions"><div className="chat-header-desktop-actions"><button type="button" className="btn subtle" aria-label="复制会话" title="复制全部消息、回复版本与会话配置"
        disabled={busy || savingContext || setting.isPending || patchMessage.isPending || copySession.isPending || deletion.isPending || clearHistory.isPending || !messages.data || messages.isError}
        onClick={() => copySession.mutate({})}>{copySession.isPending ? <LoaderCircle size={16} className="animate-spin" /> : <CopyPlus size={16} />}<span>{copySession.isPending ? "创建中…" : "复制会话"}</span></button><button type="button" className="btn subtle" aria-label="批量查找替换" title="批量查找并替换当前对话中的文本" disabled={busy || savingContext || copySession.isPending || deletion.isPending || clearHistory.isPending || !messages.data || messages.isError} onClick={() => setReplaceOpen(true)}><Replace size={16} /><span>查找替换</span></button><button type="button" className="btn subtle" aria-label="清空历史" title="清空本会话的全部消息记录，保留预设与会话配置" disabled={busy || savingContext || copySession.isPending || deletion.isPending || clearHistory.isPending || items.length === 0 || messages.isError} onClick={() => { clearHistory.reset(); setClearOpen(true); }}><Trash2 size={16} /><span>清空历史</span></button><button className="btn subtle" aria-label="请求检查" title="查看实际请求与用量" onClick={() => setInspector(true)}><ScanSearch size={16} /><span>请求检查</span></button></div><button className="btn subtle" aria-label="查看上下文消息" aria-pressed={documentOpen} onClick={() => setDocumentOpen(!documentOpen)}><FileText size={16} /><span>上下文</span></button><details className="dropdown chat-header-desktop-actions"><summary className="btn subtle" aria-label="导出"><Download size={16} /><span>导出</span></summary><div className="dropdown-menu"><button disabled={exporting} onClick={() => void exportChat("markdown")}>Markdown 文件</button><button disabled={exporting} onClick={() => void exportChat("json")}>JSON 文件</button><button disabled={exporting} onClick={() => void exportChat("jsonl")}>消息记录（JSONL）</button></div></details><details className="dropdown chat-header-compact-menu"><summary className="btn subtle" aria-label="更多操作"><MoreHorizontal size={16} /></summary><div className="dropdown-menu"><button disabled={busy || savingContext || copySession.isPending || deletion.isPending || clearHistory.isPending || !messages.data || messages.isError} onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); copySession.mutate({}); }}>复制会话</button><button disabled={busy || savingContext || copySession.isPending || deletion.isPending || clearHistory.isPending || !messages.data || messages.isError} onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); setReplaceOpen(true); }}>批量查找替换</button><button disabled={busy || savingContext || copySession.isPending || deletion.isPending || clearHistory.isPending || items.length === 0 || messages.isError} onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); clearHistory.reset(); setClearOpen(true); }}>清空对话历史</button><button onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); setInspector(true); }}>请求检查</button><button disabled={exporting} onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); void exportChat("markdown"); }}>导出 Markdown</button><button disabled={exporting} onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); void exportChat("json"); }}>导出 JSON（可恢复）</button><button disabled={exporting} onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); void exportChat("jsonl"); }}>导出 JSONL</button></div></details></div>
      <div className="chat-context"><span className="provider-dot" /><button className="copy-button" disabled={busy} onClick={() => { setNextProvider(session.data?.provider_id ?? ""); setNextModel(session.data?.model ?? ""); setConnectionOpen(true); }}>{provider?.name || "选择供应商"}{provider?.enabled === false ? "（已停用）" : ""}</button>
        <Select label="对话模型" variant="ghost" value={session.data?.model ?? ""} disabled={busy || setting.isPending || !session.data?.provider_id || provider?.enabled === false} searchable allowCustom
          options={modelOptions.map((model) => ({ value: model, label: model.split("/").pop() || model, description: model.includes("/") ? model : undefined }))}
          onChange={(model) => setting.mutate({ model })} />
        <button
          type="button"
          className={`copy-button ${(session.data?.sampling && Object.values(session.data.sampling).some((v) => v != null)) ? "composer-direction-active" : ""}`}
          disabled={busy || setting.isPending}
          title="调整对话协议、流式传输与采样参数"
          onClick={() => {
            const cur = session.data?.sampling;
            const stopText = Array.isArray(cur?.stop) ? cur.stop.join("\n") : (typeof cur?.stop === "string" ? cur.stop : "");
            setSamplingDraft({
              protocol: session.data?.protocol ?? "tool_context",
              stream: session.data?.stream ?? true,
              temperature: cur?.temperature != null ? String(cur.temperature) : "",
              top_p: cur?.top_p != null ? String(cur.top_p) : "",
              top_k: cur?.top_k != null ? String(cur.top_k) : "",
              min_p: cur?.min_p != null ? String(cur.min_p) : "",
              top_a: cur?.top_a != null ? String(cur.top_a) : "",
              max_tokens: cur?.max_tokens != null ? String(cur.max_tokens) : "",
              frequency_penalty: cur?.frequency_penalty != null ? String(cur.frequency_penalty) : "",
              presence_penalty: cur?.presence_penalty != null ? String(cur.presence_penalty) : "",
              repetition_penalty: cur?.repetition_penalty != null ? String(cur.repetition_penalty) : "",
              stop: stopText,
              reasoning_effort: cur?.reasoning_effort ?? "",
              thinking_budget: cur?.thinking_budget != null ? String(cur.thinking_budget) : "",
            });
            setting.reset();
            setSamplingOpen(true);
          }}
        >
          <SlidersHorizontal size={12} />
          <span>
            {session.data?.protocol === "classic_chat" ? "经典多轮" : "工具上下文"}
            {session.data?.stream === false ? " · 非流式" : ""}
            {session.data?.sampling?.temperature != null
              ? ` · T=${session.data.sampling.temperature}`
              : session.data?.sampling && Object.values(session.data.sampling).some((v) => v != null)
                ? " · 自定义采样"
                : ""}
          </span>
        </button>
        <span className="context-divider" />
        <button
          type="button"
          className="frozen-preset-button"
          disabled={busy}
          title="查看或开关本会话生效的世界书（全局、角色专属与会话私用）"
          onClick={() => { updateSessionLorebooks.reset(); setLorebooksOpen(true); }}
        >
          <BookOpen size={12} />
          <span>世界书{session.data?.active_lorebook_count ? ` (${session.data.active_lorebook_count})` : ""}</span>
        </button>
        <button
          type="button"
          className="frozen-preset-button"
          disabled={busy}
          title="热切换本会话的用户身份人设、世界观背景与文风指导"
          onClick={() => {
            updateMaterials.reset();
            setMaterialsDraft({
              user_card_id: session.data?.user_card_id ?? "",
              world_card_id: session.data?.world_card_id ?? "",
              style_card_id: session.data?.style_card_id ?? "",
            });
            setMaterialsOpen(true);
          }}
        >
          <UserCog size={12} />
          <span>人设：{sessionUserName}</span>
        </button>
        <button
          type="button"
          className={`frozen-preset-button ${variableCount > 0 ? "composer-direction-active" : ""}`}
          disabled={busy}
          title="查看、编辑会话变量，或按楼层快照回滚（SL）"
          onClick={() => {
            saveVariables.reset();
            restoreVariables.reset();
            setVariablesDraft(JSON.stringify(sessionVariables, null, 2));
            setVariablesJsonError("");
            setVariablesOpen(true);
          }}
        >
          <Database size={12} />
          <span>变量{variableCount > 0 ? ` (${variableCount})` : ""}</span>
        </button>
        <span className="context-divider" /><Layers size={14} />
        {session.data?.frozen_preset ? <>
          <button className="frozen-preset-button" aria-label="查看冻结预设" onClick={() => setPresetOpen(true)} title="查看本对话固定的预设内容">
            <span>{session.data.frozen_preset.name} · v{session.data.frozen_preset.version}{session.data.preset_sync && session.data.preset_sync.version !== session.data.frozen_preset.version ? ` → v${session.data.preset_sync.version}` : ""}</span>
            <LockKeyhole size={12} />
            <small>{session.data.mode === "plain" ? "已冻结 · 纯对话" : session.data.mode === "preset_no_prefill" ? "已冻结 · 无预填充" : session.data.preset_sync ? "已同步更新" : "已冻结"}</small>
          </button>
          {session.data.mode !== "plain" && (presetSync.data?.has_update ? (
            <button type="button" className="preset-sync-button" disabled={busy || applySync.isPending} onClick={() => { applySync.reset(); setSyncOpen(true); }} title="预设的非冻结层有新变化，点击查看并决定是否应用">
              <RefreshCw size={12} />
              <span>预设可更新（{(presetSync.data.changes ?? []).length}）</span>
            </button>
          ) : (
            <button type="button" className="icon-button" aria-label="刷新预设非冻结层" title="检查预设中的非冻结层是否有更新" disabled={busy || presetSync.isFetching} onClick={() => { applySync.reset(); void presetSync.refetch().then(() => setSyncOpen(true)); }}>
              <RefreshCw size={13} className={presetSync.isFetching ? "animate-spin" : ""} />
            </button>
          ))}
        </> : <span>{session.data?.has_preset ? "预设待冻结" : "无预设"}</span>}
      </div>
    </header>
    {session.data?.fork_origin && (
      <p className="chat-origin">
        {session.data.fork_origin.kind === "branch" ? "分支" : "副本"} · 来源于
        <Link
          className="chat-origin-link"
          to={`/chat/${session.data.fork_origin.source_session_id}${session.data.fork_origin.source_message_id ? `?focus=${encodeURIComponent(session.data.fork_origin.source_message_id)}` : ""}`}
        >
          「{session.data.fork_origin.source_title}」
        </Link>
        · 点击可跳回原会话对应位置
      </p>
    )}
    {copySession.error && <p className="error-banner mx-4" role="alert">创建会话失败：{copySession.error.message}</p>}
    {patchMessage.error && <p className="error-banner">{patchMessage.error.message}</p>}
    {session.data?.preset_freeze_error && <div className="error-banner mx-4" role="alert"><p>{session.data.preset_freeze_error}</p><div className="mt-2 flex flex-wrap gap-3"><Link className="text-button" to="/settings">补全全局宏</Link><button className="text-button" disabled={busy || freeze.isPending} onClick={() => freeze.mutate()}>{freeze.isPending ? "正在冻结…" : "重试冻结"}</button></div>{freeze.error && <p className="mt-2">{freeze.error.message}</p>}</div>}
    {!session.data?.provider_id && <p className="warning-banner mx-4">供应商连接已移除，历史仍保留。选择新供应商后可以继续对话。</p>}
    {(setting.error || stop.error || updateCharacters.error || updateMaterials.error || switchGreeting.error || impersonate.error || exportError) && <div className="error-banner mx-4" role="alert">{setting.error?.message || stop.error?.message || updateCharacters.error?.message || updateMaterials.error?.message || switchGreeting.error?.message || impersonate.error?.message || exportError}</div>}
    {(session.data?.frozen_preset?.warnings?.length ?? 0) > 0 && <details className="warning-banner mx-4"><summary>冻结预设提示（{session.data?.frozen_preset?.warnings?.length} 条）· 点击查看</summary><p className="mt-2">{session.data?.frozen_preset?.warnings?.join("；")}</p></details>}
    {turn.warnings.length > 0 && <details className="warning-banner mx-4"><summary>{turn.warnings.length} 条提示 · 点击查看</summary><p className="mt-2">{turn.warnings.join("；")}</p></details>}
    <div className="chat-workspace"><div className="chat-main">
    <div className="chat-message-area">
    <MessageNavigation messages={items} currentId={navigation.currentId} atLatest={atBottom} onJump={navigation.jump} onLatest={jumpLatest} />
    <div className="chat-scroll" ref={viewport} tabIndex={0} aria-label="聊天消息" onScroll={() => { const el = viewport.current; if (el) { const near = el.scrollHeight - el.scrollTop - el.clientHeight < 100 && !navigation.isPinned(); follow.current = near; setAtBottom(near); } }}>
      <div className="message-column">
        {messages.isLoading && <p className="text-center text-ui-dim">加载消息…</p>}
        {messages.error && <div className="error-banner">消息加载失败。<button className="text-button" onClick={() => void messages.refetch()}>重新加载</button></div>}
        {!messages.isLoading && !messages.error && items.length === 0 && !busy && <div className="chat-empty"><h2>有什么可以帮你？</h2><p>发送消息，与 {session.data?.model.split("/").pop()} 开始对话。</p>{(session.data?.greeting_options?.length ?? 0) > 0 && <button type="button" className="btn subtle" disabled={switchGreeting.isPending} onClick={() => { const first = session.data?.greeting_options?.[0]; if (first) switchGreeting.mutate({ card_id: first.card_id, greeting_index: first.index }); }}>载入角色开场白（{session.data?.greeting_options?.length} 条可选）</button>}</div>}
        {indexed.visible.map((message, visibleIndex) => {
          const actionBusy = busy || savingContext || patchMessage.isPending || setting.isPending || copySession.isPending || deletion.isPending || switchGreeting.isPending || impersonate.isPending;
          const messageDepth = indexed.visible.length - 1 - visibleIndex;
          if (message.role === "assistant") {
            const replyKey = message.reply_to_id || message.id;
            const variants = indexed.replies.get(replyKey)!;
            return <MessageVersions key={`replies-${replyKey}`} variants={variants} busy={actionBusy}
              onChoice={chooseReply} choicesDisabled={!canSend} onSelect={selectReply} onRegenerate={regenerateReply} onContinue={continueReply} onToggleExclude={toggleExclude} onDelete={requestDelete} onEdit={startEdit}
              onBranch={branchReply} guidanceSnippets={guidanceSnippets} onSaveSnippet={requestSaveSnippet} postprocess={session.data?.postprocess as PostprocessConfig} displayRegexRules={displayRegexRules} renderPrefs={renderPrefs} messageDepth={messageDepth} userName={sessionUserName} charName={primaryCharName} eagerBody={indexed.eager.has(message.id)} regeneration={regeneration?.userMessageId === replyKey ? regeneration : undefined}
              greetingOptions={session.data?.greeting_options} canSwitchGreeting={canSwitchGreeting}
              onSwitchGreeting={handleSwitchGreeting}
              sessionVariables={sessionVariables}
              onUpdateVariables={handleUpdateVariables}
              chatMessagesSummary={chatMessagesSummary} />;
          }
          return <Fragment key={message.id}><article data-user-message-id={message.role === "user" ? message.id : undefined}
            className={`message message-user ${message.excluded ? "message-excluded" : ""} ${navigation.highlightedId === message.id ? "message-located" : ""}`}>
            <div className="message-label">{message.role === "user" ? "你" : message.role === "assistant" ? "PrismTale" : "工具"}{typeof message.meta.direction === "string" && message.meta.direction.trim() && <span className="badge">含本轮指导</span>}{Boolean(message.meta.cancelled) && <span className="badge">已停止</span>}{Boolean(message.context_revision) && <span className="badge">已编辑</span>}{message.excluded && <span className="badge">已隐藏 · 未纳入上下文</span>}</div>
            <div className="message-body"><p className="whitespace-pre-wrap break-words">{message.content}</p></div>
            {typeof message.meta.direction === "string" && message.meta.direction.trim() && <details className="message-guidance-note message-user-guidance" aria-label="本轮指导说明">
              <summary><span className="badge">本轮指导</span><span className="message-guidance-preview">{message.meta.direction.trim()}</span><small>仅本轮生效</small></summary>
              <p>{message.meta.direction.trim()}</p>
            </details>}
            <MessageStats text={message.content} />
            <div className="message-actions"><CopyButton text={message.content} /><button type="button" className="copy-button" disabled={actionBusy || !message.content}
              onClick={() => startEdit(message)}><Pencil size={14} />编辑</button><button type="button" className="copy-button" disabled={actionBusy}
              title={message.excluded ? "恢复该轮对话参与后续上下文" : "隐藏该轮对话，后续发送不纳入上下文（不删除记录）"}
              onClick={() => toggleExclude(message)}>{message.excluded ? <Eye size={14} /> : <EyeOff size={14} />}{message.excluded ? "恢复上下文" : "隐藏上下文"}</button><button type="button" className="copy-button" disabled={actionBusy}
              onClick={() => requestDelete(message)}><Trash2 size={14} />{message.role === "user" ? "删除这轮对话" : "删除消息"}</button></div>
          </article>{message.role === "user" && <>
            <TurnActivity sessionId={sessionId} userMessageId={message.id} recentRuns={recentRuns} onDocument={showDocument}
              pendingRunId={regeneration?.userMessageId === message.id ? regeneration.key : undefined}
              pending={regeneration?.userMessageId === message.id ? <DocumentProgress turn={regeneration.turn} run={regeneration.run} busy={regeneration.busy} /> : undefined} />
            {regeneration?.userMessageId === message.id && runIssues}
          </>}</Fragment>;
        })}
        {turn.pendingUser && !items.some((item) => item.role === "user" && item.seq > turn.baselineSeq) && <article className="message message-user"><div className="message-label">你{Boolean(turn.pendingDirection?.trim()) && <span className="badge">含本轮指导</span>}</div><div className="message-body"><p className="whitespace-pre-wrap break-words">{turn.pendingUser}</p></div>{Boolean(turn.pendingDirection?.trim()) && <details className="message-guidance-note message-user-guidance"><summary><span className="badge">本轮指导</span><span className="message-guidance-preview">{turn.pendingDirection}</span></summary><p>{turn.pendingDirection}</p></details>}<MessageStats text={turn.pendingUser} /></article>}
        {!isRegeneratingTurn && (turn.running || turn.error) && !hasRunTimeline && <DocumentProgress turn={turn} run={currentRun ?? latestRun} busy={busy} />}
        {currentRun?.kind === "summary" && <RunTimeline sessionId={sessionId} run={currentRun} onDocument={() => setDocumentOpen(true)} />}
        {!isRegeneratingTurn && (busy || turn.previewText || turn.reasoningText) && !waitingForInput && !replyAlreadyVisible && <StreamingReply turn={turn} run={currentRun} busy={busy} postprocess={session.data?.postprocess as PostprocessConfig} displayRegexRules={displayRegexRules} renderPrefs={renderPrefs} userName={sessionUserName} charName={primaryCharName} />}
        {!isRegeneratingTurn && runIssues}
      </div>
    </div>
    <LongMessageNavigation viewport={viewport} onJump={navigation.jumpToEdge} />
    </div>
    <footer className="chat-footer">
      {draftError && <p className="error-banner">{draftError}</p>}
      {!atBottom && <button className="jump-bottom btn" onClick={jumpLatest}><ArrowDown size={16} />回到最新消息</button>}
      <div className="composer">
        {sessionCharacters.length > 0 && (
          <div className="composer-character-bar" role="group" aria-label="出场角色开关">
            <span className="composer-character-label">
              <Users size={12} />
              <span>出场 {activeCharacterCount}/{sessionCharacters.length}</span>
            </span>
            <div className="composer-character-chips">
              {sessionCharacters.map((char) => (
                <button
                  key={char.id}
                  type="button"
                  aria-pressed={char.active}
                  disabled={busy || updateCharacters.isPending}
                  title={char.active ? `${char.name}：当前在场（发送时注入人物卡），点击切换为退场` : `${char.name}：当前退场（不注入上下文），点击切换为上场`}
                  className={`character-toggle-chip ${char.active ? "is-active" : ""}`}
                  onClick={() => toggleSessionCharacter(char.id)}
                >
                  <span className="character-toggle-dot" aria-hidden="true" />
                  <span>{char.name}</span>
                </button>
              ))}
              <button
                type="button"
                className="character-manage-chip"
                disabled={busy}
                title="管理出场角色：从资料库追加角色、移出角色或刷新卡面"
                onClick={() => { updateCharacters.reset(); setCharactersOpen(true); }}
              >
                <Plus size={12} />
                <span>管理</span>
              </button>
            </div>
          </div>
        )}
        <textarea ref={textarea} rows={2} aria-label="消息输入" placeholder="输入消息…" value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); send(); } }} />
        {directionOpen && <div className="composer-direction">
          <div className="composer-direction-header">
            <span>本轮回复指导 · 仅本次生成生效，不进入后续历史</span>
            <div className="flex flex-wrap items-center gap-2">
              <Link className="text-button" to="/materials/guidance">管理常用词</Link>
              {direction.trim() && <button type="button" className="text-button" onClick={() => { saveSnippet.reset(); requestSaveSnippet(direction); }}>存为常用</button>}
              {direction && <button type="button" className="text-button" onClick={() => setDirection("")}>清空</button>}
            </div>
          </div>
          {guidanceSnippets.length > 0 ? <GuidanceSnippetBar
            snippets={guidanceSnippets}
            ariaLabel="常用指导词选择"
            onSelect={(content) => setDirection((current) => appendGuidanceSnippet(current, content))}
          /> : <p className="text-[11px] text-ui-dim mb-1.5">暂无常用指导词，输入后可点右上角「存为常用」，或前往资料库集中维护。</p>}
          <textarea
            rows={2}
            aria-label="本轮回复指导"
            placeholder="填写对模型本轮如何回复的指导（例如：放慢节奏、不要急于揭示悬念）…"
            value={direction}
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
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={`copy-button ${direction.trim() ? "composer-direction-active" : ""}`} aria-expanded={directionOpen} onClick={() => setDirectionOpen((open) => !open)}>
              <SlidersHorizontal size={13} />
              <span>{direction.trim() ? "已设本轮指导" : "本轮指导"}</span>
            </button>
            <button
              type="button"
              className="copy-button"
              disabled={!canSend || impersonate.isPending}
              title="按当前用户人设代写下一句发言草稿（不直接发送，可参考本轮指导方向）"
              onClick={() => { impersonate.reset(); impersonate.mutate(direction.trim()); }}
            >
              {impersonate.isPending ? <LoaderCircle size={13} className="animate-spin" /> : <Wand2 size={13} />}
              <span>{impersonate.isPending ? "代写中…" : "帮我写"}</span>
            </button>
            {preImpersonateDraft !== null && !impersonate.isPending && (
              <button
                type="button"
                className="text-button text-xs"
                title="还原代写前的输入框内容"
                onClick={() => {
                  setInput(preImpersonateDraft);
                  setPreImpersonateDraft(null);
                  requestAnimationFrame(() => textarea.current?.focus());
                }}
              >
                撤销代写
              </button>
            )}
            {sessionCharacters.length === 0 && (
              <button
                type="button"
                className="copy-button"
                disabled={busy}
                title="从资料库添加本对话出场人物卡"
                onClick={() => { updateCharacters.reset(); setCharactersOpen(true); }}
              >
                <Users size={13} />
                <span>出场角色</span>
              </button>
            )}
            <span className="text-xs text-ui-dim">{busy ? "生成时也可以准备下一条消息" : "Enter 发送 · Shift + Enter 换行"}</span>
          </div>
          {busy ? <button className="send-button stop-button" aria-label="停止生成" title="停止生成" disabled={stop.isPending || currentRun?.status === "stopping"} onClick={() => stop.mutate()}><Square size={17} fill="currentColor" /></button> : <button className="send-button" aria-label="发送消息" title="发送消息" disabled={!input.trim() || !canSend || estimate.data?.exceeds_limit} onClick={() => send()}><ArrowUp size={21} /></button>}
        </div>
      </div>
      <div className="composer-note">
        <button
          type="button"
          className={`text-button ${estimate.data?.exceeds_limit ? "text-red-400" : ""}`}
          onClick={() => setContextOpen(true)}
        >
          {estimate.data
            ? `上下文 ≈ ${estimate.data.input_tokens_estimate.toLocaleString()} tokens${estimate.data.exceeds_limit ? " · 已超限" : ""}`
            : "上下文设置"}
        </button>
      </div>
    </footer>
    </div>{documentOpen && <ConversationDocument key={sessionId} sessionId={sessionId} busy={busy || copySession.isPending || deletion.isPending} messages={items} onChoice={chooseReply} choicesDisabled={!canSend} onClose={() => setDocumentOpen(false)} />}</div>
    {selectedChoice && <Dialog title="选择回复方式" onClose={() => setSelectedChoice(null)}>
      <p className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words text-sm leading-7">{selectedChoice.text}</p>
      <p className="mt-3 text-sm text-ui-dim">复制到输入框仅保留【标签】之后的正文，可编辑后再发送。{input && "当前输入内容会被替换。"}</p>
      {!selectedChoice.description && <p className="mt-2 text-sm text-ui-dim">此选项没有可复制的正文。</p>}
      <div className="dialog-actions flex-wrap">
        <button type="button" className="btn" onClick={() => setSelectedChoice(null)}>取消</button>
        <button type="button" className="btn" disabled={!selectedChoice.description} onClick={copyChoiceToInput}>复制到输入框</button>
        <button type="button" className="btn primary" disabled={!canSend} onClick={() => {
          if (!canSend) return;
          sendChoice(selectedChoice.text); setSelectedChoice(null);
        }}>直接发送</button>
      </div>
    </Dialog>}
    {inspector && <Dialog title="请求检查" wide onClose={() => setInspector(false)}><Inspector sessionId={sessionId} /></Dialog>}
    {replaceOpen && <SessionReplaceDialog sessionId={sessionId} hasFrozenPreset={Boolean(session.data?.frozen_preset) && session.data?.mode !== "plain"} busy={busy || savingContext || copySession.isPending || deletion.isPending} onClose={() => setReplaceOpen(false)} />}
    {presetOpen && session.data && <FrozenPreset sessionId={sessionId} model={session.data.model} onClose={() => setPresetOpen(false)} />}
    {syncOpen && session.data && <Dialog title="同步预设非冻结层" wide onClose={() => setSyncOpen(false)}>
      <div className="space-y-4 text-sm">
        <p className="text-ui-dim leading-6">仅检查并更新预设中未勾选“随会话冻结”的层；已冻结的角色、世界观设定与开局随机结果保持不变。</p>
        {presetSync.isLoading || presetSync.isFetching ? <p className="text-ui-dim">正在检查预设更新…</p> : null}
        {presetSync.error && <p className="error-banner">{presetSync.error.message}</p>}
        {presetSync.data?.error && <p className="error-banner">预设编译检查失败：{presetSync.data.error}</p>}
        {!presetSync.isFetching && presetSync.data && !presetSync.data.error && (() => {
          const syncChanges = presetSync.data.changes ?? [];
          return syncChanges.length > 0 ? <>
            <p className="text-xs text-ui-dim">
              会话创建版本：v{presetSync.data.current_version ?? "?"}{presetSync.data.synced_version ? `（上次已同步至 v${presetSync.data.synced_version}）` : ""} · 预设库最新版本：v{presetSync.data.latest_version ?? "?"} · 共 {syncChanges.length} 处非冻结层变化
            </p>
            <div className="preset-sync-changes">
              {syncChanges.map((change) => (
                <details key={`${change.kind}-${change.fragment_id}`} className="snapshot-block" open={syncChanges.length <= 3}>
                  <summary>
                    <span className="badge mr-2">{change.kind === "added" ? "新增层" : change.kind === "removed" ? "移除层" : "更新层"}</span>
                    <span>{change.layer_name} / {change.name}</span>
                    <small>{change.position} · {change.role}{change.enabled === false ? " · 已停用" : ""}</small>
                  </summary>
                  {change.after_content !== null && change.after_content !== undefined ? (
                    <pre>{change.after_content || "（空内容 / 停用不发送）"}</pre>
                  ) : (
                    <pre>{change.before_content || "（已从预设移除）"}</pre>
                  )}
                </details>
              ))}
            </div>
          </> : <p className="text-ui-dim">当前对话的非冻结层已与最新预设（v{presetSync.data.latest_version ?? session.data.frozen_preset?.version ?? "?"}）一致，无需更新。</p>;
        })()}
        {applySync.error && <p className="error-banner">{applySync.error.message}</p>}
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={() => setSyncOpen(false)}>{presetSync.data?.has_update ? "暂不更新" : "关闭"}</button>
        {presetSync.data?.has_update && <button type="button" className="btn primary" disabled={busy || applySync.isPending} onClick={() => applySync.mutate()}>{applySync.isPending ? "应用中…" : "应用更新到本对话"}</button>}
      </div>
    </Dialog>}
    {contextOpen && session.data && <ContextPanel session={session.data} messages={items} estimate={estimate.data} busy={busy || savingContext || deletion.isPending} onClose={() => setContextOpen(false)} />}
    {deleting && <DeleteMessageDialog message={deleting}
      replyCount={items.filter((item) => item.role === "assistant" && (deleting.role === "user" ? item.reply_to_id === deleting.id : item.reply_to_id === deleting.reply_to_id && Boolean(deleting.reply_to_id) || item.id === deleting.id)).length}
      pending={deletion.isPending} disabled={busy || savingContext || copySession.isPending || patchMessage.isPending || setting.isPending || clearHistory.isPending} error={deletion.error?.message}
      onConfirm={() => deletion.mutate(deleting.id, { onSuccess: () => setDeleting(null) })} onClose={() => setDeleting(null)} />}
    {clearOpen && <Dialog title="清空对话历史" onClose={() => { if (!clearHistory.isPending) setClearOpen(false); }}>
      <p className="text-sm leading-7 text-ui-dim">
        确认清空「{session.data?.title || "当前对话"}」中的全部 {items.length} 条消息记录（含多版本回复、历史摘要与请求日志）？此操作不可撤销，如需留档可先通过顶部「导出 → JSON 文件」备份。
      </p>
      <p className="mt-2 text-xs leading-6 text-ui-dim">
        本对话的标题、供应商与模型、采样参数、冻结预设及已绑定的资料卡均会完整保留，清空后可直接重新开始对话。
      </p>
      {clearHistory.error && <p className="error-banner">{clearHistory.error.message}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" disabled={clearHistory.isPending} onClick={() => setClearOpen(false)}>取消</button>
        <button type="button" className="btn danger" disabled={busy || clearHistory.isPending} onClick={() => clearHistory.mutate()}>
          <Trash2 size={15} />
          {clearHistory.isPending ? "清空中…" : "确认清空"}
        </button>
      </div>
    </Dialog>}
    {editingId && (() => {
      const targetMessage = indexed.byId.get(editingId);
      if (!targetMessage) return null;
      const replyVariants = targetMessage.role === "assistant" && targetMessage.reply_to_id
        ? indexed.replies.get(targetMessage.reply_to_id)
        : undefined;
      const versionIndex = replyVariants ? replyVariants.findIndex((item) => item.id === targetMessage.id) : -1;
      const dialogTitle = targetMessage.role === "user"
        ? "编辑用户消息"
        : replyVariants && replyVariants.length > 1 && versionIndex >= 0
          ? `编辑助手回复（第 ${versionIndex + 1} / ${replyVariants.length} 版）`
          : "编辑助手回复";
      return <Dialog title={dialogTitle} wide className="dialog-editor" onClose={() => { if (!savingContext) closeEdit(); }}>
        <DocumentMessageEditor
          key={`${sessionId}-${targetMessage.id}`}
          sessionId={sessionId}
          messageId={targetMessage.id}
          content={targetMessage.content}
          disabled={busy || copySession.isPending || deletion.isPending}
          postprocess={session.data?.postprocess as PostprocessConfig}
          onClose={closeEdit}
        />
      </Dialog>;
    })()}
    {connectionOpen && <Dialog title="切换供应商与模型" onClose={() => setConnectionOpen(false)}><div className="space-y-4"><p className="text-sm text-ui-dim">只影响后续请求，历史回复会保留各自的模型来源。</p><label className="field">供应商<Select label="会话供应商" value={nextProvider} options={(providers.data?.items ?? []).filter((item) => item.enabled !== false).map((item) => ({ value: item.id, label: item.name }))} onChange={(value) => { setNextProvider(value); const found = providers.data?.items.find((item) => item.id === value); setNextModel(found?.default_model || found?.models?.[0] || ""); }} /></label><label className="field">模型<Select label="供应商模型" value={nextModel} allowCustom options={(providers.data?.items.find((item) => item.id === nextProvider)?.models ?? []).map((model) => ({ value: model, label: model }))} onChange={setNextModel} /></label>{setting.error && <p className="error-banner">{setting.error.message}</p>}</div><div className="dialog-actions"><button className="btn" onClick={() => setConnectionOpen(false)}>取消</button><button className="btn primary" disabled={busy || setting.isPending || !nextProvider || !nextModel.trim()} onClick={() => setting.mutate({ provider_id: nextProvider, model: nextModel.trim() })}>应用到后续请求</button></div></Dialog>}
    {samplingOpen && (() => {
      const parseNum = (raw: string) => (raw.trim() === "" ? null : Number(raw));
      const tVal = parseNum(samplingDraft.temperature);
      const pVal = parseNum(samplingDraft.top_p);
      const tkVal = parseNum(samplingDraft.top_k);
      const mpVal = parseNum(samplingDraft.min_p);
      const taVal = parseNum(samplingDraft.top_a);
      const mVal = parseNum(samplingDraft.max_tokens);
      const fpVal = parseNum(samplingDraft.frequency_penalty);
      const ppVal = parseNum(samplingDraft.presence_penalty);
      const rpVal = parseNum(samplingDraft.repetition_penalty);
      const tbVal = parseNum(samplingDraft.thinking_budget);
      const stopList = samplingDraft.stop.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const validSampling =
        (tVal === null || (Number.isFinite(tVal) && tVal >= 0 && tVal <= 2)) &&
        (pVal === null || (Number.isFinite(pVal) && pVal >= 0 && pVal <= 1)) &&
        (tkVal === null || (Number.isInteger(tkVal) && tkVal >= 0 && tkVal <= 10000)) &&
        (mpVal === null || (Number.isFinite(mpVal) && mpVal >= 0 && mpVal <= 1)) &&
        (taVal === null || (Number.isFinite(taVal) && taVal >= 0 && taVal <= 1)) &&
        (mVal === null || (Number.isInteger(mVal) && mVal >= 1 && mVal <= 1000000)) &&
        (fpVal === null || (Number.isFinite(fpVal) && fpVal >= -2 && fpVal <= 2)) &&
        (ppVal === null || (Number.isFinite(ppVal) && ppVal >= -2 && ppVal <= 2)) &&
        (rpVal === null || (Number.isFinite(rpVal) && rpVal >= 0 && rpVal <= 5)) &&
        (tbVal === null || (Number.isInteger(tbVal) && tbVal >= 0 && tbVal <= 1000000));
      return (
        <Dialog title="会话运行与采样参数" wide onClose={() => { if (!setting.isPending) setSamplingOpen(false); }}>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!validSampling || busy || setting.isPending) return;
              setting.mutate({
                protocol: samplingDraft.protocol,
                stream: samplingDraft.stream,
                sampling: {
                  temperature: tVal,
                  top_p: pVal,
                  top_k: tkVal,
                  min_p: mpVal,
                  top_a: taVal,
                  max_tokens: mVal,
                  frequency_penalty: fpVal,
                  presence_penalty: ppVal,
                  repetition_penalty: rpVal,
                  stop: stopList.length ? stopList : null,
                  reasoning_effort: (samplingDraft.reasoning_effort || null) as SamplingSettings["reasoning_effort"],
                  thinking_budget: tbVal,
                },
              });
            }}
          >
            <p className="text-xs text-ui-dim leading-6">
              调整当前对话后续请求的通信协议、流式模式与采样参数；留空的采样项将沿用冻结预设配置或供应商默认值。
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="field">
                对话协议
                <Select
                  label="会话对话协议"
                  value={samplingDraft.protocol}
                  disabled={setting.isPending}
                  onChange={(val) => setSamplingDraft({ ...samplingDraft, protocol: val as "tool_context" | "classic_chat" })}
                  options={[
                    { value: "classic_chat", label: "经典多轮（classic_chat）", description: "原生多轮 + 预填充 + @D 深度，推荐酒馆预设" },
                    { value: "tool_context", label: "工具上下文（tool_context）", description: "conversation_context + submit_reply 协议" },
                  ]}
                />
              </label>
              <label className="field justify-end">
                <span>流式输出</span>
                <div className="flex items-center gap-2 rounded-md border border-ui-line bg-ui-bg px-3 py-2 text-xs text-ui-ink">
                  <input
                    type="checkbox"
                    checked={samplingDraft.stream}
                    disabled={setting.isPending}
                    onChange={(e) => setSamplingDraft({ ...samplingDraft, stream: e.target.checked })}
                  />
                  <span>{samplingDraft.stream ? "开启流式（实时逐字显示）" : "关闭流式（等待完整响应，适配非流中转）"}</span>
                </div>
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="field">
                温度 Temperature（0–2）
                <input type="number" min={0} max={2} step={0.05} placeholder="默认" value={samplingDraft.temperature} disabled={setting.isPending} onChange={(e) => setSamplingDraft({ ...samplingDraft, temperature: e.target.value })} />
              </label>
              <label className="field">
                Top P（0–1）
                <input type="number" min={0} max={1} step={0.05} placeholder="默认" value={samplingDraft.top_p} disabled={setting.isPending} onChange={(e) => setSamplingDraft({ ...samplingDraft, top_p: e.target.value })} />
              </label>
              <label className="field">
                Max Tokens
                <input type="number" min={1} step={1} placeholder="默认" value={samplingDraft.max_tokens} disabled={setting.isPending} onChange={(e) => setSamplingDraft({ ...samplingDraft, max_tokens: e.target.value })} />
              </label>
              <label className="field">
                Top K（0–10000）
                <input type="number" min={0} max={10000} step={1} placeholder="默认" value={samplingDraft.top_k} disabled={setting.isPending} onChange={(e) => setSamplingDraft({ ...samplingDraft, top_k: e.target.value })} />
              </label>
              <label className="field">
                Min P（0–1）
                <input type="number" min={0} max={1} step={0.01} placeholder="默认" value={samplingDraft.min_p} disabled={setting.isPending} onChange={(e) => setSamplingDraft({ ...samplingDraft, min_p: e.target.value })} />
              </label>
              <label className="field">
                Top A（0–1）
                <input type="number" min={0} max={1} step={0.01} placeholder="默认" value={samplingDraft.top_a} disabled={setting.isPending} onChange={(e) => setSamplingDraft({ ...samplingDraft, top_a: e.target.value })} />
              </label>
              <label className="field">
                频率惩罚（-2–2）
                <input type="number" min={-2} max={2} step={0.05} placeholder="默认" value={samplingDraft.frequency_penalty} disabled={setting.isPending} onChange={(e) => setSamplingDraft({ ...samplingDraft, frequency_penalty: e.target.value })} />
              </label>
              <label className="field">
                存在惩罚（-2–2）
                <input type="number" min={-2} max={2} step={0.05} placeholder="默认" value={samplingDraft.presence_penalty} disabled={setting.isPending} onChange={(e) => setSamplingDraft({ ...samplingDraft, presence_penalty: e.target.value })} />
              </label>
              <label className="field">
                重复惩罚（0–5）
                <input type="number" min={0} max={5} step={0.05} placeholder="默认" value={samplingDraft.repetition_penalty} disabled={setting.isPending} onChange={(e) => setSamplingDraft({ ...samplingDraft, repetition_penalty: e.target.value })} />
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="field">
                推理强度 Reasoning Effort
                <Select
                  label="推理强度"
                  value={samplingDraft.reasoning_effort}
                  disabled={setting.isPending}
                  onChange={(val) => setSamplingDraft({ ...samplingDraft, reasoning_effort: val })}
                  options={[
                    { value: "", label: "沿用默认" },
                    { value: "none", label: "关闭 (none)" },
                    { value: "low", label: "低 (low)" },
                    { value: "medium", label: "中 (medium)" },
                    { value: "high", label: "高 (high)" },
                  ]}
                />
              </label>
              <label className="field">
                思考预算 Thinking Budget（Tokens）
                <input type="number" min={0} step={256} placeholder="如 2048（Anthropic / Gemini）" value={samplingDraft.thinking_budget} disabled={setting.isPending} onChange={(e) => setSamplingDraft({ ...samplingDraft, thinking_budget: e.target.value })} />
              </label>
            </div>
            <label className="field">
              停止词 Stop Sequences（每行一个）
              <textarea rows={2} placeholder="留空表示不覆盖停止词" value={samplingDraft.stop} disabled={setting.isPending} onChange={(e) => setSamplingDraft({ ...samplingDraft, stop: e.target.value })} />
            </label>
            {!validSampling && <p className="error-banner">请检查参数范围：温度 0–2，Top P / Min P / Top A 0–1，惩罚值 -2–2（重复惩罚 0–5），Token 数为非负整数。</p>}
            {setting.error && <p className="error-banner">{setting.error.message}</p>}
            <div className="dialog-actions flex-wrap">
              <button
                type="button"
                className="text-button mr-auto"
                disabled={setting.isPending}
                onClick={() => setting.mutate({
                  sampling: {
                    temperature: null, top_p: null, top_k: null, min_p: null, top_a: null, max_tokens: null,
                    frequency_penalty: null, presence_penalty: null, repetition_penalty: null, stop: null,
                    reasoning_effort: null, thinking_budget: null,
                  },
                })}
              >
                清空采样覆盖
              </button>
              <button type="button" className="btn" disabled={setting.isPending} onClick={() => setSamplingOpen(false)}>
                取消
              </button>
              <button className="btn primary" disabled={busy || setting.isPending || !validSampling}>
                {setting.isPending ? "应用中…" : "保存设置"}
              </button>
            </div>
          </form>
        </Dialog>
      );
    })()}
    {renaming && <Dialog title="重命名会话" onClose={() => setRenaming(false)}><form onSubmit={(event) => { event.preventDefault(); if (title.trim()) rename.mutate(title.trim()); }}><label className="field">会话名称<input autoFocus maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} /></label>{rename.error && <p className="error-banner">{rename.error.message}</p>}<div className="dialog-actions"><button type="button" className="btn" onClick={() => setRenaming(false)}>取消</button><button className="btn primary" disabled={!title.trim() || rename.isPending}>保存名称</button></div></form></Dialog>}
    {charactersOpen && (() => {
      const rosterIds = new Set(sessionCharacters.map((item) => item.id));
      const userCardId = session.data?.user_card_id ?? "";
      const needle = characterSearch.trim().toLowerCase();
      const libraryItems = (characterLibrary.data?.items ?? []).filter((card) => {
        if (rosterIds.has(card.id) || (userCardId && card.id === userCardId)) return false;
        if (!needle) return true;
        return (
          card.name.toLowerCase().includes(needle)
          || (card.tags ?? []).some((tag) => tag.toLowerCase().includes(needle))
        );
      });
      return (
        <Dialog title="管理本对话出场角色" wide onClose={() => { if (!updateCharacters.isPending) setCharactersOpen(false); }}>
          <div className="space-y-4 text-sm">
            <p className="text-xs leading-6 text-ui-dim">
              开启「在场」的角色会在后续每次发送消息与重新生成时注入人物卡；不在当前剧情场景中的角色可随时关闭，不占用上下文 Token，开关状态会自动延续到后续轮次。
            </p>
            {session.data?.mode === "plain" && (
              <p className="warning-banner">当前会话处于「纯对话」模式，需切回预设模式后预设与角色卡才会注入请求。</p>
            )}
            <section className="character-roster-section">
              <div className="character-roster-toolbar">
                <strong>本对话角色池（在场 {activeCharacterCount} / {sessionCharacters.length}）</strong>
                {sessionCharacters.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy || updateCharacters.isPending || activeCharacterCount === sessionCharacters.length}
                      onClick={() => updateCharacters.mutate({ active_ids: sessionCharacters.map((item) => item.id) })}
                    >
                      全部上场
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy || updateCharacters.isPending || activeCharacterCount === 0}
                      onClick={() => updateCharacters.mutate({ active_ids: [] })}
                    >
                      全部退场
                    </button>
                    <button
                      type="button"
                      className="text-button inline-flex items-center gap-1"
                      disabled={busy || updateCharacters.isPending}
                      title="若你在资料库修改了角色卡正文，点击将最新内容同步到本会话"
                      onClick={() => updateCharacters.mutate({ refresh_from_library: true })}
                    >
                      <RefreshCw size={11} className={updateCharacters.isPending ? "animate-spin" : ""} />
                      同步资料库最新卡面
                    </button>
                  </div>
                )}
              </div>
              {sessionCharacters.length > 0 ? (
                <ul className="character-roster-list">
                  {sessionCharacters.map((char) => (
                    <li key={char.id} className={`character-roster-row ${char.active ? "is-active" : ""}`}>
                      <button
                        type="button"
                        aria-pressed={char.active}
                        disabled={busy || updateCharacters.isPending}
                        className="character-roster-toggle"
                        onClick={() => toggleSessionCharacter(char.id)}
                      >
                        <span className={`character-roster-check ${char.active ? "is-checked" : ""}`} aria-hidden="true">
                          {char.active && <Check size={12} />}
                        </span>
                        <span className="character-roster-name">{char.name}</span>
                        <span className={`badge ${char.active ? "character-badge-active" : ""}`}>
                          {char.active ? "在场" : "退场"}
                        </span>
                        {(char.tags ?? []).length > 0 && (
                          <span className="text-xs text-ui-dim truncate">{(char.tags ?? []).join(" · ")}</span>
                        )}
                      </button>
                      <button
                        type="button"
                        className="copy-button shrink-0"
                        disabled={busy || updateCharacters.isPending}
                        title="从本对话角色池移出"
                        onClick={() => updateCharacters.mutate({ remove_card_ids: [char.id] })}
                      >
                        <Trash2 size={13} />
                        <span>移出</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-ui-dim py-2">本对话尚未加入任何参与角色，可从下方资料库一键添加并上场。</p>
              )}
            </section>
            <section className="character-roster-section">
              <div className="character-roster-toolbar">
                <strong>从资料库添加角色</strong>
                <Link className="text-button" to="/characters">前往资料库新建 / 导入角色卡</Link>
              </div>
              {(characterLibrary.data?.items?.length ?? 0) > 4 && (
                <input
                  type="search"
                  placeholder="搜索角色名称或标签…"
                  value={characterSearch}
                  onChange={(event) => setCharacterSearch(event.target.value)}
                  className="character-roster-search"
                />
              )}
              {characterLibrary.isLoading ? (
                <p className="text-xs text-ui-dim py-2">正在加载角色库…</p>
              ) : libraryItems.length > 0 ? (
                <ul className="character-roster-list">
                  {libraryItems.map((card) => (
                    <li key={card.id} className="character-roster-row">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-ui-ink">{card.name}</span>
                          {(card.tags ?? []).map((tag) => (
                            <span key={tag} className="badge">{tag}</span>
                          ))}
                        </div>
                        {card.content && (
                          <p className="text-xs text-ui-dim truncate mt-0.5">{card.content.replace(/\s+/g, " ").slice(0, 90)}</p>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn shrink-0"
                        disabled={busy || updateCharacters.isPending}
                        onClick={() => updateCharacters.mutate({ add_card_ids: [card.id] })}
                      >
                        <Plus size={14} />
                        <span>加入并上场</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-ui-dim py-2">
                  {(characterLibrary.data?.items?.length ?? 0) === 0
                    ? "资料库中还没有角色卡，可点击右上角前往资料库新建或导入 PNG / JSON 角色卡。"
                    : needle
                      ? "没有匹配的角色卡。"
                      : "资料库中的可用角色已全部加入本对话。"}
                </p>
              )}
            </section>
            {updateCharacters.error && <p className="error-banner">{updateCharacters.error.message}</p>}
          </div>
          <div className="dialog-actions">
            <button type="button" className="btn primary" disabled={updateCharacters.isPending} onClick={() => setCharactersOpen(false)}>完成</button>
          </div>
        </Dialog>
      );
    })()}
    {lorebooksOpen && (() => {
      const currentItems = sessionLorebooksQuery.data?.items ?? [];
      const allBooks = allLorebooksQuery.data?.items ?? [];
      const shownIds = new Set(currentItems.map((item) => item.id));
      const extraAttachable = allBooks.filter((book) => !shownIds.has(book.id));
      const saveBindings = (nextList: { lorebook_id: string; enabled: boolean; priority: number }[]) => {
        updateSessionLorebooks.mutate(nextList);
      };
      const buildBaseBindings = () =>
        currentItems
          .filter((item) => item.bound || item.source === "session" || item.session_enabled !== item.enabled)
          .map((item, idx) => ({
            lorebook_id: item.id,
            enabled: Boolean(item.session_enabled),
            priority: item.priority ?? idx,
          }));
      return (
        <Dialog title="本会话世界书" wide onClose={() => { if (!updateSessionLorebooks.isPending) setLorebooksOpen(false); }}>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ui-dim">
              <span>勾选开关可在本对话中独立启用/停用全局或角色世界书；发送消息时将按关键词与深度自动触发。</span>
              <Link className="text-button" to="/lorebooks">前往世界书管理</Link>
            </div>
            {sessionLorebooksQuery.isLoading ? (
              <p className="text-xs text-ui-dim">加载中…</p>
            ) : currentItems.length > 0 ? (
              <ul className="space-y-2">
                {currentItems.map((book) => (
                  <li key={book.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-ui-line bg-ui-bg/60 px-3 py-2 text-sm">
                    <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                      <input
                        type="checkbox"
                        checked={Boolean(book.session_enabled)}
                        disabled={busy || updateSessionLorebooks.isPending}
                        onChange={(e) => {
                          const base = buildBaseBindings().filter((b) => b.lorebook_id !== book.id);
                          base.push({ lorebook_id: book.id, enabled: e.target.checked, priority: book.priority ?? 0 });
                          saveBindings(base);
                        }}
                      />
                      <span className="truncate font-medium text-ui-ink">{book.name}</span>
                      <span className="badge text-[10px]">
                        {book.source === "character" ? "角色专属" : book.source === "session" ? "会话绑定" : "全局"}
                      </span>
                      <span className="text-xs text-ui-dim">{book.enabled_entry_count ?? 0} 条启用</span>
                    </label>
                    <Link className="copy-button text-xs" to={`/lorebooks?book=${encodeURIComponent(book.id)}`}>编辑</Link>
                    {book.source === "session" && (
                      <button
                        type="button"
                        className="copy-button text-xs text-red-400"
                        disabled={busy || updateSessionLorebooks.isPending}
                        onClick={() => {
                          saveBindings(buildBaseBindings().filter((b) => b.lorebook_id !== book.id));
                        }}
                      >
                        解绑
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-ui-dim">当前会话尚无生效世界书。</p>
            )}
            {extraAttachable.length > 0 && (
              <section className="space-y-2 border-t border-ui-line pt-3">
                <span className="block text-xs font-medium text-ui-dim">附加其他世界书到本会话</span>
                <div className="flex flex-wrap gap-2">
                  {extraAttachable.map((book) => (
                    <button
                      key={book.id}
                      type="button"
                      className="btn subtle text-xs"
                      disabled={busy || updateSessionLorebooks.isPending}
                      onClick={() => {
                        const base = buildBaseBindings().filter((b) => b.lorebook_id !== book.id);
                        base.push({ lorebook_id: book.id, enabled: true, priority: base.length + 10 });
                        saveBindings(base);
                      }}
                    >
                      <Plus size={13} />{book.name}（{book.enabled_entry_count ?? 0}）
                    </button>
                  ))}
                </div>
              </section>
            )}
            {updateSessionLorebooks.error && <p className="error-banner">{updateSessionLorebooks.error.message}</p>}
          </div>
          <div className="dialog-actions">
            <button type="button" className="btn primary" onClick={() => setLorebooksOpen(false)}>完成</button>
          </div>
        </Dialog>
      );
    })()}
    {savingSnippet && <Dialog title="保存为常用指导词" onClose={() => { if (!saveSnippet.isPending) setSavingSnippet(null); }}>
      <form className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        if (!savingSnippet.name.trim() || !savingSnippet.content.trim() || saveSnippet.isPending) return;
        saveSnippet.mutate({
          name: savingSnippet.name.trim(),
          content: savingSnippet.content.trim(),
          tags: savingSnippet.tags.split(/[,，]/).map((item) => item.trim()).filter(Boolean),
        });
      }}>
        <label className="field">指导词名称<input autoFocus maxLength={200} placeholder="例如：放慢节奏增强氛围" value={savingSnippet.name} onChange={(event) => setSavingSnippet({ ...savingSnippet, name: event.target.value })} /></label>
        <label className="field">指导词内容<textarea rows={5} maxLength={20000} value={savingSnippet.content} onChange={(event) => setSavingSnippet({ ...savingSnippet, content: event.target.value })} /></label>
        <label className="field">标签（可选，逗号分隔）<input placeholder="例如：本轮指导, 节奏, 改稿" value={savingSnippet.tags} onChange={(event) => setSavingSnippet({ ...savingSnippet, tags: event.target.value })} /></label>
        <p className="text-xs text-ui-dim">保存至「资料库 → 常用指导词」，后续在所有对话的本轮指导与修改重写面板中均可直接选用。</p>
        {saveSnippet.error && <p className="error-banner">{saveSnippet.error.message}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" disabled={saveSnippet.isPending} onClick={() => setSavingSnippet(null)}>取消</button>
          <button className="btn primary" disabled={saveSnippet.isPending || !savingSnippet.name.trim() || !savingSnippet.content.trim()}>{saveSnippet.isPending ? "保存中…" : "保存到资料库"}</button>
        </div>
      </form>
    </Dialog>}
    {materialsOpen && (() => {
      const participantIdSet = new Set(sessionCharacters.map((c) => c.id));
      const userOptions = [
        { value: "", label: "不绑定用户身份卡（使用默认用户）" },
        ...(characterLibrary.data?.items ?? [])
          .filter((c) => !participantIdSet.has(c.id))
          .map((c) => ({ value: c.id, label: c.name })),
      ];
      const worldOptions = [
        { value: "", label: "不绑定世界观资料" },
        ...(worldLibrary.data?.items ?? []).map((c) => ({ value: c.id, label: c.name })),
      ];
      const styleOptions = [
        { value: "", label: "不绑定文风指导" },
        ...(styleLibrary.data?.items ?? []).map((c) => ({ value: c.id, label: c.name })),
      ];
      return (
        <Dialog title="会话人设与资料（热切换）" onClose={() => { if (!updateMaterials.isPending) setMaterialsOpen(false); }}>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (busy || updateMaterials.isPending) return;
              updateMaterials.mutate({
                user_card_id: materialsDraft.user_card_id || null,
                world_card_id: materialsDraft.world_card_id || null,
                style_card_id: materialsDraft.style_card_id || null,
              });
            }}
          >
            <p className="text-xs leading-6 text-ui-dim">
              中途随时切换本对话的「用户人设（QuickPersona）」、「世界观背景」与「文风指导」，立刻生效于后续轮次与代写草稿，不影响已有历史记录。
            </p>
            <label className="field">
              用户身份卡（User Persona）
              <Select
                label="用户身份卡"
                value={materialsDraft.user_card_id}
                disabled={updateMaterials.isPending}
                searchable
                options={userOptions}
                onChange={(val) => setMaterialsDraft((d) => ({ ...d, user_card_id: val }))}
              />
            </label>
            <label className="field">
              世界观背景资料
              <Select
                label="世界观背景"
                value={materialsDraft.world_card_id}
                disabled={updateMaterials.isPending}
                searchable
                options={worldOptions}
                onChange={(val) => setMaterialsDraft((d) => ({ ...d, world_card_id: val }))}
              />
            </label>
            <label className="field">
              文风指导资料
              <Select
                label="文风指导"
                value={materialsDraft.style_card_id}
                disabled={updateMaterials.isPending}
                searchable
                options={styleOptions}
                onChange={(val) => setMaterialsDraft((d) => ({ ...d, style_card_id: val }))}
              />
            </label>
            {updateMaterials.error && <p className="error-banner">{updateMaterials.error.message}</p>}
            <div className="dialog-actions">
              <button type="button" className="btn" disabled={updateMaterials.isPending} onClick={() => setMaterialsOpen(false)}>取消</button>
              <button className="btn primary" disabled={busy || updateMaterials.isPending}>{updateMaterials.isPending ? "切换中…" : "应用热切换"}</button>
            </div>
          </form>
        </Dialog>
      );
    })()}
    {variablesOpen && (() => {
      const snapshots = sessionVariablesQuery.data?.snapshots ?? [];
      const submitVariables = () => {
        try {
          const parsed = JSON.parse(variablesDraft);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            setVariablesJsonError("会话变量根对象必须是 JSON Object（例如 {\"stat_data\": {\"hp\": 100}}）。");
            return;
          }
          setVariablesJsonError("");
          saveVariables.mutate({ variables: parsed as Record<string, unknown>, merge: false }, {
            onSuccess: (updated) => {
              setVariablesDraft(JSON.stringify(updated.variables ?? {}, null, 2));
            },
          });
        } catch (err) {
          setVariablesJsonError(`JSON 格式错误：${err instanceof Error ? err.message : String(err)}`);
        }
      };
      return (
        <Dialog title="会话变量（MVU / TavernHelper）" wide onClose={() => { if (!saveVariables.isPending && !restoreVariables.isPending) setVariablesOpen(false); }}>
          <div className="space-y-4">
            <p className="text-xs leading-6 text-ui-dim">
              管理本会话持久化的变量状态。支持 <code>{"{{getvar::path}}"}</code> / <code>{"{{setvar::path::val}}"}</code>、安全条件模板 <code>{"<% if (...) { %>"}</code>、AI 回复中的 <code>&lt;UpdateVariable&gt;</code> 自动更新，以及沙盒卡片的 <code>window.TavernHelper</code> 读写接口。
            </p>
            <label className="field">
              当前变量 JSON
              <textarea
                rows={10}
                className="font-mono text-xs leading-6"
                value={variablesDraft}
                disabled={saveVariables.isPending || restoreVariables.isPending}
                onChange={(e) => {
                  setVariablesDraft(e.target.value);
                  setVariablesJsonError("");
                }}
              />
            </label>
            {variablesJsonError && <p className="error-banner">{variablesJsonError}</p>}
            {(saveVariables.error || restoreVariables.error) && (
              <p className="error-banner">{saveVariables.error?.message || restoreVariables.error?.message}</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn primary"
                disabled={busy || saveVariables.isPending || restoreVariables.isPending}
                onClick={submitVariables}
              >
                {saveVariables.isPending ? "保存中…" : "保存变量"}
              </button>
              <button
                type="button"
                className="btn subtle"
                disabled={saveVariables.isPending || restoreVariables.isPending}
                onClick={() => {
                  try {
                    const parsed = JSON.parse(variablesDraft);
                    setVariablesDraft(JSON.stringify(parsed, null, 2));
                    setVariablesJsonError("");
                  } catch (err) {
                    setVariablesJsonError(`JSON 格式错误：${err instanceof Error ? err.message : String(err)}`);
                  }
                }}
              >
                格式化 JSON
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={busy || saveVariables.isPending || restoreVariables.isPending || variableCount === 0}
                onClick={() => {
                  saveVariables.mutate({ variables: {}, merge: false }, {
                    onSuccess: () => {
                      setVariablesDraft("{}");
                      setVariablesJsonError("");
                    },
                  });
                }}
              >
                清空变量
              </button>
              {saveVariables.isSuccess && <span className="text-xs text-green-400">已保存</span>}
            </div>
            <section className="border-t border-ui-line pt-3 space-y-2">
              <div className="flex items-center justify-between text-xs text-ui-dim">
                <strong className="text-ui-ink">按楼层变量快照（SL 回滚）</strong>
                <span>共 {snapshots.length} 个快照</span>
              </div>
              {snapshots.length > 0 ? (
                <ul className="max-h-56 overflow-y-auto space-y-1.5">
                  {snapshots.map((snap) => (
                    <li key={snap.message_id} className="flex flex-wrap items-center gap-2 rounded-lg border border-ui-line bg-ui-bg/60 px-3 py-2 text-xs">
                      <span className="font-mono text-ui-dim">#{snap.seq}</span>
                      <span className="badge">{snap.role === "assistant" ? "助手回复" : snap.role}</span>
                      <span className="flex-1 min-w-0 truncate font-mono text-ui-dim">
                        {JSON.stringify(snap.variables ?? {}).slice(0, 120)}
                      </span>
                      <button
                        type="button"
                        className="copy-button shrink-0"
                        disabled={busy || restoreVariables.isPending}
                        onClick={() => restoreVariables.mutate(snap.message_id)}
                      >
                        <RotateCcw size={12} />回滚到此楼层
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-ui-dim">尚无楼层快照；当对话产生变量或回复包含 &lt;UpdateVariable&gt; 时会自动存档，并在切换回复版本或开启分支时自动同步回滚。</p>
              )}
            </section>
          </div>
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setVariablesOpen(false)}>关闭</button>
          </div>
        </Dialog>
      );
    })()}
  </section>;
}
