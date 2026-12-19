import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Dialog } from "../components/Dialog";
import { SoundSettingsCard } from "../components/SoundSettingsCard";
import { api } from "../lib/api";
import { usePersistentDraft } from "../lib/usePersistentDraft";

export default function Settings() {
  const queryClient = useQueryClient();
  const macros = useQuery({ queryKey: ["settings", "macros"], queryFn: api.getGlobalMacros });
  const prefs = useQuery({ queryKey: ["settings", "preferences"], queryFn: api.getPreferences });

  const macroDraft = usePersistentDraft<{ key: string; value: string }[]>(
    "loom-settings-macros-draft",
    macros.data ? Object.entries(macros.data.macros).map(([key, value]) => ({ key, value })) : undefined,
    [],
  );
  const { value: rows, setValue: setRows } = macroDraft;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [retentionInput, setRetentionInput] = useState<string>("20");
  const [prefsNotice, setPrefsNotice] = useState<string>("");

  useEffect(() => {
    if (prefs.data !== undefined) {
      setRetentionInput(String(prefs.data.log_retention_turns));
    }
  }, [prefs.data?.log_retention_turns]);

  const save = useMutation({
    mutationFn: (snapshot: { key: string; value: string }[]) => {
      const payload: Record<string, string> = {};
      for (const row of snapshot) {
        const key = row.key.trim();
        if (!key && row.value) throw new Error("有内容的宏必须填写名称。");
        if (key && Object.prototype.hasOwnProperty.call(payload, key)) throw new Error(`宏名重复：${key}`);
        if (key) payload[key] = row.value;
      }
      return api.putGlobalMacros(payload);
    },
    onSuccess: (result, snapshot) => {
      macroDraft.saved(snapshot, Object.entries(result.macros).map(([key, value]) => ({ key, value })));
      void queryClient.invalidateQueries({ queryKey: ["settings", "macros"] });
      void queryClient.invalidateQueries({ queryKey: ["preview"] });
    },
  });

  const parsedRetention = retentionInput.trim() === "" ? NaN : Number(retentionInput);
  const retentionValid = Number.isInteger(parsedRetention) && parsedRetention >= 0 && parsedRetention <= 5000;
  const retentionDirty = prefs.data !== undefined && retentionValid && parsedRetention !== prefs.data.log_retention_turns;

  const savePrefs = useMutation({
    mutationFn: (turns: number) => api.putPreferences(turns),
    onSuccess: (result) => {
      queryClient.setQueryData(["settings", "preferences"], result);
      void queryClient.invalidateQueries({ queryKey: ["logs"] });
      setPrefsNotice(
        result.pruned_logs && result.pruned_logs > 0
          ? `已保存设置，并顺带清理精简了 ${result.pruned_logs} 条历史旧请求报文。`
          : "已保存日志保留策略。",
      );
    },
  });

  const macroDirty = macroDraft.dirty;

  return (
    <section className="settings-page mx-auto max-w-4xl">
      <h1 className="page-title">设置</h1>
      <p className="mt-2 text-sm text-loom-dim">
        管理提示音、全局变量与存储策略。角色、世界观、文风与常用指导词在<Link className="text-button" to="/characters">资料库</Link>维护。
      </p>
      {macros.error && <p className="error-banner">设置加载失败：{macros.error.message}</p>}
      {macroDraft.restored && <p className="warning-banner">已恢复浏览器中的未保存草稿。</p>}
      {macroDraft.storageError && <p className="error-banner">{macroDraft.storageError}</p>}
      {macroDirty && (
        <p className="text-xs text-loom-dim mt-3">
          {macroDraft.storageError ? "草稿尚未持久保存，请勿关闭页面。" : "草稿已保留在本机，保存后用于之后创建的对话。"}
          <button type="button" className="text-button ml-2" onClick={() => setConfirmDiscard(true)}>
            放弃草稿
          </button>
        </p>
      )}

      <SoundSettingsCard />

      <div className="settings-card border-b border-loom-line">
        <div className="flex items-center justify-between text-xs text-loom-dim">
          <span className="font-semibold uppercase tracking-wide">全局宏</span>
          <span className="font-mono">{rows.length} 条</span>
        </div>

        <p className="mt-3 mb-4 text-xs leading-6 text-loom-dim">
          创建对话时，宏会取值并冻结。优先级：内置 → 预设宏 → 全局宏 → 预设变量。
        </p>
        <ul className="macro-rows mt-2 space-y-2">
          {rows.map((row, index) => (
            <li key={index} className="flex items-center gap-2">
              <input
                className="w-56 rounded border border-loom-line bg-loom-bg px-2 py-1 font-mono text-xs text-loom-ink"
                placeholder="宏名（不含花括号）"
                aria-label={`宏 ${index + 1} 的名称`}
                value={row.key}
                onChange={(event) =>
                  setRows((current) =>
                    current.map((item, position) =>
                      position === index ? { ...item, key: event.target.value } : item,
                    ),
                  )
                }
              />
              <input
                className="flex-1 rounded border border-loom-line bg-loom-bg px-2 py-1 text-xs text-loom-ink"
                placeholder="值"
                aria-label={`宏 ${index + 1} 的值`}
                value={row.value}
                onChange={(event) =>
                  setRows((current) =>
                    current.map((item, position) =>
                      position === index ? { ...item, value: event.target.value } : item,
                    ),
                  )
                }
              />
              <button
                type="button"
                onClick={() =>
                  setRows((current) => current.filter((_item, position) => position !== index))
                }
                className="btn danger"
              >
                删除
              </button>
            </li>
          ))}
          {rows.length === 0 ? (
            <li className="text-xs text-loom-dim">还没有全局宏。</li>
          ) : null}
        </ul>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setRows((current) => [...current, { key: "", value: "" }])}
            className="btn"
          >
            添加一行
          </button>
          <button
            type="button"
            onClick={() => save.mutate(structuredClone(rows))}
            disabled={save.isPending || !macros.data || !macroDirty}
            className="btn primary"
          >
            {save.isPending ? "保存中…" : "保存全局宏"}
          </button>
          {save.error ? <span className="text-xs text-red-400">{String(save.error)}</span> : null}
          {macroDirty ? (
            <span className="text-xs text-loom-dim">有未保存的修改</span>
          ) : save.isSuccess ? (
            <span className="text-xs text-green-400">已保存</span>
          ) : null}
        </div>

        <p className="mt-3 text-[11px] text-loom-dim">
          常见需要填的：<code>current_chapter_file</code>、<code>target_length</code>、
          <code>conversation_id</code>、<code>perspective_rules</code>、<code>ipc_pipe_name</code>
          （常见写作类预设会用到这些变量）。
        </p>
      </div>

      <div className="settings-card">
        <div className="flex items-center justify-between text-xs text-loom-dim">
          <span className="font-semibold uppercase tracking-wide">请求日志与存储</span>
          <span className="font-mono">默认 20 轮</span>
        </div>
        <p className="mt-3 mb-4 text-xs leading-6 text-loom-dim">
          控制每条对话在「请求检查」中保留多少轮完整的发送报文（<code>request_json</code>）。超出轮数的较早记录仍保留耗时、状态与 Token 统计，但会自动释放庞大的报文文本以防数据库膨胀（设为 <code>0</code> 则不保留历史完整报文）。
        </p>
        <div className="flex flex-wrap items-end gap-3 max-w-md">
          <label className="field flex-1">
            每条会话保留最近完整报文轮数（0 – 5000）
            <input
              type="number"
              min={0}
              max={5000}
              step={1}
              aria-label="保留最近完整报文轮数"
              value={retentionInput}
              disabled={savePrefs.isPending || prefs.isLoading}
              onChange={(event) => {
                setRetentionInput(event.target.value);
                setPrefsNotice("");
              }}
            />
          </label>
          <button
            type="button"
            className="btn primary"
            disabled={savePrefs.isPending || !retentionValid || !retentionDirty}
            onClick={() => {
              if (retentionValid) savePrefs.mutate(parsedRetention);
            }}
          >
            {savePrefs.isPending ? "应用中…" : "保存并清理旧报文"}
          </button>
        </div>
        {!retentionValid && <p className="error-banner">请输入 0 到 5000 之间的整数。</p>}
        {savePrefs.error && <p className="error-banner">{savePrefs.error.message}</p>}
        {prefsNotice && <p className="mt-3 text-xs text-green-400" role="status">{prefsNotice}</p>}
      </div>

      {confirmDiscard && (
        <Dialog title="放弃未保存草稿" onClose={() => setConfirmDiscard(false)}>
          <p className="text-sm text-loom-dim leading-7">确认放弃当前全局宏草稿并恢复为上次已保存的配置？</p>
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setConfirmDiscard(false)}>
              取消
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                macroDraft.discard();
                setConfirmDiscard(false);
              }}
            >
              放弃草稿
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
