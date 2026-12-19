import { useState } from "react";
import type { PresetField } from "../lib/api";
import type { Spec } from "../lib/presetTypes";
import { orderedPresetLayers, type PresetNodeKind } from "../lib/presetStructure";
import { Dialog } from "./Dialog";
import { Select } from "./Select";

export function PresetNodeDialog({ kind, spec, fields, initialTarget, onAdd, onClose }: {
  kind: PresetNodeKind; spec: Spec; fields: PresetField[]; initialTarget?: string;
  onAdd: (name: string, field: string, targetId: string, frozen?: boolean) => void; onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [field, setField] = useState("");
  const [frozen, setFrozen] = useState(true);
  const eligible = orderedPresetLayers(spec.layers);
  const [target, setTarget] = useState(initialTarget || eligible.at(-1)?.id || "");
  const used = spec.layers.flatMap((layer) => [layer.fill_field, ...layer.fragments.map((fragment) => fragment.fill_field)]);
  const [error, setError] = useState("");
  return <Dialog title={kind === "block" ? "新增块" : "新增层"} onClose={onClose}>
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); try { onAdd(name, field, target, kind === "layer" ? frozen : undefined); onClose(); } catch (error) { setError(String(error)); } }}>
      <label className="field">{kind === "block" ? "块名称" : "层名称"}<input autoFocus value={name} maxLength={200} onChange={(event) => setName(event.target.value)} placeholder={kind === "block" ? "例如：创作设定" : "例如：参与角色资料"} /></label>
      {kind === "layer" && <label className="field">填充字段<Select label="新增层的填充字段" value={field} onChange={(value) => {
        setField(value);
        const meta = fields.find((item) => item.value === value);
        setFrozen(meta?.default_frozen ?? true);
        if (!name.trim()) setName(meta?.label ?? "");
      }}
        options={fields.map((item) => ({ value: item.value, label: item.label, description: item.description, disabled: Boolean(item.value && used.includes(item.value)) }))} /></label>}
      <label className="field">{kind === "block" ? "插入到此块之后" : "所属块"}<Select label="新内容插入位置" value={target} onChange={setTarget}
        options={eligible.length ? eligible.map((layer) => ({ value: layer.id, label: layer.name })) : [{ value: "", label: "预设开头" }]} /></label>
      {kind === "layer" && field !== "conversation_context" && <label className="field">冻结方式<Select
        label="新增层的冻结方式"
        value={frozen ? "frozen" : "syncable"}
        onChange={(value) => setFrozen(value === "frozen")}
        options={[
          { value: "frozen", label: "随会话冻结", description: "创建对话时固定，后续修改预设不影响旧对话" },
          { value: "syncable", label: "允许同步到已有对话", description: "不冻结，修改保存后可在已有对话顶部同步更新" },
        ]}
      /></label>}
      <p className="text-xs text-loom-dim">{kind === "block" ? "块是收纳层的容器，不绑定字段。创建后可添加角色、世界观、文风等独立层。" : field === "reply_instruction" ? "创建时填入默认回复引导，随后可编辑正文与位置。不会在每轮覆盖你的修改。" : field === "turn_direction" || field === "reply_revision" ? "平时无指导或修改要求时不发送；触发时按此层的位置、角色和模板填入。" : "每层独立设置字段、正文、消息角色和插入位置；资料在创建会话时填入，对话上下文每轮更新。"}</p>
      {kind === "layer" && !eligible.length && <p className="error-banner">请先添加一个块来收纳层。</p>}
      {error && <p className="error-banner">{error}</p>}
      <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>取消</button><button className="btn primary" disabled={!name.trim() || (kind === "layer" && (!fields.length || !eligible.length))}>添加</button></div>
    </form>
  </Dialog>;
}
