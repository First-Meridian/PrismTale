import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_TURN } from "../src/stores/stream.ts";
import {
  createSidebarTracker,
  getSidebarSessionStatus,
  reconcileSidebarTracker,
  streamStatusSignature,
} from "../src/lib/sidebarSessionStatus.ts";

test("streamStatusSignature stays constant across streaming text deltas and changes only on lifecycle transitions", () => {
  const runningBase = { ...EMPTY_TURN, running: true, phase: "streaming_reply" };
  const sig1 = streamStatusSignature({ turns: { s1: { ...runningBase, text: "H", previewText: "H" } } });
  const sig2 = streamStatusSignature({ turns: { s1: { ...runningBase, text: "Hello world", previewText: "Hello world" } } });
  assert.equal(sig1, sig2);

  const sigDone = streamStatusSignature({
    turns: { s1: { ...EMPTY_TURN, running: false, phase: "done", committedReplyId: "m1" } },
  });
  assert.notEqual(sig1, sigDone);
});

test("active session transitions idle -> generating -> completed and clears once user navigates away", () => {
  const sessions = [{ id: "s1" }, { id: "s2" }];
  let tracker = createSidebarTracker();

  // 1. Idle initially:
  tracker = reconcileSidebarTracker(tracker, { turns: {}, sessions, currentId: "s1" });
  assert.equal(getSidebarSessionStatus(tracker, "s1"), "idle");

  // 2. Generating while viewing s1:
  tracker = reconcileSidebarTracker(tracker, {
    turns: { s1: { ...EMPTY_TURN, running: true, phase: "streaming_reply" } },
    sessions,
    currentId: "s1",
  });
  assert.equal(getSidebarSessionStatus(tracker, "s1"), "generating");

  // 3. Finishes while still viewing s1 -> shows completed badge immediately (and is StrictMode-idempotent):
  const doneTurns = { s1: { ...EMPTY_TURN, running: false, phase: "done", committedReplyId: "a1" } };
  tracker = reconcileSidebarTracker(tracker, { turns: doneTurns, sessions, currentId: "s1" });
  tracker = reconcileSidebarTracker(tracker, { turns: doneTurns, sessions, currentId: "s1" });
  assert.equal(getSidebarSessionStatus(tracker, "s1"), "completed");

  // 4. Navigating to s2 clears the already-seen completed badge on s1:
  tracker = reconcileSidebarTracker(tracker, { turns: doneTurns, sessions, currentId: "s2" });
  assert.equal(getSidebarSessionStatus(tracker, "s1"), "idle");
});

test("background session retains completed indicator across routes until opened and subsequently left", () => {
  const sessions = [{ id: "s1" }, { id: "s2" }, { id: "s3" }];
  let tracker = createSidebarTracker();

  // Start generating in s1, then user switches to s2 while s1 is still running:
  tracker = reconcileSidebarTracker(tracker, {
    turns: { s1: { ...EMPTY_TURN, running: true, phase: "running" } },
    sessions,
    currentId: "s2",
  });
  assert.equal(getSidebarSessionStatus(tracker, "s1"), "generating");

  // s1 finishes in the background while user is on s2:
  const doneTurns = { s1: { ...EMPTY_TURN, running: false, phase: "done", committedReplyId: "a1" } };
  tracker = reconcileSidebarTracker(tracker, { turns: doneTurns, sessions, currentId: "s2" });
  assert.equal(getSidebarSessionStatus(tracker, "s1"), "completed");

  // User navigates to s3 (still hasn't opened s1) -> completed badge stays on s1:
  tracker = reconcileSidebarTracker(tracker, { turns: doneTurns, sessions, currentId: "s3" });
  assert.equal(getSidebarSessionStatus(tracker, "s1"), "completed");

  // User opens s1 -> completed badge is still visible while viewing s1, now marked seen:
  tracker = reconcileSidebarTracker(tracker, { turns: doneTurns, sessions, currentId: "s1" });
  assert.equal(getSidebarSessionStatus(tracker, "s1"), "completed");

  // User later leaves s1 -> completed badge clears:
  tracker = reconcileSidebarTracker(tracker, { turns: doneTurns, sessions, currentId: "s2" });
  assert.equal(getSidebarSessionStatus(tracker, "s1"), "idle");
});

test("cancelled or errored turns do not show completed indicator, while server active_run transitions do", () => {
  let tracker = createSidebarTracker();
  const sessions = [{ id: "s_cancel" }, { id: "s_err" }, { id: "s_server", active_run: true, last_run_status: "running" }];

  tracker = reconcileSidebarTracker(tracker, {
    turns: {
      s_cancel: { ...EMPTY_TURN, running: true, phase: "running" },
      s_err: { ...EMPTY_TURN, running: true, phase: "running" },
    },
    sessions,
    currentId: null,
  });
  assert.equal(getSidebarSessionStatus(tracker, "s_cancel"), "generating");
  assert.equal(getSidebarSessionStatus(tracker, "s_err"), "generating");
  assert.equal(getSidebarSessionStatus(tracker, "s_server", true), "generating");

  tracker = reconcileSidebarTracker(tracker, {
    turns: {
      s_cancel: { ...EMPTY_TURN, running: false, phase: "cancelled" },
      s_err: { ...EMPTY_TURN, running: false, phase: "error", error: "boom" },
    },
    sessions: [{ id: "s_cancel" }, { id: "s_err" }, { id: "s_server", active_run: false, last_run_status: "done" }],
    currentId: null,
  });
  assert.equal(getSidebarSessionStatus(tracker, "s_cancel"), "idle");
  assert.equal(getSidebarSessionStatus(tracker, "s_err"), "idle");
  assert.equal(getSidebarSessionStatus(tracker, "s_server", false), "completed");
});
