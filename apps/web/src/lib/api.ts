/** Typed client. Shapes come from `@app/contract` (generated from FastAPI), never hand-written. */
import type {
  LogDetail as LogDetailShape,
  LogRow as LogRowShape,
  Message as MessageShape,
  PresetDetail as PresetDetailShape,
  PresetSummary as PresetSummaryShape,
  PreviewOut as PreviewOutShape,
  Provider as ProviderShape,
  Session as SessionShape,
  Schema,
} from "@app/contract";
import { randomUuid } from "./ids.ts";

export type Provider = ProviderShape;
export type ModelRow = { name: string; display_name?: string | null };
export type MacroHint = { name: string; description?: string; example?: string };
export type Session = SessionShape;
export type Message = MessageShape;
export type LogRow = LogRowShape;
export type LogDetail = LogDetailShape;
export type PresetSummary = PresetSummaryShape;
export type PresetDetail = PresetDetailShape;
export type PreviewOut = PreviewOutShape;
export type Trace = NonNullable<PreviewOutShape["traces"]>[number];
export type Role = "system" | "user" | "assistant";
export type Run = Schema["RunOut"];
export type RunEvent = Schema["RunEventOut"];
export type RunTrace = Schema["RunTraceOut"];
export type ContextSettings = Schema["ContextSettings"];
export type SummarySnapshot = Schema["SummarySnapshot"];
export type SummaryChunk = Schema["SummaryChunk"];
export type SummaryRestoreOut = Schema["SummaryRestoreOut"];
export type LoreMemoryDraftEntry = Schema["LoreMemoryDraftEntry"];
export type ChunkArchivePreviewOut = Schema["ChunkArchivePreviewOut"];
export type ChunkArchiveCommitOut = Schema["ChunkArchiveCommitOut"];
export type ContextPreview = Schema["ContextPreviewOut"];
export type SessionPreset = Schema["SessionPresetOut"];
export type DocumentMessagePatch = Schema["DocumentMessagePatch"];
export type MessageDeletion = Schema["MessageDeletionOut"];
export type SessionClear = Schema["SessionClearOut"];
export type CharacterCard = Schema["CharacterCardOut"];
export type CharacterCardInput = Schema["CharacterCardIn"];
export type MaterialKind = NonNullable<CharacterCardInput["kind"]>;
export type PresetField = Schema["PresetField"];
export type PresetSyncStatus = Schema["PresetSyncStatusOut"];
export type PresetSyncChange = Schema["PresetSyncChange"];
export type SessionReplacePreview = Schema["SessionReplacePreviewOut"];
export type SessionReplacePreviewIn = Schema["SessionReplacePreviewIn"];
export type SessionReplaceApply = Schema["SessionReplaceApplyOut"];
export type SessionReplaceApplyIn = Schema["SessionReplaceApplyIn"];
export type SamplingSettings = Schema["SamplingSettings"];
export type SessionCharacterItem = Schema["SessionCharacterItem"];
export type SessionCharactersUpdateIn = Schema["SessionCharactersUpdateIn"];
export type GreetingOption = Schema["GreetingOptionOut"];
export type SessionGreetingSwitchIn = Schema["SessionGreetingSwitchIn"];
export type SessionGreetingSwitchOut = Schema["SessionGreetingSwitchOut"];
export type SessionSearchHit = Schema["SessionSearchHit"];
export type Preferences = Schema["PreferencesOut"];
export type PreferencesPatch = Schema["PreferencesIn"];
export type CharacterUnpackOut = Schema["CharacterUnpackOut"];
export type LorebookSummary = Schema["LorebookSummaryOut"];
export type LorebookDetail = Schema["LorebookDetailOut"];
export type LoreEntry = Schema["LoreEntryOut"];
export type LoreEntryIn = Schema["LoreEntryIn"];
export type LoreEntryPatch = Schema["LoreEntryPatch"];
export type LorebookConfig = Schema["LorebookConfigModel"];
export type LorebookTestOut = Schema["LorebookTestOut"];
export type SessionLorebookItem = Schema["SessionLorebookItemOut"];
export type RegexRuleItem = Schema["RegexRuleOut"];
export type RegexRuleIn = Schema["RegexRuleIn"];
export type RegexRulePatch = Schema["RegexRulePatch"];
export type SessionMaterialsUpdateIn = Schema["SessionMaterialsUpdateIn"];
export type ImpersonateOut = Schema["ImpersonateOut"];
export type SessionVariables = Schema["SessionVariablesOut"];
export type VariableSnapshot = Schema["VariableSnapshotOut"];
export type ImportInspectOut = Schema["ImportInspectOut"];
export type ImportCommitOut = Schema["ImportCommitOut"];
export type AuthStatus = Schema["AuthStatusOut"];
export type AuthLoginOut = Schema["AuthLoginOut"];
export type BackupInfo = Schema["BackupInfoOut"];

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    if (
      response.status === 401
      && typeof window !== "undefined"
      && !(response.url || "").includes("/api/auth/login")
    ) {
      window.dispatchEvent(new Event("prismtale:unauthorized"));
    }
    const text = await response.text();
    let message = text;
    try {
      const body = JSON.parse(text) as { detail?: string | { msg: string }[] };
      message = typeof body.detail === "string" ? body.detail : body.detail?.map((item) => item.msg).join("；") || text;
    } catch { /* Non-JSON upstream response. */ }
    throw new ApiError(response.status, message || `请求失败 (${response.status})`);
  }
  return (await response.json()) as T;
}

export const api = {
  listCharacters: () => fetch("/api/characters").then((r) => readJson<Schema["CharacterCardList"]>(r)),
  listMaterials: (kind: MaterialKind) => fetch(`/api/materials?kind=${kind}`).then((r) => readJson<Schema["CharacterCardList"]>(r)),
  createMaterial: (body: CharacterCardInput) => fetch("/api/materials", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }).then((r) => readJson<CharacterCard>(r)),
  updateMaterial: (id: string, body: Schema["CharacterCardUpdate"]) => fetch(`/api/materials/${id}`, {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }).then((r) => readJson<CharacterCard>(r)),
  deleteMaterial: async (id: string) => {
    const response = await fetch(`/api/materials/${id}`, { method: "DELETE" });
    if (!response.ok) await readJson<never>(response);
  },
  importMaterial: (file: File, kind: MaterialKind) => fetch(`/api/materials/import?filename=${encodeURIComponent(file.name)}&kind=${kind}`, {
    method: "POST", headers: { "content-type": "application/octet-stream" }, body: file,
  }).then((r) => readJson<CharacterCard>(r)),
  uploadMaterialAvatar: (id: string, file: File) => fetch(`/api/materials/${id}/avatar`, {
    method: "PUT", headers: { "content-type": file.type || "application/octet-stream" }, body: file,
  }).then((r) => readJson<CharacterCard>(r)),
  deleteMaterialAvatar: (id: string) => fetch(`/api/materials/${id}/avatar`, {
    method: "DELETE",
  }).then((r) => readJson<CharacterCard>(r)),
  unpackMaterial: (id: string, replace_existing = false) => fetch(`/api/characters/${id}/unpack`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ replace_existing }),
  }).then((r) => readJson<CharacterUnpackOut>(r)),
  reorderMaterials: (kind: MaterialKind, ids: string[]) => fetch("/api/materials/reorder", {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, ids }),
  }).then((r) => readJson<Schema["CharacterCardList"]>(r)),
  listProviders: () => fetch("/api/providers").then((r) => readJson<{ items: Provider[] }>(r)),
  updateProvider: (
    id: string,
    body: {
      name?: string;
      base_url?: string;
      api_key?: string;
      default_model?: string;
      enabled?: boolean;
      headers?: Record<string, string>;
      proxy_url?: string | null;
      use_system_proxy?: boolean;
    },
  ) =>
    fetch(`/api/providers/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((response) => readJson<Provider>(response)),
  createProvider: (body: {
    name: string;
    kind: string;
    base_url?: string | null;
    api_key: string;
    models?: string[];
    default_model?: string | null;
    headers?: Record<string, string>;
    proxy_url?: string | null;
    use_system_proxy?: boolean;
  }) =>
    fetch("/api/providers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => readJson<Provider>(r)),
  probeModels: (body: {
    kind: string;
    base_url?: string | null;
    api_key?: string;
    provider_id?: string;
    headers?: Record<string, string>;
    proxy_url?: string | null;
    use_system_proxy?: boolean;
  }) =>
    fetch("/api/providers/models", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => readJson<{ items: ModelRow[] }>(r)),
  refreshModels: (providerId: string, signal?: AbortSignal) =>
    fetch(`/api/providers/${providerId}/models?refresh=true`, { signal }).then((r) =>
      readJson<{ items: ModelRow[] }>(r),
    ),
  addProviderModels: (providerId: string, models: Schema["ModelSelectionIn"]["models"]) =>
    fetch(`/api/providers/${providerId}/models`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ models }),
    }).then((r) => readJson<Provider>(r)),
  updateProviderModels: (providerId: string, models: Schema["ModelSelectionUpdateIn"]["models"]) =>
    fetch(`/api/providers/${providerId}/models`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ models }),
    }).then((r) => readJson<Provider>(r)),
  deleteProvider: (providerId: string) =>
    fetch(`/api/providers/${providerId}`, {
      method: "DELETE",
    }).then((r) => {
      if (!r.ok) {
        return readJson<never>(r);
      }
      return undefined;
    }),
  listSessions: () => fetch("/api/sessions").then((r) => readJson<{ items: Session[] }>(r)),
  searchSessions: (q: string) =>
    fetch(`/api/sessions/search?q=${encodeURIComponent(q)}`).then((r) => readJson<Schema["SessionSearchOut"]>(r)),
  importSession: (payload: unknown) =>
    fetch("/api/sessions/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).then((r) => readJson<Session>(r)),
  deleteSession: (sessionId: string) =>
    fetch(`/api/sessions/${sessionId}`, { method: "DELETE" }).then((r) => {
      if (!r.ok && r.status !== 404) throw new Error(`删除失败：HTTP ${r.status}`);
      return undefined;
    }),
  bulkDeleteSessions: (ids: string[]) =>
    fetch("/api/sessions/bulk-delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids }),
    }).then((r) => readJson<{ deleted: number }>(r)),
  createSession: (body: Schema["SessionIn"]) =>
    fetch("/api/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => readJson<Session>(r)),
  duplicateSession: (sessionId: string, body: Schema["SessionCopyIn"] = {}) =>
    fetch(`/api/sessions/${sessionId}/duplicate`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<Session>(r)),
  branchSession: (sessionId: string, body: Schema["SessionBranchIn"]) =>
    fetch(`/api/sessions/${sessionId}/branch`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<Session>(r)),
  getSession: (sessionId: string) =>
    fetch(`/api/sessions/${sessionId}`).then((r) => readJson<Session>(r)),
  getSessionPreset: (sessionId: string) =>
    fetch(`/api/sessions/${sessionId}/preset`).then((r) => readJson<SessionPreset>(r)),
  getPresetSync: (sessionId: string) =>
    fetch(`/api/sessions/${sessionId}/preset/sync`).then((r) => readJson<PresetSyncStatus>(r)),
  applyPresetSync: (sessionId: string) =>
    fetch(`/api/sessions/${sessionId}/preset/sync`, { method: "POST" }).then((r) => readJson<Session>(r)),
  retryPresetFreeze: (sessionId: string) =>
    fetch(`/api/sessions/${sessionId}/preset/freeze`, { method: "POST" }).then((r) => readJson<Session>(r)),
  renameSession: (sessionId: string, title: string) =>
    fetch(`/api/sessions/${sessionId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title }),
    }).then((r) => readJson<Session>(r)),
  updateSession: (
    sessionId: string,
    body: Schema["SessionPatch"],
  ) =>
    fetch(`/api/sessions/${sessionId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => readJson<Session>(r)),
  updateSessionCharacters: (
    sessionId: string,
    body: SessionCharactersUpdateIn,
  ) =>
    fetch(`/api/sessions/${sessionId}/characters`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => readJson<Session>(r)),
  updateSessionMaterials: (
    sessionId: string,
    body: SessionMaterialsUpdateIn,
  ) =>
    fetch(`/api/sessions/${sessionId}/materials`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => readJson<Session>(r)),
  impersonate: (sessionId: string, instruction = "") =>
    fetch(`/api/sessions/${sessionId}/impersonate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instruction }),
    }).then((r) => readJson<ImpersonateOut>(r)),
  getSessionLorebooks: (sessionId: string) =>
    fetch(`/api/sessions/${sessionId}/lorebooks`).then((r) => readJson<Schema["SessionLorebookListOut"]>(r)),
  putSessionLorebooks: (
    sessionId: string,
    items: Schema["SessionLorebookBindingIn"][],
  ) =>
    fetch(`/api/sessions/${sessionId}/lorebooks`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items }),
    }).then((r) => readJson<Schema["SessionLorebookListOut"]>(r)),
  switchSessionGreeting: (
    sessionId: string,
    body: SessionGreetingSwitchIn,
  ) =>
    fetch(`/api/sessions/${sessionId}/greeting`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => readJson<SessionGreetingSwitchOut>(r)),
  listMessages: (sessionId: string) =>
    fetch(`/api/sessions/${sessionId}/messages`).then((r) => readJson<{ items: Message[] }>(r)),
  listLogs: (sessionId: string) =>
    fetch(`/api/logs?session_id=${encodeURIComponent(sessionId)}`).then((r) =>
      readJson<{ items: LogRow[] }>(r),
    ),
  getLog: (logId: string) =>
    fetch(`/api/logs/${logId}`).then((r) => readJson<LogDetail>(r)),
  stop: (sessionId: string) =>
    fetch(`/api/sessions/${sessionId}/stop`, { method: "POST" }).then((r) =>
      readJson<{ cancelling: boolean }>(r),
    ),
  listRuns: (sessionId: string, userMessageId?: string) => fetch(`/api/sessions/${sessionId}/runs${userMessageId ? `?user_message_id=${encodeURIComponent(userMessageId)}` : ""}`).then((r) => readJson<{ items: Run[] }>(r)),
  getRunTrace: (sessionId: string, runId: string) => fetch(`/api/sessions/${sessionId}/runs/${runId}/trace`).then((r) => readJson<RunTrace>(r)),
  getRunEvent: (sessionId: string, runId: string, eventId: number) => fetch(`/api/sessions/${sessionId}/runs/${runId}/trace/${eventId}`).then((r) => readJson<RunEvent>(r)),
  getSessionDocument: async (sessionId: string) => {
    const response = await fetch(`/api/sessions/${sessionId}/context/messages`);
    if (!response.ok) await readJson<never>(response);
    return response.text();
  },
  editDocumentMessage: (sessionId: string, messageId: string, body: DocumentMessagePatch) =>
    fetch(`/api/sessions/${sessionId}/context/messages/${messageId}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<Schema["DocumentMessageOut"]>(r)),
  patchMessage: (sessionId: string, messageId: string, body: { selected?: boolean; excluded?: boolean }) =>
    fetch(`/api/sessions/${sessionId}/messages/${messageId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => readJson<Message>(r)),
  deleteMessage: (sessionId: string, messageId: string) =>
    fetch(`/api/sessions/${sessionId}/messages/${messageId}`, { method: "DELETE" }).then((r) => readJson<MessageDeletion>(r)),
  clearMessages: (sessionId: string) =>
    fetch(`/api/sessions/${sessionId}/messages`, { method: "DELETE" }).then((r) => readJson<SessionClear>(r)),
  previewSessionReplace: (sessionId: string, body: SessionReplacePreviewIn) =>
    fetch(`/api/sessions/${sessionId}/replace/preview`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<SessionReplacePreview>(r)),
  applySessionReplace: (sessionId: string, body: SessionReplaceApplyIn) =>
    fetch(`/api/sessions/${sessionId}/replace`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<SessionReplaceApply>(r)),
  contextPreview: (sessionId: string, text: string, direction = "") => fetch(`/api/sessions/${sessionId}/context/preview`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, ...(direction.trim() ? { direction: direction.trim() } : {}) }) }).then((r) => readJson<ContextPreview>(r)),
  summarize: (
    sessionId: string,
    options?: number | { keep_turns?: number; chunk_turns?: number; action?: "rolling" | "chunk" | "chunk_all" },
  ) => {
    const payload =
      typeof options === "number"
        ? { request_id: randomUuid(), keep_turns: options }
        : { request_id: randomUuid(), ...(options ?? {}) };
    return fetch(`/api/sessions/${sessionId}/context/summarize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).then((r) => readJson<Run>(r));
  },
  stopSummary: (sessionId: string) =>
    fetch(`/api/sessions/${sessionId}/context/summarize/stop`, { method: "POST" }).then((r) =>
      readJson<{ cancelling: boolean }>(r),
    ),
  recomputeSummaryChunk: (sessionId: string, chunkId: string) =>
    fetch(`/api/sessions/${sessionId}/context/chunks/${encodeURIComponent(chunkId)}/recompute`, {
      method: "POST",
    }).then((r) => readJson<Run>(r)),
  patchSummaryChunk: (
    sessionId: string,
    chunkId: string,
    body: Schema["SummaryChunkPatchIn"],
  ) =>
    fetch(`/api/sessions/${sessionId}/context/chunks/${encodeURIComponent(chunkId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => readJson<Session>(r)),
  deleteSummaryChunk: (sessionId: string, chunkId: string, deleteLoreEntries = false) =>
    fetch(
      `/api/sessions/${sessionId}/context/chunks/${encodeURIComponent(chunkId)}${deleteLoreEntries ? "?delete_lore_entries=true" : ""}`,
      { method: "DELETE" },
    ).then((r) => readJson<Session>(r)),
  previewChunkArchive: (sessionId: string, chunkId: string, splitTopics = false) =>
    fetch(`/api/sessions/${sessionId}/context/chunks/${encodeURIComponent(chunkId)}/archive/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ split_topics: splitTopics }),
    }).then((r) => readJson<ChunkArchivePreviewOut>(r)),
  commitChunkArchive: (
    sessionId: string,
    chunkId: string,
    body: Schema["ChunkArchiveCommitIn"],
  ) =>
    fetch(`/api/sessions/${sessionId}/context/chunks/${encodeURIComponent(chunkId)}/archive/commit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => readJson<ChunkArchiveCommitOut>(r)),
  restoreSummarySnapshot: (sessionId: string, snapshotId: string) =>
    fetch(`/api/sessions/${sessionId}/context/summary-history/${encodeURIComponent(snapshotId)}/restore`, {
      method: "POST",
    }).then((r) => readJson<SummaryRestoreOut>(r)),
  deleteSummarySnapshot: (sessionId: string, snapshotId: string) =>
    fetch(`/api/sessions/${sessionId}/context/summary-history/${encodeURIComponent(snapshotId)}`, {
      method: "DELETE",
    }).then((r) => readJson<Session>(r)),
  migrateProvider: (id: string, target_provider_id: string, model: string) => fetch(`/api/providers/${id}/migrate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ target_provider_id, model }) }).then((r) => readJson<{ migrated: number }>(r)),
  getGlobalMacros: () =>
    fetch("/api/settings/macros").then((r) => readJson<{ macros: Record<string, string> }>(r)),
  getMacroHints: () =>
    fetch("/api/settings/macro-hints").then((r) => readJson<{ items: MacroHint[] }>(r)),
  putGlobalMacros: (macros: Record<string, string>) =>
    fetch("/api/settings/macros", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ macros }),
    }).then((r) => readJson<{ macros: Record<string, string> }>(r)),
  getPreferences: () =>
    fetch("/api/settings/preferences").then((r) => readJson<Preferences>(r)),
  putPreferences: (body: number | PreferencesPatch) =>
    fetch("/api/settings/preferences", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(typeof body === "number" ? { log_retention_turns: body } : body),
    }).then((r) => readJson<Preferences>(r)),
  getIdentity: () =>
    fetch("/api/settings/identity").then((r) =>
      readJson<{
        user_name: string;
        characters: { name: string; profile: string }[];
        char_names: string[];
      }>(r),
    ),
  putIdentity: (user_name: string, characters: { name: string; profile: string }[]) =>
    fetch("/api/settings/identity", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ user_name, characters }),
    }).then((r) =>
      readJson<{
        user_name: string;
        characters: { name: string; profile: string }[];
        char_names: string[];
      }>(r),
    ),
};

export const presetsApi = {
  fields: () => fetch("/api/presets/fields").then((r) => readJson<Schema["PresetFieldList"]>(r)),
  list: () => fetch("/api/presets").then((r) => readJson<{ items: PresetSummary[] }>(r)),
  create: (name: string) =>
    fetch("/api/presets/new", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    }).then((r) => readJson<PresetSummary>(r)),
  importPreset: (payload: unknown, name?: string) =>
    fetch(`/api/presets/import${name ? `?name=${encodeURIComponent(name)}` : ""}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).then((r) => readJson<PresetSummary>(r)),
  delete: async (presetId: string) => {
    const response = await fetch(`/api/presets/${presetId}`, { method: "DELETE" });
    if (!response.ok) await readJson<never>(response);
  },
  detail: (presetId: string) =>
    fetch(`/api/presets/${presetId}`).then((r) => readJson<PresetDetail>(r)),
  preview: (
    presetId: string,
    body: { seed?: number | null; overrides?: Record<string, boolean>; include_traces?: boolean; preview_guidance?: boolean },
  ) =>
    fetch(`/api/presets/${presetId}/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => readJson<PreviewOut>(r)),
  previewSpec: (
    spec: unknown,
    body: { seed?: number | null; overrides?: Record<string, boolean>; include_traces?: boolean; preview_guidance?: boolean },
  ) =>
    fetch("/api/presets/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spec, ...body }),
    }).then((r) => readJson<PreviewOut>(r)),
  saveVersion: (presetId: string, spec: unknown, name?: string) =>
    fetch("/api/presets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ preset_id: presetId, spec, name }),
    }).then((r) => readJson<PresetSummary>(r)),
  duplicate: (presetId: string, name?: string) =>
    fetch(`/api/presets/${presetId}/duplicate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    }).then((r) => readJson<PresetSummary>(r)),
  versions: (presetId: string) =>
    fetch(`/api/presets/${presetId}/versions`).then((r) => readJson<{ items: PresetSummary[] }>(r)),
  exportSt: (presetId: string) =>
    fetch(`/api/presets/${presetId}/export/st`).then((r) =>
      readJson<Record<string, unknown>>(r),
    ),
};

export const lorebooksApi = {
  list: (params?: { scope?: string; owner_id?: string }) => {
    const qs = new URLSearchParams();
    if (params?.scope) qs.set("scope", params.scope);
    if (params?.owner_id) qs.set("owner_id", params.owner_id);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return fetch(`/api/lorebooks${suffix}`).then((r) => readJson<Schema["LorebookListOut"]>(r));
  },
  get: (id: string) => fetch(`/api/lorebooks/${id}`).then((r) => readJson<LorebookDetail>(r)),
  create: (body: Schema["LorebookIn"]) =>
    fetch("/api/lorebooks", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<LorebookDetail>(r)),
  update: (id: string, body: Schema["LorebookPatch"]) =>
    fetch(`/api/lorebooks/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<LorebookDetail>(r)),
  delete: async (id: string) => {
    const response = await fetch(`/api/lorebooks/${id}`, { method: "DELETE" });
    if (!response.ok) await readJson<never>(response);
  },
  importSt: (payload: unknown, params?: { name?: string; scope?: string; owner_id?: string }) => {
    const qs = new URLSearchParams();
    if (params?.name) qs.set("name", params.name);
    if (params?.scope) qs.set("scope", params.scope);
    if (params?.owner_id) qs.set("owner_id", params.owner_id);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return fetch(`/api/lorebooks/import${suffix}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    }).then((r) => readJson<LorebookDetail>(r));
  },
  addEntry: (lorebookId: string, body: LoreEntryIn) =>
    fetch(`/api/lorebooks/${lorebookId}/entries`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<LoreEntry>(r)),
  updateEntry: (lorebookId: string, entryId: string, body: LoreEntryPatch) =>
    fetch(`/api/lorebooks/${lorebookId}/entries/${entryId}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<LoreEntry>(r)),
  deleteEntry: async (lorebookId: string, entryId: string) => {
    const response = await fetch(`/api/lorebooks/${lorebookId}/entries/${entryId}`, { method: "DELETE" });
    if (!response.ok) await readJson<never>(response);
  },
  batchToggleEntries: (lorebookId: string, enabled: boolean) =>
    fetch(`/api/lorebooks/${lorebookId}/entries/batch-toggle`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }),
    }).then((r) => readJson<{ updated: number }>(r)),
  test: (lorebookId: string, body: Schema["LorebookTestIn"]) =>
    fetch(`/api/lorebooks/${lorebookId}/test`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<LorebookTestOut>(r)),
};

export const regexRulesApi = {
  list: (params?: { owner_kind?: string; owner_id?: string; folder?: string }) => {
    const qs = new URLSearchParams();
    if (params?.owner_kind) qs.set("owner_kind", params.owner_kind);
    if (params?.owner_id) qs.set("owner_id", params.owner_id);
    if (params?.folder !== undefined) qs.set("folder", params.folder);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return fetch(`/api/regex-rules${suffix}`).then((r) => readJson<Schema["RegexRuleListOut"]>(r));
  },
  create: (body: RegexRuleIn) =>
    fetch("/api/regex-rules", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<RegexRuleItem>(r)),
  update: (id: string, body: RegexRulePatch) =>
    fetch(`/api/regex-rules/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<RegexRuleItem>(r)),
  delete: async (id: string) => {
    const response = await fetch(`/api/regex-rules/${id}`, { method: "DELETE" });
    if (!response.ok) await readJson<never>(response);
  },
  importSt: (payload: unknown, params?: { owner_kind?: string; owner_id?: string; folder?: string }) => {
    const qs = new URLSearchParams();
    if (params?.owner_kind) qs.set("owner_kind", params.owner_kind);
    if (params?.owner_id) qs.set("owner_id", params.owner_id);
    if (params?.folder) qs.set("folder", params.folder);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return fetch(`/api/regex-rules/import${suffix}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    }).then((r) => readJson<Schema["RegexRuleListOut"]>(r));
  },
  toggleFolder: (body: Schema["RegexFolderToggleIn"]) =>
    fetch("/api/regex-rules/folder-toggle", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<{ updated: number }>(r)),
  test: (body: Schema["RegexTestIn"]) =>
    fetch("/api/regex-rules/test", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => readJson<Schema["RegexTestOut"]>(r)),
};

export const variablesApi = {
  get: (sessionId: string) =>
    fetch(`/api/sessions/${sessionId}/variables`).then((r) => readJson<SessionVariables>(r)),
  put: (sessionId: string, variables: Record<string, unknown>, merge = false) =>
    fetch(`/api/sessions/${sessionId}/variables`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ variables, merge }),
    }).then((r) => readJson<SessionVariables>(r)),
  restore: (sessionId: string, messageId: string) =>
    fetch(`/api/sessions/${sessionId}/variables/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message_id: messageId }),
    }).then((r) => readJson<SessionVariables>(r)),
};

export const importApi = {
  inspect: (file: File) =>
    fetch(`/api/import/inspect?filename=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: file,
    }).then((r) => readJson<ImportInspectOut>(r)),
  commit: (file: File, name?: string) => {
    const qs = new URLSearchParams({ filename: file.name });
    if (name && name.trim()) qs.set("name", name.trim());
    return fetch(`/api/import/commit?${qs.toString()}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: file,
    }).then((r) => readJson<ImportCommitOut>(r));
  },
};

export const authApi = {
  status: () => fetch("/api/auth/status").then((r) => readJson<AuthStatus>(r)),
  login: (password: string) =>
    fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    }).then((r) => readJson<AuthLoginOut>(r)),
  logout: () =>
    fetch("/api/auth/logout", { method: "POST" }).then((r) => readJson<AuthStatus>(r)),
};

export const backupApi = {
  info: () => fetch("/api/backup/info").then((r) => readJson<BackupInfo>(r)),
};

export type ToolCallEvent = { id: string; name: string; args?: Record<string, unknown> | null };
export type InputSavedEvent = { request_id: string; user_message_id: string; reused: boolean };
export type ToolResultEvent = {
  id: string;
  ok: boolean;
  mode: string;
  chars: number;
  warn?: string;
  message_id?: string;
};

export type MetaEvent = {
  turn: number;
  provider?: string | null;
  model?: string;
  warnings?: string[];
  protocol?: string;
  request_id?: string;
  started_at?: number;
  user_message_id?: string;
  kind?: string;
};

export type StreamHandlers = {
  onInputSaved?: (payload: InputSavedEvent) => void;
  onReplyCommitted?: (payload: { message_id: string; reused: boolean }) => void;
  onReplyPreview?: (payload: { text: string; reset?: boolean }) => void;
  onReasoningPreview?: (payload: { text: string; reset?: boolean }) => void;
  onModelRequest?: (payload: { id: string; stage: string; model: string }) => void;
  onActivity?: () => void;
  onMeta?: (payload: MetaEvent) => void;
  onDelta?: (text: string) => void;
  onUsage?: (usage: { prompt_tokens?: number; completion_tokens?: number }) => void;
  onDone?: (payload: { message_id: string; cancelled: boolean }) => void;
  onError?: (payload: { code: string; message: string }) => void;
  onToolCall?: (payload: ToolCallEvent) => void;
  onToolResult?: (payload: ToolResultEvent) => void;
};

/** POST + ReadableStream (EventSource cannot POST). Parses `event:`/`data:` frames. */
export async function streamSse(
  url: string,
  body: unknown,
  handlers: StreamHandlers,
  method: "POST" | "GET" = "POST",
): Promise<void> {
  const response = await fetch(url, {
    method,
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });

  if (!response.ok || !response.body) {
    if (!response.ok) await readJson<never>(response);
    throw new Error("服务器未返回可读取的响应流");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let terminal = false;

  const dispatch = (block: string) => {
    let event = "message";
    let data = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data += line.slice(5).trim();
    }
    if (!data) return;
    const payload = JSON.parse(data) as Record<string, unknown>;
    if (event !== "delta" && event !== "reply_preview" && event !== "reasoning_preview") handlers.onActivity?.();
    if (event === "input_saved" || event === "document_written") handlers.onInputSaved?.(payload as never);
    else if (event === "reply_committed") handlers.onReplyCommitted?.(payload as never);
    else if (event === "reply_preview") handlers.onReplyPreview?.(payload as never);
    else if (event === "reasoning_preview") handlers.onReasoningPreview?.(payload as never);
    else if (event === "model_request") handlers.onModelRequest?.(payload as never);
    else if (event === "meta") handlers.onMeta?.(payload as never);
    else if (event === "delta") handlers.onDelta?.(String(payload.text ?? ""));
    else if (event === "usage") handlers.onUsage?.(payload as never);
    else if (event === "done") { terminal = true; handlers.onDone?.(payload as never); }
    else if (event === "error") { terminal = true; handlers.onError?.(payload as never); }
    else if (event === "tool_call") handlers.onToolCall?.(payload as never);
    else if (event === "tool_result") handlers.onToolResult?.(payload as never);
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let separator = /\r?\n\r?\n/.exec(buffer);
    while (separator) {
      const block = buffer.slice(0, separator.index);
      buffer = buffer.slice(separator.index + separator[0].length);
      if (block.trim()) dispatch(block);
      separator = /\r?\n\r?\n/.exec(buffer);
    }
  }
  buffer += decoder.decode();
  reader.releaseLock();
  if (buffer.trim()) dispatch(buffer);
  if (!terminal) throw new Error("连接已中断，回复可能不完整。请检查网络后重试。");
}
