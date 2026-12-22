import { useQuery } from "@tanstack/react-query";
import { LockKeyhole } from "lucide-react";
import { api } from "../lib/api";
import { Dialog } from "./Dialog";
import { CopyButton } from "./Markdown";
import type { SpecLayer } from "../lib/presetTypes";
import { isFragmentFrozen, orderedPresetFragments, orderedPresetLayers } from "../lib/presetStructure";

type MaterialSnapshot = { name: string; revision: number; content: string };
type MaterialsSnapshot = { user?: MaterialSnapshot | null; participants?: MaterialSnapshot[];
  world_background?: MaterialSnapshot | null; writing_style?: MaterialSnapshot | null };

type FrozenPipeline = {
  layers: SpecLayer[];
  prefill: { enabled?: boolean; text?: string };
  params: Record<string, unknown>;
  tools: Record<string, unknown>;
  reply_instruction_initialized?: boolean;
};

export function FrozenPreset({ sessionId, model, onClose, inline = false }: { sessionId: string; model: string; onClose: () => void; inline?: boolean }) {
  const snapshot = useQuery({ queryKey: ["session-preset", sessionId], queryFn: () => api.getSessionPreset(sessionId) });
  const info = snapshot.data?.info;
  const sync = snapshot.data?.sync;
  const pipeline = snapshot.data?.pipeline as FrozenPipeline | undefined;
  const materials = snapshot.data?.materials as MaterialsSnapshot | undefined;
  const unfrozenFields = new Set(
    (pipeline?.layers ?? []).flatMap((layer) =>
      layer.fragments
        .filter((fragment) => !isFragmentFrozen(fragment, layer.fill_field))
        .map((fragment) => fragment.fill_field || layer.fill_field || "")
        .filter(Boolean),
    ),
  );
  const sources = [materials?.user && { label: "用户身份", field: "user_profile", ...materials.user },
    ...(materials?.participants ?? []).map((card) => ({ label: "参与角色", field: "character_profiles", ...card })),
    materials?.world_background && { label: "世界观与背景设定", field: "world_background", ...materials.world_background },
    materials?.writing_style && { label: "文风及示例", field: "writing_style", ...materials.writing_style }].filter(Boolean) as (MaterialSnapshot & { label: string; field: string })[];
  const anchors: Record<string, string> = { start: "开头", pre_history: "历史之前", post_history: "历史之后", end: "结尾" };
  const content = <>
    {snapshot.isLoading && <p className="text-sm text-ui-dim" role="status">正在读取冻结内容…</p>}
    {snapshot.error && <p className="error-banner" role="alert">{snapshot.error.message}<button className="text-button" onClick={() => void snapshot.refetch()}>重试</button></p>}
    {snapshot.data?.error && <p className="error-banner">{snapshot.data.error}</p>}
    {info && pipeline && <div className="frozen-preset">
      <div className="snapshot-heading"><div><h3>{info.name} <small>v{info.version}{sync ? ` · 非冻结层已同步至 v${sync.version}` : ""}</small></h3><p><LockKeyhole size={14} />已冻结 · 只读</p></div><CopyButton text={JSON.stringify(snapshot.data, null, 2)} label="复制快照" /></div>
      <p className="snapshot-notice">冻结层的宏已转换为具体值，修改预设库、全局宏或角色资料不会改变已冻结内容；未勾选“随会话冻结”的层可通过同步更新。</p>
      <dl className="snapshot-meta"><div><dt>冻结时间</dt><dd>{new Date(info.frozen_at).toLocaleString()}</dd></div><div><dt>创建时模型</dt><dd>{info.model}</dd></div><div><dt>随机种子</dt><dd>{info.seed}</dd></div><div><dt>会话模式</dt><dd>{snapshot.data?.mode === "plain" ? "纯对话（未使用此预设）" : snapshot.data?.mode === "preset_no_prefill" ? "预设 · 无预填充" : "完整预设"}</dd></div>{sync && <div><dt>非冻结层同步</dt><dd>v{sync.version} · {new Date(sync.synced_at).toLocaleString()}</dd></div>}</dl>
      {info.origin === "migrated" && <p className="snapshot-notice">这是旧对话按冻结时的有效配置生成的快照，无法还原创建对话时的全部全局设置。</p>}
      {info.model !== model && <p className="snapshot-notice">当前请求使用 {model}；预设中的模型名称仍保留冻结时的值。</p>}
      <p className="snapshot-notice">块收纳层；对话上下文层的位置固定，内容每轮更新。回复通过 submit_reply 提交；旧预设没有上下文层时，使用原历史插入位置。</p>
      {!pipeline.reply_instruction_initialized && <p className="snapshot-notice">这份旧快照尚未包含可编辑的回复引导层，本会话沿用默认引导。需要自定义时，请在预设中编辑“回复提交引导”，保存新版本后创建会话。</p>}
      {sources.length > 0 && <section className="snapshot-blocks"><div className="snapshot-layer-title"><h4>本会话使用的资料</h4><span>{sources.length} 项</span></div>{sources.map((source, index) => <details key={index} className="snapshot-block">
        <summary><span>{source.label}：{source.name}</span><small>v{source.revision} · {unfrozenFields.has(source.field) ? "可随非冻结层同步" : "已冻结"}</small></summary><pre>{source.content}</pre>
      </details>)}</section>}
      <div className="snapshot-blocks">{orderedPresetLayers(pipeline.layers).map((layer) => {
        const fragments = orderedPresetFragments(layer.fragments).filter((fragment) => fragment.enabled && (layer.enabled || fragment.locked));
        if (!fragments.length) return null;
        return <section key={layer.id}><div className="snapshot-layer-title"><h4>块：{layer.name}</h4><span>{fragments.length} 层</span></div>{fragments.map((fragment) => {
          const injection = fragment.injection ?? layer.injection;
          const position = injection.mode === "depth" ? `距末尾 ${injection.depth} 条` : anchors[injection.anchor] || "按层顺序";
          const field = fragment.fill_field || layer.fill_field || "";
          const unfrozen = !isFragmentFrozen(fragment, layer.fill_field);
          const conditional = field === "turn_direction" || field === "reply_revision";
          return <details key={fragment.id} className="snapshot-block"><summary><span>层：{fragment.name}</span><small>{position} · {field === "conversation_context" ? "动态工具消息" : `${fragment.role} · ${fragment.content.length.toLocaleString()} 字`}{conditional ? " · 按需激活" : ""}{unfrozen ? " · 可同步层" : ""}</small></summary><pre>{field === "conversation_context" ? "每轮填入有效历史和本轮用户输入。" : fragment.content || "（此层求值后为空，不发送正文）"}</pre></details>;
        })}</section>;
      })}</div>
      {pipeline.prefill.enabled && <details className="snapshot-block"><summary><span>助手预填充</span><small>{pipeline.prefill.text?.length ?? 0} 字</small></summary><pre>{pipeline.prefill.text || "（空）"}</pre></details>}
      <details className="snapshot-block"><summary>采样参数与工具配置</summary><pre>{JSON.stringify({ params: pipeline.params, tools: pipeline.tools }, null, 2)}</pre></details>
    </div>}
  </>;
  if (inline) return content;
  return <Dialog title="本对话的冻结预设" wide onClose={onClose}>{content}</Dialog>;
}
