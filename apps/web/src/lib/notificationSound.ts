export type NotificationOutcome = "success" | "error";

export type SuccessSoundId =
  | "chime"
  | "bell"
  | "chord"
  | "marimba"
  | "bubble"
  | "ding"
  | "none";

export type ErrorSoundId =
  | "alert"
  | "tritone"
  | "thud"
  | "buzz"
  | "minor_bell"
  | "none";

export type SoundId = SuccessSoundId | ErrorSoundId;

export type SoundOption<T extends string = string> = {
  value: T;
  label: string;
  description: string;
};

export type SoundNotificationSettings = {
  enabled: boolean;
  successSound: SuccessSoundId;
  errorSound: ErrorSoundId;
  /** Integer percentage: 0 – 100 */
  volume: number;
  /** Total playback duration in seconds: 0.15 – 2.50 */
  duration: number;
};

export type SoundPlayResult = {
  ok: boolean;
  reason?: "disabled" | "muted" | "unsupported" | "blocked";
  durationMs?: number;
};

export type VoiceSpec = {
  type: OscillatorType;
  startFreq: number;
  endFreq?: number;
  startOffset: number;
  duration: number;
  attack: number;
  peakGain: number;
  filterFreq?: number;
};

export const SOUND_SETTINGS_STORAGE_KEY = "loom-notification-sound-settings";
export const MIN_VOLUME = 0;
export const MAX_VOLUME = 100;
export const DEFAULT_VOLUME = 70;
export const MIN_DURATION = 0.15;
export const MAX_DURATION = 2.5;
export const DURATION_STEP = 0.05;
export const DEFAULT_DURATION = 0.6;

export const SUCCESS_SOUND_OPTIONS: readonly SoundOption<SuccessSoundId>[] = [
  { value: "chime", label: "清脆双音", description: "柔和明亮的上升双音，适合完成提醒" },
  { value: "bell", label: "水晶风铃", description: "通透空灵的风铃泛音，尾音自然舒展" },
  { value: "chord", label: "柔和和弦", description: "温暖的大七和弦琶音，适合长文本创作" },
  { value: "marimba", label: "木琴轻叩", description: "轻快温润的木琴双敲，节奏利落" },
  { value: "bubble", label: "水滴气泡", description: "灵动上扬的水滴气泡声，轻巧不打扰" },
  { value: "ding", label: "经典叮咚", description: "简洁清澈的单音钟鸣，克制干练" },
  { value: "none", label: "关闭（静音）", description: "生成成功时不播放提示音" },
];

export const ERROR_SOUND_OPTIONS: readonly SoundOption<ErrorSoundId>[] = [
  { value: "alert", label: "低沉双降", description: "清晰温和的下行双音，直观区分失败状态" },
  { value: "tritone", label: "警示三音", description: "三段下行警示音，更易察觉异常中断" },
  { value: "thud", label: "闷响提示", description: "克制低频顿响，提醒而不刺耳" },
  { value: "buzz", label: "轻柔蜂鸣", description: "经低通柔化的双脉冲蜂鸣，经典错误反馈" },
  { value: "minor_bell", label: "暗调钟声", description: "低沉柔和的小调钟声，带轻微余韵" },
  { value: "none", label: "关闭（静音）", description: "生成失败时不播放提示音" },
];

export const DEFAULT_SOUND_SETTINGS: SoundNotificationSettings = {
  enabled: true,
  successSound: "chime",
  errorSound: "alert",
  volume: DEFAULT_VOLUME,
  duration: DEFAULT_DURATION,
};

const VALID_SUCCESS_SOUNDS = new Set<string>(SUCCESS_SOUND_OPTIONS.map((item) => item.value));
const VALID_ERROR_SOUNDS = new Set<string>(ERROR_SOUND_OPTIONS.map((item) => item.value));

export function clampVolume(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_VOLUME;
  return Math.max(MIN_VOLUME, Math.min(MAX_VOLUME, Math.round(numeric)));
}

export function clampDuration(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_DURATION;
  const clamped = Math.max(MIN_DURATION, Math.min(MAX_DURATION, numeric));
  const snapped = Math.round(clamped / DURATION_STEP) * DURATION_STEP;
  return Number(Math.max(MIN_DURATION, Math.min(MAX_DURATION, snapped)).toFixed(2));
}

export function normalizeSoundSettings(raw: unknown): SoundNotificationSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SOUND_SETTINGS };
  const record = raw as Record<string, unknown>;
  const enabled = typeof record.enabled === "boolean" ? record.enabled : DEFAULT_SOUND_SETTINGS.enabled;
  const successSound = typeof record.successSound === "string" && VALID_SUCCESS_SOUNDS.has(record.successSound)
    ? (record.successSound as SuccessSoundId)
    : DEFAULT_SOUND_SETTINGS.successSound;
  const errorSound = typeof record.errorSound === "string" && VALID_ERROR_SOUNDS.has(record.errorSound)
    ? (record.errorSound as ErrorSoundId)
    : DEFAULT_SOUND_SETTINGS.errorSound;
  return {
    enabled,
    successSound,
    errorSound,
    volume: clampVolume(record.volume),
    duration: clampDuration(record.duration),
  };
}

export function isDefaultSoundSettings(settings: SoundNotificationSettings): boolean {
  return (
    settings.enabled === DEFAULT_SOUND_SETTINGS.enabled &&
    settings.successSound === DEFAULT_SOUND_SETTINGS.successSound &&
    settings.errorSound === DEFAULT_SOUND_SETTINGS.errorSound &&
    settings.volume === DEFAULT_SOUND_SETTINGS.volume &&
    settings.duration === DEFAULT_SOUND_SETTINGS.duration
  );
}

export function soundLabel(outcome: NotificationOutcome, soundId: SoundId): string {
  const list = outcome === "success" ? SUCCESS_SOUND_OPTIONS : ERROR_SOUND_OPTIONS;
  return list.find((item) => item.value === soundId)?.label ?? soundId;
}

export function formatDurationSeconds(duration: number): string {
  return `${clampDuration(duration).toFixed(2)} 秒`;
}

export function readSoundSettings(storage?: Pick<Storage, "getItem"> | null): SoundNotificationSettings {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    const raw = store?.getItem(SOUND_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SOUND_SETTINGS };
    return normalizeSoundSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SOUND_SETTINGS };
  }
}

export function writeSoundSettings(
  settings: SoundNotificationSettings,
  storage?: Pick<Storage, "setItem"> | null,
): string | null {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    if (!store) return null;
    store.setItem(SOUND_SETTINGS_STORAGE_KEY, JSON.stringify(normalizeSoundSettings(settings)));
    return null;
  } catch {
    return "提示音设置暂时无法保存到浏览器本地存储，但当前页面内已生效。";
  }
}

/** Perceptual volume curve (0–100 -> 0..0.65 master gain, leaving headroom for multi-voice chords). */
export function volumeToGain(volume: number): number {
  const clamped = clampVolume(volume);
  if (clamped <= 0) return 0;
  return Math.pow(clamped / 100, 1.5) * 0.65;
}

/** Build click-free Web Audio voice schedules scaled cleanly to `durationSeconds`. */
export function buildSoundVoices(soundId: SoundId, durationSeconds: number): VoiceSpec[] {
  const d = clampDuration(durationSeconds);
  const softAttack = (len: number, maxAttack = 0.014) => Math.min(maxAttack, Math.max(0.004, len * 0.16));

  switch (soundId) {
    case "none":
      return [];

    case "chime": {
      const len1 = d * 0.58;
      const start2 = d * 0.24;
      const len2 = d - start2;
      const start3 = d * 0.26;
      const len3 = d - start3;
      return [
        { type: "sine", startFreq: 523.25, startOffset: 0, duration: len1, attack: softAttack(len1), peakGain: 0.52 },
        { type: "triangle", startFreq: 523.25, startOffset: 0, duration: len1 * 0.85, attack: softAttack(len1), peakGain: 0.13, filterFreq: 3000 },
        { type: "sine", startFreq: 783.99, startOffset: start2, duration: len2, attack: softAttack(len2), peakGain: 0.58 },
        { type: "triangle", startFreq: 783.99, startOffset: start2, duration: len2 * 0.85, attack: softAttack(len2), peakGain: 0.14, filterFreq: 3400 },
        { type: "sine", startFreq: 1046.5, startOffset: start3, duration: len3 * 0.9, attack: softAttack(len3, 0.018), peakGain: 0.13 },
      ];
    }

    case "bell": {
      const len1 = d * 0.88;
      const start2 = d * 0.2;
      const len2 = d - start2;
      return [
        { type: "sine", startFreq: 880, startOffset: 0, duration: len1, attack: softAttack(len1, 0.008), peakGain: 0.46 },
        { type: "sine", startFreq: 1760, startOffset: 0, duration: d * 0.58, attack: 0.004, peakGain: 0.15 },
        { type: "sine", startFreq: 2425.3, startOffset: 0, duration: d * 0.34, attack: 0.004, peakGain: 0.07 },
        { type: "sine", startFreq: 1318.51, startOffset: start2, duration: len2, attack: softAttack(len2, 0.008), peakGain: 0.38 },
        { type: "sine", startFreq: 2637.02, startOffset: start2, duration: len2 * 0.58, attack: 0.004, peakGain: 0.1 },
      ];
    }

    case "chord": {
      const notes = [523.25, 659.25, 783.99, 987.77];
      const step = d * 0.09;
      return notes.flatMap((freq, index) => {
        const startOffset = index * step;
        const len = Math.max(0.06, d - startOffset);
        return [
          { type: "sine" as const, startFreq: freq, startOffset, duration: len, attack: softAttack(len, 0.022), peakGain: 0.24, filterFreq: 2400 },
          { type: "triangle" as const, startFreq: freq, startOffset, duration: len * 0.85, attack: softAttack(len, 0.024), peakGain: 0.07, filterFreq: 2000 },
        ];
      });
    }

    case "marimba": {
      const len1 = d * 0.52;
      const start2 = d * 0.3;
      const len2 = d - start2;
      const transientLen = Math.min(0.045, d * 0.16);
      return [
        { type: "sine", startFreq: 587.33, startOffset: 0, duration: len1, attack: 0.004, peakGain: 0.62 },
        { type: "sine", startFreq: 2349.32, startOffset: 0, duration: transientLen, attack: 0.003, peakGain: 0.2 },
        { type: "sine", startFreq: 880, startOffset: start2, duration: len2, attack: 0.004, peakGain: 0.66 },
        { type: "sine", startFreq: 3520, startOffset: start2, duration: transientLen, attack: 0.003, peakGain: 0.18 },
      ];
    }

    case "bubble": {
      const len1 = d * 0.44;
      const start2 = d * 0.34;
      const len2 = d - start2;
      return [
        { type: "sine", startFreq: 380, endFreq: 880, startOffset: 0, duration: len1, attack: softAttack(len1, 0.01), peakGain: 0.54 },
        { type: "sine", startFreq: 560, endFreq: 1180, startOffset: start2, duration: len2, attack: softAttack(len2, 0.01), peakGain: 0.56 },
        { type: "sine", startFreq: 1120, endFreq: 1760, startOffset: start2, duration: len2 * 0.72, attack: softAttack(len2, 0.01), peakGain: 0.13 },
      ];
    }

    case "ding":
      return [
        { type: "sine", startFreq: 659.25, startOffset: 0, duration: d, attack: softAttack(d, 0.008), peakGain: 0.6 },
        { type: "sine", startFreq: 1318.51, startOffset: 0, duration: d * 0.68, attack: 0.004, peakGain: 0.18 },
        { type: "sine", startFreq: 987.77, startOffset: 0, duration: d * 0.46, attack: 0.004, peakGain: 0.11 },
      ];

    case "alert": {
      const len1 = d * 0.46;
      const start2 = d * 0.38;
      const len2 = d - start2;
      return [
        { type: "triangle", startFreq: 329.63, startOffset: 0, duration: len1, attack: softAttack(len1), peakGain: 0.44, filterFreq: 1350 },
        { type: "sine", startFreq: 329.63, startOffset: 0, duration: len1, attack: softAttack(len1), peakGain: 0.32 },
        { type: "triangle", startFreq: 261.63, startOffset: start2, duration: len2, attack: softAttack(len2), peakGain: 0.48, filterFreq: 1200 },
        { type: "sine", startFreq: 261.63, startOffset: start2, duration: len2, attack: softAttack(len2), peakGain: 0.34 },
      ];
    }

    case "tritone": {
      const steps: [number, number, number, number][] = [
        [349.23, 0, d * 0.34, 1100],
        [293.66, d * 0.28, d * 0.36, 1000],
        [246.94, d * 0.56, d - d * 0.56, 950],
      ];
      return steps.flatMap(([freq, startOffset, len, filterFreq]) => [
        { type: "sawtooth" as const, startFreq: freq, startOffset, duration: len, attack: softAttack(len, 0.01), peakGain: 0.24, filterFreq },
        { type: "triangle" as const, startFreq: freq, startOffset, duration: len, attack: softAttack(len, 0.01), peakGain: 0.36, filterFreq: filterFreq + 300 },
      ]);
    }

    case "thud": {
      const len1 = d * 0.5;
      const start2 = d * 0.42;
      const len2 = d - start2;
      return [
        { type: "sine", startFreq: 210, endFreq: 115, startOffset: 0, duration: len1, attack: softAttack(len1, 0.008), peakGain: 0.64 },
        { type: "triangle", startFreq: 180, endFreq: 98, startOffset: 0, duration: len1 * 0.85, attack: softAttack(len1, 0.008), peakGain: 0.2, filterFreq: 520 },
        { type: "sine", startFreq: 175, endFreq: 95, startOffset: start2, duration: len2, attack: softAttack(len2, 0.008), peakGain: 0.68 },
        { type: "triangle", startFreq: 150, endFreq: 82, startOffset: start2, duration: len2 * 0.85, attack: softAttack(len2, 0.008), peakGain: 0.22, filterFreq: 480 },
      ];
    }

    case "buzz": {
      const len1 = d * 0.42;
      const start2 = d * 0.52;
      const len2 = d - start2;
      return [
        { type: "sawtooth", startFreq: 190, startOffset: 0, duration: len1, attack: softAttack(len1, 0.01), peakGain: 0.24, filterFreq: 850 },
        { type: "sawtooth", startFreq: 198, startOffset: 0, duration: len1, attack: softAttack(len1, 0.01), peakGain: 0.24, filterFreq: 850 },
        { type: "sine", startFreq: 194, startOffset: 0, duration: len1, attack: softAttack(len1, 0.01), peakGain: 0.26 },
        { type: "sawtooth", startFreq: 176, startOffset: start2, duration: len2, attack: softAttack(len2, 0.01), peakGain: 0.26, filterFreq: 800 },
        { type: "sawtooth", startFreq: 184, startOffset: start2, duration: len2, attack: softAttack(len2, 0.01), peakGain: 0.26, filterFreq: 800 },
        { type: "sine", startFreq: 180, startOffset: start2, duration: len2, attack: softAttack(len2, 0.01), peakGain: 0.28 },
      ];
    }

    case "minor_bell": {
      const len1 = d * 0.55;
      const start2 = d * 0.3;
      const len2 = d - start2;
      return [
        { type: "sine", startFreq: 392, startOffset: 0, duration: len1, attack: softAttack(len1, 0.01), peakGain: 0.45 },
        { type: "triangle", startFreq: 392, startOffset: 0, duration: len1 * 0.8, attack: softAttack(len1, 0.01), peakGain: 0.14, filterFreq: 1600 },
        { type: "sine", startFreq: 311.13, startOffset: start2, duration: len2, attack: softAttack(len2, 0.01), peakGain: 0.5 },
        { type: "triangle", startFreq: 311.13, startOffset: start2, duration: len2 * 0.85, attack: softAttack(len2, 0.01), peakGain: 0.16, filterFreq: 1400 },
        { type: "sine", startFreq: 622.25, startOffset: start2, duration: len2 * 0.62, attack: softAttack(len2, 0.01), peakGain: 0.12 },
      ];
    }
  }
}

type AudioContextConstructor = new () => AudioContext;

let sharedContext: AudioContext | null = null;
let stopCurrentPlayback: (() => void) | null = null;

function getAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function getOrCreateAudioContext(): AudioContext | null {
  if (sharedContext && sharedContext.state !== "closed") return sharedContext;
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;
  try {
    sharedContext = new Ctor();
    return sharedContext;
  } catch {
    return null;
  }
}

/**
 * Prime/resume the singleton AudioContext inside a user gesture so later async
 * completion chimes can play reliably under browser autoplay policies.
 */
export function unlockNotificationAudio(): void {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {
      /* Autoplay policy will retry on next user interaction. */
    });
  }
}

export function stopActiveNotificationSound(): void {
  if (stopCurrentPlayback) {
    const cancel = stopCurrentPlayback;
    stopCurrentPlayback = null;
    cancel();
  }
}

async function playSynthesizedSound(
  soundId: SoundId,
  volume: number,
  duration: number,
  onEnded?: () => void,
): Promise<SoundPlayResult> {
  if (soundId === "none") return { ok: false, reason: "muted" };
  const masterLevel = volumeToGain(volume);
  if (masterLevel <= 0) return { ok: false, reason: "muted" };

  const voices = buildSoundVoices(soundId, duration);
  if (voices.length === 0) return { ok: false, reason: "muted" };

  const ctx = getOrCreateAudioContext();
  if (!ctx) return { ok: false, reason: "unsupported" };

  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      return { ok: false, reason: "blocked" };
    }
  }
  if (ctx.state !== "running") {
    return { ok: false, reason: "blocked" };
  }

  stopActiveNotificationSound();

  const clampedDuration = clampDuration(duration);
  const now = ctx.currentTime + 0.01;
  const master = ctx.createGain();
  master.gain.setValueAtTime(masterLevel, now);
  master.connect(ctx.destination);

  const oscillators: OscillatorNode[] = [];
  const cleanupNodes: AudioNode[] = [master];
  let finished = false;
  let endTimer: ReturnType<typeof setTimeout> | null = null;

  const disconnectAll = () => {
    for (const node of cleanupNodes) {
      try { node.disconnect(); } catch { /* Already disconnected. */ }
    }
  };

  const finalize = () => {
    if (finished) return;
    finished = true;
    if (endTimer !== null) {
      clearTimeout(endTimer);
      endTimer = null;
    }
    if (stopCurrentPlayback === cancelPlayback) {
      stopCurrentPlayback = null;
    }
    disconnectAll();
    onEnded?.();
  };

  const cancelPlayback = () => {
    if (finished) return;
    finished = true;
    if (endTimer !== null) {
      clearTimeout(endTimer);
      endTimer = null;
    }
    if (stopCurrentPlayback === cancelPlayback) {
      stopCurrentPlayback = null;
    }
    const stopAt = ctx.currentTime + 0.015;
    try {
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.setValueAtTime(Math.max(0.0001, master.gain.value), ctx.currentTime);
      master.gain.exponentialRampToValueAtTime(0.0001, stopAt);
    } catch {
      /* Ignore automation timing errors when stopping. */
    }
    for (const osc of oscillators) {
      try { osc.stop(stopAt + 0.005); } catch { /* Oscillator may have already stopped. */ }
    }
    setTimeout(disconnectAll, 30);
    onEnded?.();
  };

  stopCurrentPlayback = cancelPlayback;

  for (const voice of voices) {
    const osc = ctx.createOscillator();
    osc.type = voice.type;
    const startTime = now + voice.startOffset;
    const endTime = startTime + voice.duration;
    const attackEnd = startTime + Math.min(voice.attack, voice.duration * 0.35);
    const releaseStart = Math.max(attackEnd, startTime + voice.duration * 0.22);

    osc.frequency.setValueAtTime(voice.startFreq, startTime);
    if (voice.endFreq && voice.endFreq > 0) {
      osc.frequency.exponentialRampToValueAtTime(voice.endFreq, endTime);
    }

    const voiceGain = ctx.createGain();
    const peak = Math.max(0.0002, voice.peakGain);
    voiceGain.gain.setValueAtTime(0.0001, startTime);
    voiceGain.gain.linearRampToValueAtTime(peak, attackEnd);
    if (releaseStart > attackEnd) {
      voiceGain.gain.setValueAtTime(peak, releaseStart);
    }
    voiceGain.gain.exponentialRampToValueAtTime(0.0001, endTime);

    if (voice.filterFreq) {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(voice.filterFreq, startTime);
      osc.connect(filter);
      filter.connect(voiceGain);
      cleanupNodes.push(filter);
    } else {
      osc.connect(voiceGain);
    }
    voiceGain.connect(master);
    cleanupNodes.push(osc, voiceGain);
    oscillators.push(osc);

    osc.start(startTime);
    osc.stop(endTime + 0.02);
  }

  const durationMs = Math.ceil((clampedDuration + 0.05) * 1000);
  endTimer = setTimeout(finalize, durationMs);
  return { ok: true, durationMs };
}

/** Play an automatic notification sound honoring the master `enabled` toggle. */
export function playNotificationSound(
  outcome: NotificationOutcome,
  settings: SoundNotificationSettings = readSoundSettings(),
): Promise<SoundPlayResult> {
  if (!settings.enabled) return Promise.resolve({ ok: false, reason: "disabled" });
  const soundId = outcome === "success" ? settings.successSound : settings.errorSound;
  return playSynthesizedSound(soundId, settings.volume, settings.duration);
}

/** Play a preview sound in Settings regardless of the master `enabled` toggle. */
export function previewNotificationSound(
  outcome: NotificationOutcome,
  settings: SoundNotificationSettings,
  options?: { soundId?: SoundId; onEnded?: () => void },
): Promise<SoundPlayResult> {
  const soundId = options?.soundId ?? (outcome === "success" ? settings.successSound : settings.errorSound);
  return playSynthesizedSound(soundId, settings.volume, settings.duration, options?.onEnded);
}
