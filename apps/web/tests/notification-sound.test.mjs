import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, test } from "node:test";
import React from "react";
import ts from "typescript";
import * as apiModule from "../src/lib/api.ts";
import * as ids from "../src/lib/ids.ts";
import {
  DEFAULT_DURATION,
  DEFAULT_SOUND_SETTINGS,
  DEFAULT_VOLUME,
  ERROR_SOUND_OPTIONS,
  MAX_DURATION,
  MIN_DURATION,
  SOUND_SETTINGS_STORAGE_KEY,
  SUCCESS_SOUND_OPTIONS,
  buildSoundVoices,
  clampDuration,
  clampVolume,
  isDefaultSoundSettings,
  normalizeSoundSettings,
  readSoundSettings,
  volumeToGain,
  writeSoundSettings,
} from "../src/lib/notificationSound.ts";
import {
  LOCAL_POLL_GRACE_MS,
  classifyRunStatus,
  createGenerationSoundTracker,
  reconcileServerSessions,
  recordLocalCompletion,
  recordLocalStart,
} from "../src/lib/generationSoundTracker.ts";
import { useSoundSettingsStore } from "../src/stores/soundSettings.ts";
import { EMPTY_TURN, useStreamStore } from "../src/stores/stream.ts";

const chatTurnSource = readFileSync(new URL("../src/lib/chatTurn.ts", import.meta.url), "utf8");
const chatTurnCompiled = ts.transpileModule(chatTurnSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const chatTurnMod = { exports: {} };
new Function("require", "module", "exports", chatTurnCompiled)(
  (name) => (name === "./api" ? apiModule : name === "./ids" ? ids : { useStreamStore }),
  chatTurnMod,
  chatTurnMod.exports,
);
const { runChatTurn } = chatTurnMod.exports;

const originalFetch = globalThis.fetch;
const originalStorage = globalThis.localStorage;
let nextFrame = 0;
const frames = new Map();
globalThis.requestAnimationFrame = (callback) => {
  frames.set(++nextFrame, callback);
  return nextFrame;
};
globalThis.cancelAnimationFrame = (id) => frames.delete(id);

afterEach(() => {
  globalThis.fetch = originalFetch;
  frames.clear();
});

process.on("exit", () => {
  globalThis.localStorage = originalStorage;
});

test("sound settings normalization clamps volume/duration and rejects unknown sound IDs", () => {
  assert.deepEqual(normalizeSoundSettings(null), DEFAULT_SOUND_SETTINGS);
  assert.deepEqual(normalizeSoundSettings("bad"), DEFAULT_SOUND_SETTINGS);

  const normalized = normalizeSoundSettings({
    enabled: false,
    successSound: "bell",
    errorSound: "buzz",
    volume: 140.4,
    duration: 0.01,
  });
  assert.deepEqual(normalized, {
    enabled: false,
    successSound: "bell",
    errorSound: "buzz",
    volume: 100,
    duration: MIN_DURATION,
  });

  const fallbackIds = normalizeSoundSettings({
    successSound: "nonexistent",
    errorSound: "also_bad",
    volume: -15,
    duration: 9.99,
  });
  assert.deepEqual(fallbackIds, {
    enabled: true,
    successSound: DEFAULT_SOUND_SETTINGS.successSound,
    errorSound: DEFAULT_SOUND_SETTINGS.errorSound,
    volume: 0,
    duration: MAX_DURATION,
  });

  assert.equal(clampVolume(Number.NaN), DEFAULT_VOLUME);
  assert.equal(clampDuration(Number.NaN), DEFAULT_DURATION);
  assert.equal(clampDuration(0.63), 0.65);
  assert.equal(isDefaultSoundSettings(DEFAULT_SOUND_SETTINGS), true);
  assert.equal(isDefaultSoundSettings({ ...DEFAULT_SOUND_SETTINGS, volume: 50 }), false);
});

test("sound settings read/write round-trip safely through storage", () => {
  const backing = new Map();
  const mockStorage = {
    getItem: (key) => (backing.has(key) ? backing.get(key) : null),
    setItem: (key, value) => backing.set(key, value),
  };

  assert.deepEqual(readSoundSettings(mockStorage), DEFAULT_SOUND_SETTINGS);
  const custom = {
    enabled: true,
    successSound: "chord",
    errorSound: "minor_bell",
    volume: 42,
    duration: 1.35,
  };
  assert.equal(writeSoundSettings(custom, mockStorage), null);
  assert.ok(backing.has(SOUND_SETTINGS_STORAGE_KEY));
  assert.deepEqual(readSoundSettings(mockStorage), custom);

  // Corrupted storage falls back cleanly to defaults.
  backing.set(SOUND_SETTINGS_STORAGE_KEY, "{not json");
  assert.deepEqual(readSoundSettings(mockStorage), DEFAULT_SOUND_SETTINGS);

  // Throwing storage returns user-facing error instead of throwing.
  const brokenStorage = {
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  assert.match(writeSoundSettings(custom, brokenStorage) ?? "", /无法保存/);
});

test("volumeToGain scales monotonically with headroom and mutes at 0", () => {
  assert.equal(volumeToGain(0), 0);
  assert.equal(volumeToGain(-20), 0);
  const low = volumeToGain(20);
  const mid = volumeToGain(60);
  const full = volumeToGain(100);
  assert.ok(low > 0 && low < mid && mid < full);
  assert.ok(full <= 0.651);
});

test("all success and failure sound presets build valid click-free voice schedules across durations", () => {
  const durations = [MIN_DURATION, DEFAULT_DURATION, 1.25, MAX_DURATION];
  const allIds = [
    ...SUCCESS_SOUND_OPTIONS.map((item) => item.value),
    ...ERROR_SOUND_OPTIONS.map((item) => item.value),
  ];

  for (const soundId of allIds) {
    for (const d of durations) {
      const voices = buildSoundVoices(soundId, d);
      if (soundId === "none") {
        assert.equal(voices.length, 0);
        continue;
      }
      assert.ok(voices.length > 0, `${soundId} at ${d}s should produce voices`);
      let maxEnd = 0;
      for (const voice of voices) {
        assert.ok(voice.startFreq > 20 && voice.startFreq < 20000, `${soundId} startFreq out of audible range`);
        if (voice.endFreq !== undefined) {
          assert.ok(voice.endFreq > 20 && voice.endFreq < 20000, `${soundId} endFreq out of audible range`);
        }
        assert.ok(voice.startOffset >= 0, `${soundId} negative startOffset`);
        assert.ok(voice.duration > 0, `${soundId} non-positive voice duration`);
        assert.ok(voice.attack > 0 && voice.attack < voice.duration, `${soundId} invalid attack`);
        assert.ok(voice.peakGain > 0 && voice.peakGain <= 1, `${soundId} invalid peakGain`);
        maxEnd = Math.max(maxEnd, voice.startOffset + voice.duration);
      }
      assert.ok(
        Math.abs(maxEnd - d) < 0.005,
        `${soundId} at ${d}s ended at ${maxEnd.toFixed(4)}s instead of ${d}s`,
      );
    }
  }
});

test("generationSoundTracker deduplicates local completion against server polling and handles background runs", () => {
  assert.equal(classifyRunStatus("done"), "success");
  assert.equal(classifyRunStatus("error"), "error");
  assert.equal(classifyRunStatus("blocked"), "error");
  assert.equal(classifyRunStatus("interrupted"), "error");
  assert.equal(classifyRunStatus("cancelled"), null);
  assert.equal(classifyRunStatus("running"), null);

  let tracker = createGenerationSoundTracker();

  // 1. Initial load with already-finished sessions emits nothing.
  let res = reconcileServerSessions(
    tracker,
    [
      { id: "old_ok", active_run: false, last_run_status: "done" },
      { id: "old_err", active_run: false, last_run_status: "error" },
    ],
    {},
    1_000,
  );
  tracker = res.tracker;
  assert.equal(res.outcome, null);

  // 2. Local turn starts, server poll sees active_run=true, local turn finishes -> plays ONCE immediately,
  //    then server poll sees active_run=false -> suppressed (no duplicate!).
  tracker = recordLocalStart(tracker, { seq: 1, sessionId: "s1" });
  res = reconcileServerSessions(tracker, [{ id: "s1", active_run: true, last_run_status: "running" }], { s1: { ...EMPTY_TURN, running: true } }, 2_000);
  tracker = res.tracker;
  assert.equal(res.outcome, null);

  let local = recordLocalCompletion(tracker, { seq: 1, sessionId: "s1", outcome: "success" }, 3_000);
  tracker = local.tracker;
  assert.equal(local.outcome, "success");

  // Re-processing same seq is StrictMode-idempotent.
  local = recordLocalCompletion(tracker, { seq: 1, sessionId: "s1", outcome: "success" }, 3_010);
  tracker = local.tracker;
  assert.equal(local.outcome, null);

  res = reconcileServerSessions(tracker, [{ id: "s1", active_run: false, last_run_status: "done" }], { s1: { ...EMPTY_TURN, running: false, phase: "done" } }, 3_200);
  tracker = res.tracker;
  assert.equal(res.outcome, null);

  // 3. Fast local turn completes before an in-flight poll returns active_run=true, then later active_run=false -> still suppressed!
  tracker = recordLocalStart(tracker, { seq: 2, sessionId: "s_fast" });
  local = recordLocalCompletion(tracker, { seq: 2, sessionId: "s_fast", outcome: "error" }, 5_000);
  tracker = local.tracker;
  assert.equal(local.outcome, "error");

  // Stale poll lands 100ms later with active_run=true
  res = reconcileServerSessions(tracker, [{ id: "s_fast", active_run: true, last_run_status: "running" }], {}, 5_100);
  tracker = res.tracker;
  assert.equal(res.outcome, null);

  // Next poll lands with active_run=false -> suppressed
  res = reconcileServerSessions(tracker, [{ id: "s_fast", active_run: false, last_run_status: "error" }], {}, 7_100);
  tracker = res.tracker;
  assert.equal(res.outcome, null);

  // 4. Later run triggered from another tab (after grace window) DOES play on completion.
  const later = 7_100 + LOCAL_POLL_GRACE_MS + 1_000;
  res = reconcileServerSessions(tracker, [{ id: "s_fast", active_run: true, last_run_status: "running" }], {}, later);
  tracker = res.tracker;
  assert.equal(res.outcome, null);

  res = reconcileServerSessions(tracker, [{ id: "s_fast", active_run: false, last_run_status: "done" }], {}, later + 2_000);
  tracker = res.tracker;
  assert.equal(res.outcome, "success");

  // 5. Background server-side runs: cancelled stays silent; concurrent success + error prioritizes error.
  res = reconcileServerSessions(
    tracker,
    [
      { id: "bg_cancel", active_run: true, last_run_status: "running" },
      { id: "bg_ok", active_run: true, last_run_status: "running" },
      { id: "bg_fail", active_run: true, last_run_status: "running" },
    ],
    {},
    later + 5_000,
  );
  tracker = res.tracker;
  assert.equal(res.outcome, null);

  res = reconcileServerSessions(
    tracker,
    [
      { id: "bg_cancel", active_run: false, last_run_status: "cancelled" },
      { id: "bg_ok", active_run: false, last_run_status: "done" },
      { id: "bg_fail", active_run: false, last_run_status: "blocked" },
    ],
    {},
    later + 7_000,
  );
  tracker = res.tracker;
  assert.equal(res.outcome, "error");
});

test("runChatTurn emits completion signal for success and error, stays silent on cancel or active server resume", async () => {
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const baseSeq = useStreamStore.getState().lastCompletion?.seq ?? 0;

  // 1. Success turn
  globalThis.fetch = async () => new Response('event: done\ndata: {"message_id":"m1","cancelled":false}\n\n');
  const query = {
    getQueryData: () => ({ items: [] }),
    getQueryState: () => ({ status: "success" }),
    invalidateQueries: async () => {},
  };
  await runChatTurn(query, "sound-ok", { text: "hello" });
  const okSignal = useStreamStore.getState().lastCompletion;
  assert.equal(okSignal?.seq, baseSeq + 1);
  assert.equal(okSignal?.sessionId, "sound-ok");
  assert.equal(okSignal?.outcome, "success");

  // 2. Server error event
  globalThis.fetch = async () => new Response('event: error\ndata: {"code":"provider_error","message":"boom"}\n\n');
  await runChatTurn(query, "sound-err", { text: "hello" });
  const errSignal = useStreamStore.getState().lastCompletion;
  assert.equal(errSignal?.seq, baseSeq + 2);
  assert.equal(errSignal?.sessionId, "sound-err");
  assert.equal(errSignal?.outcome, "error");

  // 3. User cancellation does NOT emit a completion sound signal
  globalThis.fetch = async () => new Response('event: done\ndata: {"message_id":"","cancelled":true}\n\n');
  await runChatTurn(query, "sound-cancel", { text: "hello" });
  assert.equal(useStreamStore.getState().lastCompletion?.seq, baseSeq + 2);

  // 4. Transient SSE drop while the backend run is still active suppresses premature error signal
  globalThis.fetch = async () => new Response('event: delta\ndata: {"text":"partial"}\n\n');
  const activeRunQuery = {
    getQueryData: ([kind]) => {
      if (kind === "runs") {
        const reqId = useStreamStore.getState().turns["sound-drop"]?.requestId;
        return { items: reqId ? [{ id: reqId, status: "running" }] : [] };
      }
      return { items: [] };
    },
    getQueryState: () => ({ status: "success" }),
    invalidateQueries: async () => {},
  };
  await runChatTurn(activeRunQuery, "sound-drop", { text: "hello" });
  assert.equal(useStreamStore.getState().lastCompletion?.seq, baseSeq + 2);

  // 5. Network failure where runs refetch also errors DOES emit error signal
  globalThis.fetch = async () => {
    throw new Error("Network down");
  };
  const offlineQuery = {
    getQueryData: () => ({ items: [{ id: "stale", status: "running" }] }),
    getQueryState: () => ({ status: "error" }),
    invalidateQueries: async () => {},
  };
  await runChatTurn(offlineQuery, "sound-offline", { text: "hello" });
  const offlineSignal = useStreamStore.getState().lastCompletion;
  assert.equal(offlineSignal?.seq, baseSeq + 3);
  assert.equal(offlineSignal?.sessionId, "sound-offline");
  assert.equal(offlineSignal?.outcome, "error");
});

test("useSoundSettingsStore updates, resets, and syncs from storage snapshots", () => {
  const backing = new Map();
  globalThis.localStorage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, v),
    removeItem: (k) => backing.delete(k),
  };

  useSoundSettingsStore.getState().reset();
  assert.deepEqual(useSoundSettingsStore.getState().settings, DEFAULT_SOUND_SETTINGS);

  useSoundSettingsStore.getState().update({ successSound: "marimba", volume: 85, duration: 1.1 });
  assert.equal(useSoundSettingsStore.getState().settings.successSound, "marimba");
  assert.equal(useSoundSettingsStore.getState().settings.volume, 85);
  assert.equal(useSoundSettingsStore.getState().settings.duration, 1.1);

  useSoundSettingsStore.getState().syncFromStorage(
    JSON.stringify({ enabled: false, errorSound: "thud", volume: 30, duration: 0.4 }),
  );
  assert.equal(useSoundSettingsStore.getState().settings.enabled, false);
  assert.equal(useSoundSettingsStore.getState().settings.errorSound, "thud");
  assert.equal(useSoundSettingsStore.getState().settings.volume, 30);
  assert.equal(useSoundSettingsStore.getState().settings.duration, 0.4);

  useSoundSettingsStore.getState().reset();
  assert.deepEqual(useSoundSettingsStore.getState().settings, DEFAULT_SOUND_SETTINGS);
});

const require = createRequire(import.meta.url);
function loadComponent(path, dependencies) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)((name) => dependencies[name] ?? require(name), mod, mod.exports);
  return mod.exports;
}
const flatten = (node) =>
  React.isValidElement(node) ? [node, ...React.Children.toArray(node.props.children).flatMap(flatten)] : [];
const textOf = (node) =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : React.isValidElement(node)
      ? React.Children.toArray(node.props.children).map(textOf).join("")
      : "";

test("SoundSettingsCard renders sound pickers, volume/duration sliders, and tests volume accurately", async () => {
  const backing = new Map();
  globalThis.localStorage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, v),
    removeItem: (k) => backing.delete(k),
  };
  useSoundSettingsStore.getState().reset();

  const previews = [];
  let stopped = 0;
  let stateCursor = 0;
  let idSeq = 0;
  const states = [];
  const reactMock = {
    ...React,
    useId: () => `test-id-${++idSeq}`,
    useEffect: () => {},
    useState(initial) {
      const idx = stateCursor++;
      if (!(idx in states)) states[idx] = typeof initial === "function" ? initial() : initial;
      return [
        states[idx],
        (value) => {
          states[idx] = typeof value === "function" ? value(states[idx]) : value;
        },
      ];
    },
  };

  const FakeSelect = (props) => React.createElement("div", { "data-select": props.label, ...props });
  const notificationLib = {
    DURATION_STEP: 0.05,
    ERROR_SOUND_OPTIONS,
    MAX_DURATION,
    MAX_VOLUME: 100,
    MIN_DURATION,
    MIN_VOLUME: 0,
    SUCCESS_SOUND_OPTIONS,
    formatDurationSeconds: (d) => `${d.toFixed(2)} 秒`,
    isDefaultSoundSettings,
    soundLabel: (outcome, id) =>
      (outcome === "success" ? SUCCESS_SOUND_OPTIONS : ERROR_SOUND_OPTIONS).find((o) => o.value === id)?.label ?? id,
    stopActiveNotificationSound: () => {
      stopped++;
    },
    unlockNotificationAudio: () => {},
    previewNotificationSound: async (outcome, settings, options) => {
      previews.push({ outcome, settings, soundId: options?.soundId });
      return { ok: true, durationMs: Math.round(settings.duration * 1000) };
    },
  };

  const { SoundSettingsCard } = loadComponent("../src/components/SoundSettingsCard.tsx", {
    react: reactMock,
    "./Select": { Select: FakeSelect },
    "../lib/notificationSound": notificationLib,
    "../stores/soundSettings": {
      useSoundSettingsStore: (selector) => selector(useSoundSettingsStore.getState()),
    },
  });

  const renderCard = () => {
    stateCursor = 0;
    idSeq = 0;
    return flatten(SoundSettingsCard());
  };

  let tree = renderCard();
  const selects = tree.filter((node) => node.type === FakeSelect);
  assert.equal(selects.length, 2);
  assert.equal(selects[0].props.label, "生成成功音效");
  assert.equal(selects[1].props.label, "生成失败音效");

  // Switching success sound persists and triggers an audition preview.
  selects[0].props.onChange("bell");
  await Promise.resolve();
  assert.equal(useSoundSettingsStore.getState().settings.successSound, "bell");
  assert.equal(previews.length, 1);
  assert.equal(previews[0].outcome, "success");
  assert.equal(previews[0].soundId, "bell");

  // Volume and duration sliders update settings immediately.
  tree = renderCard();
  const sliders = tree.filter((node) => node.type === "input" && node.props.type === "range");
  assert.equal(sliders.length, 2);
  sliders[0].props.onChange({ target: { value: "45" } });
  sliders[1].props.onChange({ target: { value: "1.4" } });
  assert.equal(useSoundSettingsStore.getState().settings.volume, 45);
  assert.equal(useSoundSettingsStore.getState().settings.duration, 1.4);

  // Clicking "测试失败音量" previews failure sound with updated volume and duration.
  tree = renderCard();
  const testFailBtn = tree.find((node) => node.type === "button" && textOf(node).includes("测试失败音量"));
  assert.ok(testFailBtn, "Expected 测试失败音量 button");
  await testFailBtn.props.onClick();
  assert.equal(previews.length, 2);
  assert.equal(previews[1].outcome, "error");
  assert.equal(previews[1].settings.volume, 45);
  assert.equal(previews[1].settings.duration, 1.4);

  // Clicking "停止试听" stops active preview.
  tree = renderCard();
  const stopBtn = tree.find((node) => node.type === "button" && textOf(node).includes("停止试听"));
  assert.ok(stopBtn, "Expected 停止试听 button while playing");
  stopBtn.props.onClick();
  assert.equal(stopped, 1);

  // Setting volume to 0 warns instead of calling previewNotificationSound.
  useSoundSettingsStore.getState().update({ volume: 0 });
  tree = renderCard();
  const testOkBtn = tree.find((node) => node.type === "button" && textOf(node).includes("测试成功音量"));
  await testOkBtn.props.onClick();
  assert.equal(previews.length, 2);
  tree = renderCard();
  const statusText = tree.filter((node) => node.props?.role === "status").map(textOf).join(" ");
  assert.match(statusText, /0%（静音）/);

  useSoundSettingsStore.getState().reset();
});
