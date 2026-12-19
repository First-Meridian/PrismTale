import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type ContextPreview, type ContextSettings, type Message, type Session } from "../lib/api";
import { Dialog } from "./Dialog";
import { Select } from "./Select";

export function ContextPanel({ session, messages, estimate, busy, onClose }: {
  session: Session; messages: Message[]; estimate?: ContextPreview; busy: boolean; onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [settings, setSettings] = useState<ContextSettings>(session.context ?? { summary: "", summary_through_seq: 0 });
  const users = messages.filter((message) => message.role === "user");
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["session", session.id] });
    void queryClient.invalidateQueries({ queryKey: ["context", session.id] });
    void queryClient.invalidateQueries({ queryKey: ["runs", session.id] });
    void queryClient.invalidateQueries({ queryKey: ["document", session.id] });
  };
  const changed = JSON.stringify(settings) !== JSON.stringify(session.context ?? {});
  const save = useMutation({
    mutationFn: () => api.updateSession(session.id, { context: settings }),
    onSuccess: () => {
      invalidate();
      onClose();
    },
  });
  const summary = useMutation({
    mutationFn: async () => {
      if (changed) {
        await api.updateSession(session.id, { context: settings });
      }
      return api.summarize(session.id, settings.max_turns || 6);
    },
    onSuccess: () => {
      invalidate();
      onClose();
    },
  });
  const updating = busy || save.isPending || summary.isPending;
  const valid =
    [settings.max_turns, settings.context_window, settings.output_reserve].every(
      (value) => value == null || (Number.isSafeInteger(value) && value > 0),
    ) &&
    (!settings.context_window || settings.context_window >= 128) &&
    !(settings.context_window && settings.output_reserve && settings.output_reserve >= settings.context_window);

  return (
    <Dialog title="上下文管理" wide onClose={onClose}>
      <p className="text-sm text-loom-dim mb-4">
        有效历史与本轮输入会组装为上下文工具消息。修改正文会同步到聊天窗口；切换回复版本、删除消息或修改上下文后，旧摘要会自动失效。
      </p>
      {estimate && (
        <div className={estimate.exceeds_limit ? "error-banner" : "context-estimate"}>
          预计输入 ≈{estimate.input_tokens_estimate.toLocaleString()} tokens + 预留输出 {estimate.output_reserve.toLocaleString()}
          <br />
          {estimate.context_window ? `上下文上限 ${estimate.context_window.toLocaleString()}` : "模型上限未知，可按供应商说明填写"} · 当前组装 {estimate.message_count} 条消息
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-3 my-5">
        <label className="field">
          最近轮数
          <input
            type="number"
            min={1}
            step={1}
            placeholder="全部历史"
            value={settings.max_turns ?? ""}
            disabled={updating}
            onChange={(event) =>
              setSettings({ ...settings, max_turns: event.target.value ? Number(event.target.value) : null })
            }
          />
        </label>
        <label className="field">
          上下文上限（tokens）
          <input
            type="number"
            min={128}
            step={1}
            placeholder="未知 / 不设限"
            value={settings.context_window ?? ""}
            disabled={updating}
            onChange={(event) =>
              setSettings({ ...settings, context_window: event.target.value ? Number(event.target.value) : null })
            }
          />
        </label>
        <label className="field">
          预留输出（tokens）
          <input
            type="number"
            min={1}
            step={1}
            placeholder="沿用预设或默认"
            value={settings.output_reserve ?? ""}
            disabled={updating}
            onChange={(event) =>
              setSettings({ ...settings, output_reserve: event.target.value ? Number(event.target.value) : null })
            }
          />
        </label>
      </div>
      <p className="text-xs text-loom-dim mb-4">
        输入量为混合中英文估算，并非精确 tokenizer 计数。若估算输入加预留输出超限，将在发送前阻止请求；可调整最近轮数或删除不需要的消息。
      </p>
      {!valid && <p className="error-banner">请使用正整数；上下文上限至少为 128，且必须大于预留输出。</p>}
      <label className="field">
        较早历史摘要
        <textarea
          rows={6}
          disabled={updating}
          value={settings.summary ?? ""}
          onChange={(event) => setSettings({ ...settings, summary: event.target.value })}
        />
      </label>
      <label className="field mt-3">
        摘要替代范围
        <Select
          label="摘要覆盖到"
          value={String(settings.summary_through_seq ?? 0)}
          disabled={updating}
          onChange={(value) => setSettings({ ...settings, summary_through_seq: Number(value) })}
          options={[
            { value: "0", label: "不替代历史，仅补充背景" },
            ...users.map((message, index) => ({
              value: String(message.seq),
              label: `到第 ${index + 1} 轮`,
              description: message.content.slice(0, 60),
            })),
          ]}
        />
      </label>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="btn"
          disabled={updating || !valid || users.length <= (settings.max_turns || 6)}
          onClick={() => summary.mutate()}
        >
          {summary.isPending ? "正在启动摘要…" : "生成较早历史摘要"}
        </button>
        <span className="text-xs text-loom-dim">
          使用当前模型，保留最近 {settings.max_turns || 6} 轮{changed ? "（点击将自动保存当前设置并开始生成）" : ""}。
        </span>
      </div>
      {(save.error || summary.error) && <p className="error-banner">{save.error?.message || summary.error?.message}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          关闭
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={updating || !changed || !valid}
          onClick={() => save.mutate()}
        >
          {save.isPending ? "保存中…" : "保存上下文设置"}
        </button>
      </div>
    </Dialog>
  );
}
