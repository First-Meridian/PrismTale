import type { CharacterCard, PresetDetail } from "../lib/api";
import { Select } from "./Select";

export function SessionMaterialSelect({ label, items, slot, value, disabled, onChange }: {
  label: string; items: CharacterCard[]; slot?: NonNullable<PresetDetail["fill_slots"]>[string];
  value: string; disabled: boolean; onChange: (id: string) => void;
}) {
  return <div className="space-y-2"><label className="field">{label}<Select label={label} value={value} disabled={disabled || slot?.available === false} searchable
    options={[{ value: "", label: "不使用资料库内容" }, ...items.map((item) => ({ value: item.id, label: item.name, description: (item.tags ?? []).join(" · ") }))]}
    onChange={onChange} /></label>
    {slot?.available === false && <p className="text-xs text-loom-dim">{slot.reason}</p>}
  </div>;
}
