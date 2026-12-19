import { create } from "zustand";
import {
  DEFAULT_SOUND_SETTINGS,
  SOUND_SETTINGS_STORAGE_KEY,
  normalizeSoundSettings,
  readSoundSettings,
  writeSoundSettings,
  type SoundNotificationSettings,
} from "../lib/notificationSound.ts";

type SoundSettingsStore = {
  settings: SoundNotificationSettings;
  storageError: string | null;
  update: (patch: Partial<SoundNotificationSettings>) => SoundNotificationSettings;
  reset: () => SoundNotificationSettings;
  syncFromStorage: (raw?: string | null) => void;
};

export const useSoundSettingsStore = create<SoundSettingsStore>((set, get) => ({
  settings: readSoundSettings(),
  storageError: null,
  update: (patch) => {
    const next = normalizeSoundSettings({ ...get().settings, ...patch });
    const storageError = writeSoundSettings(next);
    set({ settings: next, storageError });
    return next;
  },
  reset: () => {
    const next = { ...DEFAULT_SOUND_SETTINGS };
    const storageError = writeSoundSettings(next);
    set({ settings: next, storageError });
    return next;
  },
  syncFromStorage: (raw) => {
    const next = raw !== undefined
      ? (raw ? normalizeSoundSettings(safeJsonParse(raw)) : { ...DEFAULT_SOUND_SETTINGS })
      : readSoundSettings();
    set({ settings: next, storageError: null });
  },
}));

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === SOUND_SETTINGS_STORAGE_KEY || event.key === null) {
      useSoundSettingsStore.getState().syncFromStorage(event.newValue);
    }
  });
}
