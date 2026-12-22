import { Bell, RotateCcw, Square, Volume2, VolumeX } from "lucide-react";
import { useEffect, useId, useState, type CSSProperties } from "react";
import { Select } from "./Select";
import {
  DURATION_STEP,
  ERROR_SOUND_OPTIONS,
  MAX_DURATION,
  MAX_VOLUME,
  MIN_DURATION,
  MIN_VOLUME,
  SUCCESS_SOUND_OPTIONS,
  formatDurationSeconds,
  isDefaultSoundSettings,
  previewNotificationSound,
  soundLabel,
  stopActiveNotificationSound,
  unlockNotificationAudio,
  type ErrorSoundId,
  type NotificationOutcome,
  type SoundId,
  type SoundNotificationSettings,
  type SuccessSoundId,
} from "../lib/notificationSound";
import { useSoundSettingsStore } from "../stores/soundSettings";

type SliderStyle = CSSProperties & {
  "--attr-min": number;
  "--attr-max": number;
  "--control-value": number;
};

export function SoundSettingsCard() {
  const settings = useSoundSettingsStore((state) => state.settings);
  const storageError = useSoundSettingsStore((state) => state.storageError);
  const update = useSoundSettingsStore((state) => state.update);
  const reset = useSoundSettingsStore((state) => state.reset);

  const volumeId = useId();
  const durationId = useId();
  const [playingOutcome, setPlayingOutcome] = useState<NotificationOutcome | null>(null);
  const [notice, setNotice] = useState<{ kind: "info" | "warn"; text: string } | null>(null);

  useEffect(() => () => stopActiveNotificationSound(), []);

  const selectedSuccess = SUCCESS_SOUND_OPTIONS.find((item) => item.value === settings.successSound);
  const selectedError = ERROR_SOUND_OPTIONS.find((item) => item.value === settings.errorSound);
  const isDefault = isDefaultSoundSettings(settings);

  const triggerPreview = async (
    outcome: NotificationOutcome,
    nextSettings: SoundNotificationSettings = settings,
    overrideSoundId?: SoundId,
  ) => {
    unlockNotificationAudio();
    const targetSound = overrideSoundId ?? (outcome === "success" ? nextSettings.successSound : nextSettings.errorSound);
    const kindLabel = outcome === "success" ? "成功提示音" : "失败提示音";

    if (targetSound === "none") {
      setPlayingOutcome(null);
      setNotice({ kind: "warn", text: `${kindLabel}当前已设为静音，请先选择具体音效再试听。` });
      return;
    }
    if (nextSettings.volume <= 0) {
      setPlayingOutcome(null);
      setNotice({ kind: "warn", text: "当前音量为 0%（静音），请先调高音量再测试。" });
      return;
    }

    const label = soundLabel(outcome, targetSound);
    setPlayingOutcome(outcome);
    setNotice({
      kind: "info",
      text: `正在试听${kindLabel}「${label}」· 音量 ${nextSettings.volume}% · 时长 ${formatDurationSeconds(nextSettings.duration)}`,
    });

    const result = await previewNotificationSound(outcome, nextSettings, {
      soundId: targetSound,
      onEnded: () => {
        setPlayingOutcome((current) => (current === outcome ? null : current));
      },
    });

    if (!result.ok) {
      setPlayingOutcome(null);
      if (result.reason === "unsupported") {
        setNotice({ kind: "warn", text: "当前浏览器不支持 Web Audio API，无法播放提示音。" });
      } else if (result.reason === "blocked") {
        setNotice({ kind: "warn", text: "浏览器阻止了音频播放，请检查标签页静音状态后重试。" });
      } else {
        setNotice({ kind: "warn", text: "当前处于静音状态，未播放提示音。" });
      }
    }
  };

  const stopPreview = () => {
    stopActiveNotificationSound();
    setPlayingOutcome(null);
    setNotice({ kind: "info", text: "已停止试听。" });
  };

  const volumeStyle: SliderStyle = {
    "--attr-min": MIN_VOLUME,
    "--attr-max": MAX_VOLUME,
    "--control-value": settings.volume,
  };

  const durationStyle: SliderStyle = {
    "--attr-min": MIN_DURATION,
    "--attr-max": MAX_DURATION,
    "--control-value": settings.duration,
  };

  return (
    <div className="settings-card">
      <div className="flex items-center justify-between text-xs text-ui-dim">
        <span className="font-semibold uppercase tracking-wide flex items-center gap-2 text-ui-ink">
          <Bell size={14} aria-hidden="true" />
          消息提示音
        </span>
        <span className={`badge ${settings.enabled ? "badge-success" : ""}`}>{settings.enabled ? "已开启" : "已关闭"}</span>
      </div>

      <p className="mt-3 mb-4 text-xs leading-6 text-ui-dim">
        当消息最终生成成功或发生失败时播放本地提示音，手动停止生成不会触发。提示音配置仅保存在当前浏览器，修改后立即生效。
      </p>

      <div className="sound-settings-topbar">
        <label className="sound-toggle-label">
          <input
            type="checkbox"
            role="switch"
            className="ui-switch"
            checked={settings.enabled}
            onChange={(event) => {
              unlockNotificationAudio();
              update({ enabled: event.target.checked });
              setNotice(null);
            }}
          />
          <span>启用消息生成提示音</span>
        </label>
        <div className="flex items-center gap-3">
          {!settings.enabled && (
            <span className="text-xs text-ui-dim">自动提醒已关闭，仍可调整并试听</span>
          )}
          <button
            type="button"
            className="text-button text-xs text-ui-dim inline-flex items-center gap-1"
            disabled={isDefault}
            onClick={() => {
              stopActiveNotificationSound();
              setPlayingOutcome(null);
              reset();
              setNotice({ kind: "info", text: "已恢复默认提示音配置。" });
            }}
          >
            <RotateCcw size={12} aria-hidden="true" />
            恢复默认
          </button>
        </div>
      </div>

      <div className={`sound-settings-grid mt-4 ${!settings.enabled ? "sound-settings-muted" : ""}`}>
        <div className="sound-control-panel">
          <div className="sound-control-header">
            <span className="sound-control-title">生成成功音效</span>
            <button
              type="button"
              className={`btn sound-inline-test ${playingOutcome === "success" ? "is-playing" : ""}`}
              disabled={settings.successSound === "none"}
              onClick={() => void triggerPreview("success")}
              aria-label="试听生成成功音效"
            >
              <Volume2 size={13} aria-hidden="true" />
              试听
            </button>
          </div>
          <Select
            label="生成成功音效"
            value={settings.successSound}
            searchable={false}
            options={[...SUCCESS_SOUND_OPTIONS]}
            onChange={(value) => {
              const nextSound = value as SuccessSoundId;
              const next = update({ successSound: nextSound });
              if (nextSound !== "none" && next.volume > 0) {
                void triggerPreview("success", next, nextSound);
              } else {
                setNotice(null);
              }
            }}
          />
          {selectedSuccess && (
            <p className="sound-control-desc">{selectedSuccess.description}</p>
          )}
        </div>

        <div className="sound-control-panel">
          <div className="sound-control-header">
            <span className="sound-control-title">生成失败音效</span>
            <button
              type="button"
              className={`btn sound-inline-test ${playingOutcome === "error" ? "is-playing" : ""}`}
              disabled={settings.errorSound === "none"}
              onClick={() => void triggerPreview("error")}
              aria-label="试听生成失败音效"
            >
              <Volume2 size={13} aria-hidden="true" />
              试听
            </button>
          </div>
          <Select
            label="生成失败音效"
            value={settings.errorSound}
            searchable={false}
            options={[...ERROR_SOUND_OPTIONS]}
            onChange={(value) => {
              const nextSound = value as ErrorSoundId;
              const next = update({ errorSound: nextSound });
              if (nextSound !== "none" && next.volume > 0) {
                void triggerPreview("error", next, nextSound);
              } else {
                setNotice(null);
              }
            }}
          />
          {selectedError && (
            <p className="sound-control-desc">{selectedError.description}</p>
          )}
        </div>
      </div>

      <div className={`sound-settings-grid mt-4 ${!settings.enabled ? "sound-settings-muted" : ""}`}>
        <div className="sound-control-panel">
          <div className="sound-slider-header">
            <label htmlFor={volumeId} className="sound-control-title">
              音量
            </label>
            <output htmlFor={volumeId} className="sound-slider-value">
              {settings.volume === 0 ? (
                <span className="inline-flex items-center gap-1">
                  <VolumeX size={13} aria-hidden="true" />
                  0%（静音）
                </span>
              ) : (
                `${settings.volume}%`
              )}
            </output>
          </div>
          <input
            id={volumeId}
            type="range"
            className="ui-slider"
            min={MIN_VOLUME}
            max={MAX_VOLUME}
            step={1}
            value={settings.volume}
            aria-valuetext={settings.volume === 0 ? "静音 0%" : `${settings.volume}%`}
            style={volumeStyle}
            onChange={(event) => {
              update({ volume: Number(event.target.value) });
            }}
          />
          <div className="sound-slider-scale" aria-hidden="true">
            <span>0%</span>
            <span>50%</span>
            <span>100%</span>
          </div>
        </div>

        <div className="sound-control-panel">
          <div className="sound-slider-header">
            <label htmlFor={durationId} className="sound-control-title">
              提示时长
            </label>
            <output htmlFor={durationId} className="sound-slider-value">
              {formatDurationSeconds(settings.duration)}
            </output>
          </div>
          <input
            id={durationId}
            type="range"
            className="ui-slider"
            min={MIN_DURATION}
            max={MAX_DURATION}
            step={DURATION_STEP}
            value={settings.duration}
            aria-valuetext={formatDurationSeconds(settings.duration)}
            style={durationStyle}
            onChange={(event) => {
              update({ duration: Number(event.target.value) });
            }}
          />
          <div className="sound-slider-scale" aria-hidden="true">
            <span>短促 0.15 秒</span>
            <span>标准 0.60 秒</span>
            <span>悠长 2.50 秒</span>
          </div>
        </div>
      </div>

      <div className="sound-test-bar mt-4">
        <button
          type="button"
          className={`btn primary ${playingOutcome === "success" ? "is-playing" : ""}`}
          disabled={settings.successSound === "none"}
          onClick={() => void triggerPreview("success")}
        >
          <Volume2 size={14} aria-hidden="true" />
          {playingOutcome === "success" ? "正在测试成功音量…" : "测试成功音量"}
        </button>
        <button
          type="button"
          className={`btn ${playingOutcome === "error" ? "is-playing" : ""}`}
          disabled={settings.errorSound === "none"}
          onClick={() => void triggerPreview("error")}
        >
          <Volume2 size={14} aria-hidden="true" />
          {playingOutcome === "error" ? "正在测试失败音量…" : "测试失败音量"}
        </button>
        {playingOutcome && (
          <button type="button" className="btn subtle" onClick={stopPreview}>
            <Square size={12} aria-hidden="true" />
            停止试听
          </button>
        )}
      </div>

      {notice && (
        <p
          className={`mt-3 text-xs ${notice.kind === "warn" ? "text-yellow-300" : "text-ui-dim"}`}
          role="status"
        >
          {notice.text}
        </p>
      )}
      {storageError && <p className="warning-banner">{storageError}</p>}
    </div>
  );
}
