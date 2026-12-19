import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { presetsApi, type PreviewOut } from "../lib/api";
import { Select } from "./Select";

type Row = { index: number; left: string; right: string; same: boolean };

function diffMessages(left: PreviewOut | undefined, right: PreviewOut | undefined): Row[] {
  const a = left?.messages ?? [];
  const b = right?.messages ?? [];
  const rows: Row[] = [];
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const l = a[index];
    const r = b[index];
    const leftText = l ? `${l.role}: ${l.content}` : "（缺失）";
    const rightText = r ? `${r.role}: ${r.content}` : "（缺失）";
    rows.push({ index, left: leftText, right: rightText, same: leftText === rightText });
  }
  return rows;
}

/** Compare the assembled result of two versions (PRESET-SPEC §7 diff). */
export function VersionDiff({ presetId }: { presetId: string }) {
  const versions = useQuery({
    queryKey: ["versions", presetId],
    queryFn: () => presetsApi.versions(presetId),
  });

  const items = versions.data?.items ?? [];
  const [leftId, setLeftId] = useState("");
  const [rightId, setRightId] = useState("");

  useEffect(() => {
    if (items.length >= 2 && !leftId && !rightId) {
      setLeftId(items[1].id);
      setRightId(items[0].id);
    }
  }, [items, leftId, rightId]);

  const load = (versionId: string) =>
    presetsApi.detail(versionId).then((detail) => presetsApi.previewSpec(detail.spec, { seed: 42 }));

  const left = useQuery<PreviewOut>({
    queryKey: ["version-preview", leftId],
    queryFn: () => load(leftId),
    enabled: Boolean(leftId),
  });
  const right = useQuery<PreviewOut>({
    queryKey: ["version-preview", rightId],
    queryFn: () => load(rightId),
    enabled: Boolean(rightId),
  });

  if (versions.isLoading) return <p className="text-xs text-loom-dim">正在加载版本…</p>;
  if (versions.error || left.error || right.error) return <p className="error-banner">{versions.error?.message || left.error?.message || right.error?.message}</p>;
  if (items.length < 2) {
    return <p className="text-xs text-loom-dim">这个预设只有一个版本，还没有可对比的对象。</p>;
  }

  const rows = diffMessages(left.data, right.data);
  const changed = rows.filter((row) => !row.same).length;

  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1 text-loom-dim">
          A
          <Select label="对比版本 A" className="select-compact" value={leftId} onChange={setLeftId}
            options={items.map((item) => ({ value: item.id, label: `v${item.version}` }))} />
        </label>
        <label className="flex items-center gap-1 text-loom-dim">
          B
          <Select label="对比版本 B" className="select-compact" value={rightId} onChange={setRightId}
            options={items.map((item) => ({ value: item.id, label: `v${item.version}` }))} />
        </label>
        <span className="font-mono text-loom-dim">
          chars {left.data?.chars ?? "-"} → {right.data?.chars ?? "-"} · 消息{" "}
          {rows.filter((row) => row.left !== "（缺失）").length} →{" "}
          {rows.filter((row) => row.right !== "（缺失）").length} · 差异 {changed} 条
        </span>
      </div>

      <ul className="max-h-56 space-y-1 overflow-auto">
        {rows
          .filter((row) => !row.same)
          .map((row) => (
            <li key={row.index} className="rounded border border-loom-line/60 p-1">
              <div className="font-mono text-[10px] text-loom-dim">#{row.index}</div>
              <div className="whitespace-pre-wrap break-words text-red-300/80">
                − {row.left.slice(0, 160)}
              </div>
              <div className="whitespace-pre-wrap break-words text-green-300/80">
                + {row.right.slice(0, 160)}
              </div>
            </li>
          ))}
        {left.isFetching || right.isFetching || !left.data || !right.data ? <li className="text-loom-dim">正在装配对比结果…</li> : changed === 0 ? <li className="text-loom-dim">两版装配结果逐条一致。</li> : null}
      </ul>
    </div>
  );
}
