import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Layers, Pencil, Plus, Search, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Dialog } from "../components/Dialog";
import { presetsApi, type PresetSummary } from "../lib/api";

export default function Presets() {
  const presets = useQuery({ queryKey: ["presets"], queryFn: presetsApi.list });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const fileInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [creatingName, setCreatingName] = useState<string | null>(null);
  const [deletingPreset, setDeletingPreset] = useState<PresetSummary | null>(null);
  const [importing, setImporting] = useState(false);
  const [importNotice, setImportNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const items = (presets.data?.items ?? []).filter((item) =>
    item.name.toLowerCase().includes(query.toLowerCase().trim()),
  );

  const create = useMutation({
    mutationFn: (name: string) => presetsApi.create(name),
    onSuccess: (created) => {
      setCreatingName(null);
      void queryClient.invalidateQueries({ queryKey: ["presets"] });
      navigate(`/presets/${created.id}`);
    },
  });

  const duplicate = useMutation({
    mutationFn: (presetId: string) => presetsApi.duplicate(presetId),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["presets"] });
      navigate(`/presets/${created.id}`);
    },
  });

  const remove = useMutation({
    mutationFn: (presetId: string) => presetsApi.delete(presetId),
    onSuccess: () => {
      setDeletingPreset(null);
      void queryClient.invalidateQueries({ queryKey: ["presets"] });
    },
  });

  const handleImportFiles = async (files: File[]) => {
    setImporting(true);
    setImportNotice(null);
    let lastCreated: PresetSummary | null = null;
    let okCount = 0;
    const errors: string[] = [];
    const summaries: string[] = [];
    for (const file of files) {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as unknown;
        const baseName = file.name.replace(/\.json$/i, "").trim();
        lastCreated = await presetsApi.importPreset(parsed, baseName || undefined);
        okCount++;
        const report = lastCreated.import_report as Record<string, unknown> | undefined;
        if (report) {
          const parts: string[] = [];
          const markers = Array.isArray(report.mapped_markers) ? report.mapped_markers.length : 0;
          const depthCount = typeof report.depth_prompts === "number" ? report.depth_prompts : 0;
          const regexCount = typeof report.regex_rules_imported === "number" ? report.regex_rules_imported : 0;
          if (markers) parts.push(`${markers} 个 ST 槽位`);
          if (depthCount) parts.push(`${depthCount} 条 @D 深度注入`);
          if (regexCount) parts.push(`${regexCount} 条正则`);
          if (parts.length) summaries.push(`${lastCreated.name}（${parts.join(" · ")}）`);
        }
      } catch (err) {
        errors.push(`${file.name}：${err instanceof Error ? err.message : String(err)}`);
      }
    }
    setImporting(false);
    void queryClient.invalidateQueries({ queryKey: ["presets"] });
    if (errors.length > 0) {
      setImportNotice({
        kind: "err",
        text: `成功导入 ${okCount} / ${files.length} 个预设。\n${errors.join("\n")}`,
      });
    } else if (files.length === 1 && lastCreated && summaries.length === 0) {
      navigate(`/presets/${lastCreated.id}`);
    } else if (files.length === 1 && lastCreated) {
      setImportNotice({ kind: "ok", text: `已导入 ${summaries[0]}，默认启用经典多轮模式。` });
    } else {
      setImportNotice({
        kind: "ok",
        text: `已成功导入 ${okCount} 个预设${summaries.length ? "：" + summaries.join("；") : ""}。`,
      });
    }
  };

  return (
    <section className="page">
      <header className="page-header">
        <div className="page-heading">
          <h1 className="page-title">预设库</h1>
          <p className="page-description">
            管理提示词结构、内容层、后处理正则与生成参数。支持直接导入 SillyTavern 预设或原生预设 JSON 文件。
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn"
            disabled={importing}
            onClick={() => fileInput.current?.click()}
          >
            <Upload size={16} />
            {importing ? "导入中…" : "导入预设"}
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              create.reset();
              setCreatingName("新建预设");
            }}
          >
            <Plus size={16} />
            新建预设
          </button>
        </div>
      </header>
      <input
        ref={fileInput}
        type="file"
        multiple
        accept=".json"
        className="hidden"
        aria-label="导入预设文件"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length > 0) void handleImportFiles(files);
        }}
      />

      {importNotice && (
        <p className={importNotice.kind === "err" ? "error-banner notice whitespace-pre-wrap" : "replace-success-banner notice"} role="status">
          {importNotice.text}
        </p>
      )}
      {presets.error ? <p className="error-banner notice">{String(presets.error)}</p> : null}
      {duplicate.error ? <p className="error-banner notice">{String(duplicate.error)}</p> : null}

      <div className="library-search">
        <Search size={16} />
        <input
          aria-label="搜索预设"
          placeholder="搜索预设名称…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <span>{items.length} 个预设</span>
      </div>
      {presets.isLoading ? <p className="page-state text-ui-dim" role="status">加载中…</p> : null}
      {items.length > 0 && <ul className="preset-list">
        {items.map((preset) => (
          <li key={preset.id} className="preset-row">
            <div className="preset-row-icon">
              <Layers size={20} strokeWidth={1.5} />
            </div>
            <div className="preset-row-info">
              <div>
                <Link to={`/presets/${preset.id}`} className="preset-row-name">
                  {preset.name}
                </Link>
                <div className="preset-row-meta">
                  v{preset.version} · {preset.layers} 块 · {preset.fragments} 层 · {preset.protocol === "classic_chat" ? "经典多轮" : "工具上下文"}
                </div>
              </div>
              {preset.is_builtin ? <span className="badge">内置</span> : null}
            </div>
            <div className="preset-row-actions">
              <Link to={`/presets/${preset.id}`} className="btn subtle btn-sm">
                <Pencil size={14} />
                编辑
              </Link>
              <button
                type="button"
                className="btn subtle btn-sm"
                disabled={duplicate.isPending}
                onClick={() => duplicate.mutate(preset.id)}
                title="创建独立副本"
              >
                <Copy size={14} />
                复制
              </button>
              {!preset.is_builtin && (
                <button
                  type="button"
                  className="btn subtle btn-sm is-destructive"
                  disabled={remove.isPending}
                  onClick={() => {
                    remove.reset();
                    setDeletingPreset(preset);
                  }}
                >
                  <Trash2 size={14} />
                  删除
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>}
      {!presets.isLoading && !presets.error && items.length === 0 && (
        <div className="empty-state">
          <Layers size={28} strokeWidth={1.5} />
          <strong>没有找到匹配的预设</strong>
          <p>换个关键词试试，或新建、导入一个预设。</p>
        </div>
      )}

      {creatingName !== null && (
        <Dialog title="新建预设" onClose={() => { if (!create.isPending) setCreatingName(null); }}>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (creatingName.trim() && !create.isPending) create.mutate(creatingName.trim());
            }}
          >
            <label className="field">
              预设名称
              <input
                autoFocus
                maxLength={200}
                placeholder="输入新预设名称…"
                value={creatingName}
                disabled={create.isPending}
                onChange={(event) => setCreatingName(event.target.value)}
              />
            </label>
            <p className="form-note">
              将自动创建包含核心设定、资料库插槽（用户身份 / 角色 / 世界观 / 文风）、对话上下文与本轮回复指导的标准预设骨架。
            </p>
            {create.error && <p className="error-banner">{create.error.message}</p>}
            <div className="dialog-actions">
              <button type="button" className="btn" disabled={create.isPending} onClick={() => setCreatingName(null)}>
                取消
              </button>
              <button className="btn primary" disabled={create.isPending || !creatingName.trim()}>
                {create.isPending ? "创建中…" : "创建并进入编辑"}
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {deletingPreset && (
        <Dialog title="删除预设" onClose={() => { if (!remove.isPending) setDeletingPreset(null); }}>
          <p className="text-sm text-ui-dim leading-7">
            确认删除预设「{deletingPreset.name}」及其所有历史版本？已创建会话中保存的冻结预设快照不会受影响。
          </p>
          {remove.error && <p className="error-banner">{remove.error.message}</p>}
          <div className="dialog-actions">
            <button type="button" className="btn" disabled={remove.isPending} onClick={() => setDeletingPreset(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={remove.isPending}
              onClick={() => remove.mutate(deletingPreset.id)}
            >
              {remove.isPending ? "删除中…" : "确认删除"}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
