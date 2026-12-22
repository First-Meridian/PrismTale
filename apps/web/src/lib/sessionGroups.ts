import type { Session } from "./api";

export type SessionGroupKey = "pinned" | "today" | "week" | "earlier";

export interface SessionGroup {
  key: SessionGroupKey;
  label: string;
  items: Session[];
}

function toEpochMs(timestamp: number): number {
  return timestamp > 1e11 ? timestamp : timestamp * 1000;
}

/**
 * Group sessions into Pinned / Today / Last 7 Days / Earlier while preserving
 * the server's relative ordering inside each bucket.
 */
export function groupSessionsByDate(sessions: Session[], now: Date = new Date()): SessionGroup[] {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfWeek = startOfToday - 6 * 24 * 60 * 60 * 1000;

  const pinned: Session[] = [];
  const today: Session[] = [];
  const week: Session[] = [];
  const earlier: Session[] = [];

  for (const session of sessions) {
    if (session.pinned) {
      pinned.push(session);
      continue;
    }
    const ts = typeof session.created_at === "number" ? toEpochMs(session.created_at) : 0;
    if (ts >= startOfToday) {
      today.push(session);
    } else if (ts >= startOfWeek) {
      week.push(session);
    } else {
      earlier.push(session);
    }
  }

  const groups: SessionGroup[] = [];
  if (pinned.length > 0) groups.push({ key: "pinned", label: "置顶", items: pinned });
  if (today.length > 0) groups.push({ key: "today", label: "今天", items: today });
  if (week.length > 0) groups.push({ key: "week", label: "最近 7 天", items: week });
  if (earlier.length > 0) groups.push({ key: "earlier", label: "更早", items: earlier });
  return groups;
}
