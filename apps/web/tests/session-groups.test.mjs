import assert from "node:assert/strict";
import test from "node:test";
import { groupSessionsByDate } from "../src/lib/sessionGroups.ts";

const makeSession = (id, created_at, pinned = false) => ({
  id,
  title: id,
  model: "gpt-test",
  created_at,
  pinned,
  active_run: false,
  active_lorebook_count: 0,
  has_preset: false,
  mode: "plain",
  protocol: "tool_context",
  stream: true,
  user_name: "用户",
});

test("groupSessionsByDate buckets pinned, today, last 7 days, and earlier in order", () => {
  const now = new Date(2026, 4, 15, 14, 30, 0); // 2026-05-15 14:30 local
  const todaySec = Math.floor(new Date(2026, 4, 15, 9, 0, 0).getTime() / 1000);
  const threeDaysAgoMs = new Date(2026, 4, 12, 18, 0, 0).getTime();
  const tenDaysAgoSec = Math.floor(new Date(2026, 4, 5, 10, 0, 0).getTime() / 1000);

  const sessions = [
    makeSession("s-pinned-old", tenDaysAgoSec, true),
    makeSession("s-today-1", todaySec, false),
    makeSession("s-week-1", threeDaysAgoMs, false),
    makeSession("s-earlier-1", tenDaysAgoSec, false),
    makeSession("s-pinned-today", todaySec, true),
  ];

  const groups = groupSessionsByDate(sessions, now);
  assert.deepEqual(
    groups.map((g) => ({ key: g.key, label: g.label, ids: g.items.map((i) => i.id) })),
    [
      { key: "pinned", label: "置顶", ids: ["s-pinned-old", "s-pinned-today"] },
      { key: "today", label: "今天", ids: ["s-today-1"] },
      { key: "week", label: "最近 7 天", ids: ["s-week-1"] },
      { key: "earlier", label: "更早", ids: ["s-earlier-1"] },
    ],
  );
});

test("groupSessionsByDate omits empty buckets", () => {
  const now = new Date(2026, 4, 15, 14, 30, 0);
  const todaySec = Math.floor(new Date(2026, 4, 15, 8, 0, 0).getTime() / 1000);
  const groups = groupSessionsByDate([makeSession("only-today", todaySec, false)], now);
  assert.deepEqual(groups.map((g) => g.key), ["today"]);
});
