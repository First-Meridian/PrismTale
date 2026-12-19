import type { TurnState } from "../stores/stream";

export type SidebarStatus = "idle" | "generating" | "completed";

export type CompletedEntry = {
  seen: boolean;
};

export type SidebarTrackerState = {
  runningIds: Set<string>;
  completed: Record<string, CompletedEntry>;
};

export type SidebarSessionSnapshot = {
  id: string;
  active_run?: boolean;
  last_run_status?: string | null;
};

export function createSidebarTracker(): SidebarTrackerState {
  return { runningIds: new Set(), completed: {} };
}

/**
 * Compact selector signature for `useStreamStore`: changes ONLY when a session's
 * lifecycle status changes (start / finish / phase / commit / error), ignoring 60fps
 * streaming text deltas so the sidebar never re-renders per token.
 */
export function streamStatusSignature(state: { turns: Record<string, TurnState> }): string {
  const keys = Object.keys(state.turns);
  if (keys.length === 0) return "";
  keys.sort();
  return keys
    .map((id) => {
      const t = state.turns[id];
      return `${id}:${t.running ? "1" : "0"}:${t.phase ?? ""}:${t.committedReplyId ?? ""}:${t.error ? "1" : "0"}`;
    })
    .join("|");
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function completedEqual(a: Record<string, CompletedEntry>, b: Record<string, CompletedEntry>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!b[key] || a[key].seen !== b[key].seen) return false;
  }
  return true;
}

export function reconcileSidebarTracker(
  prev: SidebarTrackerState,
  {
    turns,
    sessions,
    currentId,
  }: {
    turns: Record<string, TurnState>;
    sessions: SidebarSessionSnapshot[];
    currentId: string | null;
  },
): SidebarTrackerState {
  const nextRunningIds = new Set<string>();
  const sessionById = new Map<string, SidebarSessionSnapshot>();

  for (const session of sessions) {
    sessionById.set(session.id, session);
    if (session.active_run) {
      nextRunningIds.add(session.id);
    }
  }
  for (const [id, turn] of Object.entries(turns)) {
    if (turn?.running) {
      nextRunningIds.add(id);
    }
  }

  const nextCompleted: Record<string, CompletedEntry> = { ...prev.completed };

  // 1. Starting a generation clears any prior completion indicator on that session:
  for (const runningId of nextRunningIds) {
    delete nextCompleted[runningId];
  }

  // 2. Sessions that just transitioned from running -> idle become "completed" if they succeeded:
  for (const wasRunningId of prev.runningIds) {
    if (nextRunningIds.has(wasRunningId)) continue;
    const turn = turns[wasRunningId];
    const serverSession = sessionById.get(wasRunningId);
    const succeeded = turn
      ? turn.phase === "done" && !turn.error
      : serverSession?.last_run_status === "done";
    if (succeeded) {
      nextCompleted[wasRunningId] = { seen: currentId === wasRunningId };
    }
  }

  // 3. Route awareness:
  //    - Opening a background-completed session marks it seen while keeping the badge visible in view.
  //    - Navigating away from an already-seen completed session clears the badge so old rows stay clean.
  for (const [id, entry] of Object.entries(nextCompleted)) {
    if (id === currentId && !entry.seen) {
      nextCompleted[id] = { seen: true };
    } else if (id !== currentId && entry.seen) {
      delete nextCompleted[id];
    }
  }

  if (setsEqual(prev.runningIds, nextRunningIds) && completedEqual(prev.completed, nextCompleted)) {
    return prev;
  }
  return { runningIds: nextRunningIds, completed: nextCompleted };
}

export function getSidebarSessionStatus(
  tracker: SidebarTrackerState,
  sessionId: string,
  activeRun?: boolean,
): SidebarStatus {
  if (tracker.runningIds.has(sessionId) || activeRun) return "generating";
  if (tracker.completed[sessionId]) return "completed";
  return "idle";
}
