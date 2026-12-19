import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Dialog } from "../components/Dialog";
import { SoundSettingsCard } from "../components/SoundSettingsCard";
import { api, backupApi } from "../lib/api";
import { usePersistentDraft } from "../lib/usePersistentDraft";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function Settings() {
  const queryClient = useQueryClient();
  const macros = useQuery({ queryKey: ["settings", "macros"], queryFn: api.getGlobalMacros });
  const prefs = useQuery({ queryKey: ["settings", "preferences"], queryFn: api.getPreferences });
  const backupInfo = useQuery({ queryKey: ["backup", "info"], queryFn: backupApi.info });
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [backupError, setBackupError] = useState("");

  const macroDraft = usePersistentDraft<{ key: string; value: string }[]>(
    "app-settings-macros-draft",
    macros.data ? Object.entries(macros.data.macros).map(([key, value]) => ({ key, value })) : undefined,
    [],
  );
  const { value: rows, setValue: setRows } = macroDraft;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [retentionInput, setRetentionInput] = useState<string>("20");
  const [prefsNotice, setPrefsNotice] = useState<string>("");
  const [renderNotice, setRenderNotice] = useState<string>("");
  const [iframeDepthInput, setIframeDepthInput] = useState<string>("4");

  useEffect(() => {
    if (prefs.data !== undefined) {
      setRetentionInput(String(prefs.data.log_retention_turns));
      setIframeDepthInput(String(prefs.data.iframe_render_depth ?? 4));
    }
  }, [prefs.data?.log_retention_turns, prefs.data?.iframe_render_depth]);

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
    mutationFn: (turns: number) => api.putPreferences({ log_retention_turns: turns }),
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

  const saveRenderPrefs = useMutation({
    mutationFn: (patch: {
      allow_external_media?: boolean;
      enable_html_render?: boolean;
      enable_iframe_sandbox?: boolean;
      iframe_render_depth?: number;
    }) => api.putPreferences(patch),
    onSuccess: (result) => {
      queryClient.setQueryData(["settings", "preferences"], result);
      setRenderNotice("已保存内容渲染与安全偏好。");
    },
  });

  const macroDirty = macroDraft.dirty;

  return (
    <section className="settings-page mx-auto max-w-4xl">
      <h1 className="page-title">设置</h1>
      <p className="mt-2 text-sm text-ui-dim">
        管理提示音、全局变量与存储策略。角色、世界观、文风与常用指导词在<Link className="text-button" to="/characters">资料库</Link>维护。
      </p>
      {macros.error && <p className="error-banner">设置加载失败：{macros.error.message}</p>}
      {macroDraft.restored && <p className="warning-banner">已恢复浏览器中的未保存草稿。</p>}
      {macroDraft.storageError && <p className="error-banner">{macroDraft.storageError}</p>}
      {macroDirty && (
        <p className="text-xs text-ui-dim mt-3">
          {macroDraft.storageError ? "草稿尚未持久保存，请勿关闭页面。" : "草稿已保留在本机，保存后用于之后创建的对话。"}
          <button type="button" className="text-button ml-2" onClick={() => setConfirmDiscard(true)}>
            放弃草稿
          </button>
        </p>
      )}

      <SoundSettingsCard />

      <div className="settings-card border-b border-ui-line">
        <div className="flex items-center justify-between text-xs text-ui-dim">
          <span className="font-semibold uppercase tracking-wide">内容渲染与安全</span>
          <span className="font-mono">L1 DOMPurify + L2 无同源沙盒</span>
        </div>
        <p className="mt-3 mb-4 text-xs leading-6 text-ui-dim">
          控制 AI 回复与状态栏美化正则的 HTML 渲染级别。L1 级纯 HTML/CSS 通过 DOMPurify 清洗并限制在单条消息作用域内；L2 级含脚本的交互卡片运行在无 <code>allow-same-origin</code> 的独立沙盒 iframe 中，无法访问宿主数据与接口。
        </p>
        <div className="space-y-3 text-sm">
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              className="mt-1"
              checked={prefs.data?.enable_html_render ?? true}
              disabled={saveRenderPrefs.isPending || prefs.isLoading}
              onChange={(e) => {
                setRenderNotice("");
                saveRenderPrefs.mutate({ enable_html_render: e.target.checked });
              }}
            />
            <span>
              <strong className="block text-sm font-medium text-ui-ink">启用安全 HTML / CSS 状态栏渲染（L1）</strong>
              <small className="text-xs text-ui-dim">支持角色卡与酒馆正则生成的表格、状态栏与美化卡片；关闭后回退为纯 Markdown。</small>
            </span>
          </label>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              className="mt-1"
              checked={prefs.data?.enable_iframe_sandbox ?? true}
              disabled={saveRenderPrefs.isPending || prefs.isLoading || !(prefs.data?.enable_html_render ?? true)}
              onChange={(e) => {
                setRenderNotice("");
                saveRenderPrefs.mutate({ enable_iframe_sandbox: e.target.checked });
              }}
            />
            <span>
              <strong className="block text-sm font-medium text-ui-ink">启用交互式 HTML 沙盒 iframe（L2）</strong>
              <small className="text-xs text-ui-dim">自动隔离含 <code>&lt;script&gt;</code> 或完整 <code>&lt;html&gt;</code> 的前端美化卡片，通过安全消息通道自适应高度。</small>
            </span>
          </label>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              className="mt-1"
              checked={prefs.data?.allow_external_media ?? false}
              disabled={saveRenderPrefs.isPending || prefs.isLoading}
              onChange={(e) => {
                setRenderNotice("");
                saveRenderPrefs.mutate({ allow_external_media: e.target.checked });
              }}
            />
            <span>
              <strong className="block text-sm font-medium text-ui-ink">允许加载外部图片与音视频链接</strong>
              <small className="text-xs text-ui-dim">默认关闭以防外链追踪；开启后将正常渲染 Markdown 与 HTML 中的远程图片。</small>
            </span>
          </label>
          <div className="flex flex-wrap items-end gap-3 pt-1 max-w-md">
            <label className="field flex-1">
              默认自动挂载交互沙盒的最近楼层数（0 – 50）
              <input
                type="number"
                min={0}
                max={50}
                step={1}
                value={iframeDepthInput}
                disabled={saveRenderPrefs.isPending || prefs.isLoading}
                onChange={(e) => {
                  setIframeDepthInput(e.target.value);
                  setRenderNotice("");
                }}
              />
              <small>超出该深度的较早楼层显示轻量占位卡片，点击即可按需激活。</small>
            </label>
            <button
              type="button"
              className="btn subtle"
              disabled={
                saveRenderPrefs.isPending ||
                !Number.isInteger(Number(iframeDepthInput)) ||
                Number(iframeDepthInput) < 0 ||
                Number(iframeDepthInput) > 50 ||
                Number(iframeDepthInput) === (prefs.data?.iframe_render_depth ?? 4)
              }
              onClick={() => saveRenderPrefs.mutate({ iframe_render_depth: Number(iframeDepthInput) })}
            >
              保存深度
            </button>
          </div>
          {saveRenderPrefs.error && <p className="error-banner">{saveRenderPrefs.error.message}</p>}
          {renderNotice && <p className="text-xs text-green-400" role="status">{renderNotice}</p>}
        </div>
      </div>

      <div className="settings-card border-b border-ui-line">
        <div className="flex items-center justify-between text-xs text-ui-dim">
          <span className="font-semibold uppercase tracking-wide">全局宏</span>
          <span className="font-mono">{rows.length} 条</span>
        </div>

        <p className="mt-3 mb-4 text-xs leading-6 text-ui-dim">
          创建对话时，宏会取值并冻结。优先级：内置 → 预设宏 → 全局宏 → 预设变量。
        </p>
        <ul className="macro-rows mt-2 space-y-2">
          {rows.map((row, index) => (
            <li key={index} className="flex items-center gap-2">
              <input
                className="w-56 rounded border border-ui-line bg-ui-bg px-2 py-1 font-mono text-xs text-ui-ink"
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
                className="flex-1 rounded border border-ui-line bg-ui-bg px-2 py-1 text-xs text-ui-ink"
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
            <li className="text-xs text-ui-dim">还没有全局宏。</li>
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
            <span className="text-xs text-ui-dim">有未保存的修改</span>
          ) : save.isSuccess ? (
            <span className="text-xs text-green-400">已保存</span>
          ) : null}
        </div>

        <p className="mt-3 text-[11px] text-ui-dim">
          常见需要填的：<code>current_chapter_file</code>、<code>target_length</code>、
          <code>conversation_id</code>、<code>perspective_rules</code>、<code>ipc_pipe_name</code>
          （常见写作类预设会用到这些变量）。
        </p>
      </div>

      <div className="settings-card border-b border-ui-line">
        <div className="flex items-center justify-between text-xs text-ui-dim">
          <span className="font-semibold uppercase tracking-wide">请求日志与存储</span>
          <span className="font-mono">默认 20 轮</span>
        </div>
        <p className="mt-3 mb-4 text-xs leading-6 text-ui-dim">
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

      <div className="settings-card">
        <div className="flex items-center justify-between text-xs text-ui-dim">
          <span className="font-semibold uppercase tracking-wide">数据备份与运行状态</span>
          <span className="font-mono">
            {backupInfo.data
              ? `Schema v${backupInfo.data.schema_version} · ${formatBytes(backupInfo.data.db_size_bytes)}${backupInfo.data.wal_size_bytes ? ` (+${formatBytes(backupInfo.data.wal_size_bytes)} WAL)` : ""}`
              : "SQLite WAL"}
          </span>
        </div>
        <p className="mt-3 mb-4 text-xs leading-6 text-ui-dim">
          使用 SQLite 在线事务快照（<code>.backup()</code>）打包完整数据库与所有角色头像图片为单个 <code>.zip</code> 归档，无需停服即可安全备份迁移。若需公网或 Docker 部署，建议通过环境变量 <code>APP_AUTH_PASSWORD</code> 开启访问密码保护。
        </p>
        {backupInfo.data && (
          <div className="mb-4 flex flex-wrap gap-2 text-xs">
            <span className={`badge ${backupInfo.data.auth_enabled ? "text-green-400" : ""}`}>
              {backupInfo.data.auth_enabled ? "访问保护：已开启密码登录" : "访问保护：本地免密模式"}
            </span>
            <span className="badge">会话 {backupInfo.data.counts?.sessions ?? 0}</span>
            <span className="badge">消息 {backupInfo.data.counts?.messages ?? 0}</span>
            <span className="badge">预设 {backupInfo.data.counts?.presets ?? 0}</span>
            <span className="badge">资料卡 {backupInfo.data.counts?.characters ?? 0}</span>
            <span className="badge">世界书 {backupInfo.data.counts?.lorebooks ?? 0}</span>
            <span className="badge">正则 {backupInfo.data.counts?.regex_rules ?? 0}</span>
            {(backupInfo.data.counts?.variables_sessions ?? 0) > 0 && (
              <span className="badge">含变量会话 {backupInfo.data.counts?.variables_sessions}</span>
            )}
            <span className="badge">头像文件 {backupInfo.data.avatar_files_count ?? 0}</span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn primary"
            disabled={downloadingBackup}
            onClick={async () => {
              setBackupError("");
              setDownloadingBackup(true);
              try {
                const resp = await fetch("/api/backup/export");
                if (!resp.ok) throw new Error(`导出失败 (HTTP ${resp.status})`);
                const blob = await resp.blob();
                const cd = resp.headers.get("content-disposition") || "";
                const m = cd.match(/filename="([^"]+)"/i);
                const filename = m?.[1] || `prismtale-backup-${new Date().toISOString().slice(0, 10)}.zip`;
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = filename;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              } catch (err) {
                setBackupError(err instanceof Error ? err.message : String(err));
              } finally {
                setDownloadingBackup(false);
              }
            }}
          >
            <Download size={14} />
            <span>{downloadingBackup ? "正在打包快照…" : "一键下载完整备份 (.zip)"}</span>
          </button>
          <button
            type="button"
            className="btn subtle"
            disabled={backupInfo.isFetching}
            onClick={() => void backupInfo.refetch()}
          >
            刷新统计
          </button>
        </div>
        {(backupError || backupInfo.error) && (
          <p className="error-banner">{backupError || backupInfo.error?.message}</p>
        )}
      </div>

      {confirmDiscard && (
        <Dialog title="放弃未保存草稿" onClose={() => setConfirmDiscard(false)}>
          <p className="text-sm text-ui-dim leading-7">确认放弃当前全局宏草稿并恢复为上次已保存的配置？</p>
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
