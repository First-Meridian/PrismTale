import type { components, paths } from "./schema";

/** Types generated from the FastAPI document. Never hand-write API shapes. */
export type Schema = components["schemas"];

export type Provider = Schema["ProviderOut"];
export type ProviderList = Schema["ProviderList"];
export type Session = Schema["SessionOut"];
export type SessionList = Schema["SessionList"];
export type Message = Schema["MessageOut"];
export type MessageList = Schema["MessageList"];
export type LogRow = Schema["LogOut"];
export type LogList = Schema["LogList"];
export type LogDetail = Schema["LogDetail"];
export type ChatIn = Schema["ChatIn"];
export type RegenerateIn = Schema["RegenerateIn"];
export type PresetSyncStatus = Schema["PresetSyncStatusOut"];
export type PresetSyncChange = Schema["PresetSyncChange"];
export type SessionReplacePreview = Schema["SessionReplacePreviewOut"];
export type SessionReplaceApply = Schema["SessionReplaceApplyOut"];
export type SamplingSettings = Schema["SamplingSettings"];
export type SessionCharacterItem = Schema["SessionCharacterItem"];
export type SessionCharactersUpdateIn = Schema["SessionCharactersUpdateIn"];
export type SessionSearchHit = Schema["SessionSearchHit"];
export type SessionClear = Schema["SessionClearOut"];
export type Preferences = Schema["PreferencesOut"];

export type PresetSummary = Schema["PresetSummary"];
export type PresetDetail = Schema["PresetDetail"];
export type PresetList = Schema["PresetList"];
export type PreviewIn = Schema["PreviewIn"];
export type PreviewOut = Schema["PreviewOut"];
export type PreviewMessage = Schema["PreviewMessage"];
export type PreviewReport = Schema["PreviewReport"];
export type ReportRow = Schema["ReportRow"];

export type ApiPaths = paths;

/** SSE frames are not expressible in OpenAPI; they are pinned in ARCHITECTURE §6.2. */
export type StreamEvent = "meta" | "delta" | "usage" | "done" | "error"
  | "document_written" | "reply_preview" | "reply_committed"
  | "model_request" | "model_response" | "tool_call" | "tool_result" | "stop_requested";
