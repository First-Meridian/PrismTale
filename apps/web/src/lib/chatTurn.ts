import type { QueryClient } from "@tanstack/react-query";
import { api, ApiError, streamSse, type Message, type Run } from "./api";
import { randomUuid } from "./ids";
import { useStreamStore } from "../stores/stream";

type TurnInput = {
  text?: string;
  direction?: string;
  messageId?: string;
  continueMessageId?: string;
  instruction?: string;
  includeDraft?: boolean;
  baselineSeq?: number;
  retryOf?: string;
  resumeId?: string;
  resendPending?: boolean;
};
export const activeRun = (status: string) => ["preparing", "running", "stopping"].includes(status);
type PendingRequest = { id: string; body: unknown; kind: string };
const pendingRequests = new Map<string, PendingRequest>();
function pendingRequest(sessionId: string): PendingRequest | null {
  if (pendingRequests.has(sessionId)) return pendingRequests.get(sessionId)!;
  try { return JSON.parse(localStorage.getItem(`app-pending-run-${sessionId}`) || "null") as PendingRequest | null; }
  catch { return null; }
}
export const hasPendingRun = (sessionId: string) => Boolean(pendingRequest(sessionId));
export function forgetPendingTurn(sessionId: string) {
  pendingRequests.delete(sessionId);
  try { localStorage.removeItem(`app-pending-run-${sessionId}`); } catch { /* Storage may be disabled. */ }
}

// Home and an existing conversation use the same stream lifecycle.
export async function runChatTurn(
  queryClient: QueryClient,
  sessionId: string,
  { text, direction, messageId, continueMessageId, instruction, includeDraft = true, baselineSeq = 0, retryOf, resumeId, resendPending }: TurnInput,
) {
  const stream = useStreamStore.getState();
  if (stream.turns[sessionId]?.running) return;
  const previous = stream.turns[sessionId];
  const pendingKey = `app-pending-run-${sessionId}`;
  const pending = resendPending ? pendingRequest(sessionId) : null;
  const requestId = resumeId ?? pending?.id ?? randomUuid();
  const cleanDirection = direction?.trim();
  const cleanInstruction = instruction?.trim();
  const body = pending?.body ?? (continueMessageId
    ? {
        message_id: continueMessageId,
        request_id: requestId,
        ...(cleanInstruction ? { instruction: cleanInstruction } : {}),
      }
    : messageId
      ? {
          message_id: messageId,
          request_id: requestId,
          ...(cleanInstruction ? { instruction: cleanInstruction, include_draft: includeDraft } : {}),
        }
      : {
          text: text ?? "",
          retry_of: retryOf,
          request_id: requestId,
          ...(cleanDirection ? { direction: cleanDirection } : {}),
        });
  const kind = pending?.kind ?? (continueMessageId ? "continue" : messageId ? "regenerate" : "chat");
  const knownRun = queryClient.getQueryData<{ items: Run[] }>(["runs", sessionId])?.items.find((run) => run.id === (resumeId ?? retryOf));
  const originalId = continueMessageId ?? messageId ?? ((pending?.kind === "regenerate" || pending?.kind === "continue") ? (pending.body as { message_id?: string }).message_id : undefined);
  const cachedItems = queryClient.getQueryData<{ items: Message[] }>(["messages", sessionId])?.items;
  const targetMsg = originalId ? cachedItems?.find((message) => message.id === originalId) : undefined;
  const inferredUserId = targetMsg
    ? targetMsg.reply_to_id ||
      [...(cachedItems ?? [])].reverse().find((m) => m.role === "user" && m.seq < targetMsg.seq)?.id ||
      targetMsg.id
    : undefined;
  const userMessageId = inferredUserId ?? knownRun?.user_message_id
    ?? (retryOf === previous?.requestId ? previous?.userMessageId : undefined);
  const resolvedKind = (knownRun?.kind === "regenerate" || knownRun?.kind === "continue")
    ? knownRun.kind
    : (retryOf === previous?.requestId && (previous?.kind === "regenerate" || previous?.kind === "continue"))
      ? previous.kind
      : kind;
  stream.start(sessionId, text, originalId, {
    baselineSeq,
    requestId,
    phase: "preparing",
    userMessageId,
    pendingDirection: cleanDirection ?? "",
    kind: resolvedKind,
  });
  if (!resumeId) {
    pendingRequests.set(sessionId, { id: requestId, body, kind });
    try { localStorage.setItem(pendingKey, JSON.stringify({ id: requestId, body, kind })); } catch { /* Keep identity in memory if storage is full. */ }
  }
  let terminal = false;
  try {
    await streamSse(
      resumeId ? `/api/sessions/${sessionId}/runs/${resumeId}/events` : `/api/sessions/${sessionId}/${kind}`,
      body,
      {
        onActivity: () => { void queryClient.invalidateQueries({ queryKey: ["run-trace", sessionId, requestId] }); },
        onReplyCommitted: (payload) => {
          stream.patch(sessionId, { committedReplyId: payload.message_id, phase: "done" });
          stream.clearPreview(sessionId);
          void queryClient.invalidateQueries({ queryKey: ["messages", sessionId] });
          void queryClient.invalidateQueries({ queryKey: ["document", sessionId] });
          void queryClient.invalidateQueries({ queryKey: ["runs", sessionId] });
          void queryClient.invalidateQueries({ queryKey: ["session-variables", sessionId] });
        },
        onReplyPreview: (payload) => {
          const current = useStreamStore.getState().turns[sessionId];
          if (current.committedReplyId) return;
          stream.preview(sessionId, payload.text, payload.reset);
          stream.patch(sessionId, {
            phase: current.phase === "stopping" || current.phase === "writing_reply" ? current.phase : "streaming_reply" });
        },
        onReasoningPreview: (payload) => {
          const current = useStreamStore.getState().turns[sessionId];
          if (current.committedReplyId) return;
          stream.reasoningPreview(sessionId, payload.text, payload.reset);
          stream.patch(sessionId, {
            phase: current.phase === "stopping" || current.phase === "writing_reply" || current.phase === "streaming_reply" ? current.phase : "thinking" });
        },
        onModelRequest: () => {
          if (useStreamStore.getState().turns[sessionId]?.phase !== "stopping") {
            stream.patch(sessionId, { phase: "running" });
          }
        },
        onInputSaved: (payload) => {
          const stopping = useStreamStore.getState().turns[sessionId]?.phase === "stopping";
          stream.patch(sessionId, { inputSaved: payload, userMessageId: payload.user_message_id,
            phase: stopping ? "stopping" : "context_preparing" });
          void queryClient.invalidateQueries({ queryKey: ["messages", sessionId] });
          void queryClient.invalidateQueries({ queryKey: ["document", sessionId] });
          void queryClient.invalidateQueries({ queryKey: ["runs", sessionId] });
        },
        onMeta: (payload) => {
          const stopping = useStreamStore.getState().turns[sessionId]?.phase === "stopping";
          const current = useStreamStore.getState().turns[sessionId];
          stream.patch(sessionId, { warnings: payload.warnings ?? [],
            kind: (current.kind === "regenerate" || current.kind === "continue") ? current.kind : payload.kind ?? current.kind,
            userMessageId: payload.user_message_id ?? current.userMessageId,
            phase: stopping ? "stopping" : "requesting_model" });
          if (stopping) void api.stop(sessionId);
          void queryClient.invalidateQueries({ queryKey: ["runs", sessionId] });
          void queryClient.invalidateQueries({ queryKey: ["messages", sessionId] });
        },
        onDelta: (chunk) => stream.append(sessionId, chunk),
        onError: (payload) => { terminal = true; stream.patch(sessionId, { error: payload.message, phase: "error" }); },
        onDone: (payload) => {
          terminal = true;
          stream.patch(sessionId, { error: null, phase: payload.cancelled ? "cancelled" : "done" });
          if (payload.message_id) {
            stream.patch(sessionId, { committedReplyId: payload.message_id });
            stream.clearPreview(sessionId);
          }
        },
        onToolCall: (payload) => {
          const tools = useStreamStore.getState().turns[sessionId].tools;
          stream.patch(sessionId, { tools: [...tools, payload] });
          const current = useStreamStore.getState().turns[sessionId];
          if (current.phase !== "stopping") {
            stream.patch(sessionId, { phase: "writing_reply" });
          }
        },
        onToolResult: (payload) => {
          const tools = useStreamStore.getState().turns[sessionId].tools;
          stream.patch(sessionId, {
            tools: tools.map((row) => row.id === payload.id ? { ...row, ...payload } : row),
          });
          const current = useStreamStore.getState().turns[sessionId];
          if (current.phase !== "stopping" && payload.ok) {
            const tool = tools.find((row) => row.id === payload.id);
            if (tool?.name === "submit_reply" && payload.message_id) stream.patch(sessionId, { phase: "done" });
          }
        },
      },
      resumeId ? "GET" : "POST",
    );
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) terminal = true;
    stream.patch(sessionId, { error: error instanceof Error ? error.message : String(error), phase: "error" });
  } finally {
    await queryClient.invalidateQueries({ queryKey: ["messages", sessionId] });
    const latest = queryClient.getQueryData<{ items: Message[] }>(["messages", sessionId]);
    const state = useStreamStore.getState().turns[sessionId];
    if (state.error && text && !latest?.items.some((item) => item.role === "user" && item.seq > baselineSeq)) {
      stream.patch(sessionId, { failedInput: text, failedDirection: cleanDirection ?? "" });
    }
    await queryClient.invalidateQueries({ queryKey: ["runs", sessionId] });
    const runsState = queryClient.getQueryState?.(["runs", sessionId]);
    const runsAfter = runsState?.status === "error"
      ? undefined
      : queryClient.getQueryData<{ items: Run[] }>(["runs", sessionId])?.items;
    const stillActiveOnServer = !terminal && Boolean(
      runsAfter?.some((run) => run.id === requestId && activeRun(run.status)),
    );
    stream.finish(sessionId, { suppressNotification: stillActiveOnServer });
    if (terminal) {
      forgetPendingTurn(sessionId);
    }
    void queryClient.invalidateQueries({ queryKey: ["logs", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    void queryClient.invalidateQueries({ queryKey: ["session", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["context", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["run-trace", sessionId, requestId] });
    void queryClient.invalidateQueries({ queryKey: ["user-runs", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["document", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["session-variables", sessionId] });
  }
}
