import type { TurnState } from "../stores/stream.ts";
import type { NotificationOutcome } from "./notificationSound.ts";

export type SessionRunSnapshot = {
  id: string;
  active_run?: boolean;
  last_run_status?: string | null;
};

export type LocalStartSignal = {
  seq: number;
  sessionId: string;
};

export type LocalCompletionSignal = {
  seq: number;
  sessionId: string;
  requestId?: string;
  outcome: NotificationOutcome;
};

export type GenerationSoundTracker = {
  lastLocalSeq: number;
  lastStartedSeq: number;
  serverActiveIds: Set<string>;
  locallyHandledAt: Map<string, number>;
};

/** Grace window to ignore stale in-flight `/api/sessions` polls after a local turn already finished. */
export const LOCAL_POLL_GRACE_MS = 5_000;

export function createGenerationSoundTracker(): GenerationSoundTracker {
  return {
    lastLocalSeq: 0,
    lastStartedSeq: 0,
    serverActiveIds: new Set(),
    locallyHandledAt: new Map(),
  };
}

export function classifyRunStatus(status?: string | null): NotificationOutcome | null {
  if (status === "done") return "success";
  if (status === "error" || status === "blocked" || status === "interrupted") return "error";
  return null;
}

export function recordLocalStart(
  prev: GenerationSoundTracker,
  started: LocalStartSignal | null | undefined,
): GenerationSoundTracker {
  if (!started || started.seq <= prev.lastStartedSeq) return prev;
  const nextHandled = new Map(prev.locallyHandledAt);
  nextHandled.delete(started.sessionId);
  return {
    ...prev,
    lastStartedSeq: started.seq,
    locallyHandledAt: nextHandled,
  };
}

export function recordLocalCompletion(
  prev: GenerationSoundTracker,
  completion: LocalCompletionSignal | null | undefined,
  nowMs: number,
): { tracker: GenerationSoundTracker; outcome: NotificationOutcome | null } {
  if (!completion || completion.seq <= prev.lastLocalSeq) {
    return { tracker: prev, outcome: null };
  }
  const nextHandled = new Map(prev.locallyHandledAt);
  nextHandled.set(completion.sessionId, nowMs);
  return {
    tracker: {
      ...prev,
      lastLocalSeq: completion.seq,
      locallyHandledAt: nextHandled,
    },
    outcome: completion.outcome,
  };
}

export function reconcileServerSessions(
  prev: GenerationSoundTracker,
  sessions: readonly SessionRunSnapshot[],
  localTurns: Record<string, TurnState | undefined>,
  nowMs: number,
): { tracker: GenerationSoundTracker; outcome: NotificationOutcome | null } {
  const nextServerActiveIds = new Set<string>();
  const sessionById = new Map<string, SessionRunSnapshot>();

  for (const session of sessions) {
    sessionById.set(session.id, session);
    if (session.active_run) {
      nextServerActiveIds.add(session.id);
    }
  }

  const nextHandled = new Map(prev.locallyHandledAt);

  // If a session re-enters server active state well after a previous local completion,
  // it represents a new run (e.g. triggered from another tab or device), so stop suppressing it.
  for (const activeId of nextServerActiveIds) {
    if (!prev.serverActiveIds.has(activeId)) {
      const handledAt = nextHandled.get(activeId);
      if (handledAt !== undefined && nowMs - handledAt > LOCAL_POLL_GRACE_MS) {
        nextHandled.delete(activeId);
      }
    }
  }

  let outcome: NotificationOutcome | null = null;

  for (const wasActiveId of prev.serverActiveIds) {
    if (nextServerActiveIds.has(wasActiveId)) continue;
    // Still actively streaming locally in this tab: local finish will emit the sound.
    if (localTurns[wasActiveId]?.running) continue;
    // Already notified locally when the local SSE stream finished: consume suppression once.
    if (nextHandled.has(wasActiveId)) {
      nextHandled.delete(wasActiveId);
      continue;
    }
    const serverStatus = sessionById.get(wasActiveId)?.last_run_status;
    const classified = classifyRunStatus(serverStatus);
    if (classified === "error") {
      outcome = "error";
    } else if (classified === "success" && outcome !== "error") {
      outcome = "success";
    }
  }

  // Prune expired local suppression markers for sessions no longer active on the server.
  for (const [id, handledAt] of nextHandled) {
    if (!nextServerActiveIds.has(id) && nowMs - handledAt > LOCAL_POLL_GRACE_MS) {
      nextHandled.delete(id);
    }
  }

  return {
    tracker: {
      ...prev,
      serverActiveIds: nextServerActiveIds,
      locallyHandledAt: nextHandled,
    },
    outcome,
  };
}
