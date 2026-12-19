import { useMutation, useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { api, type ModelRow, type Provider } from "../lib/api";
import { Dialog } from "./Dialog";

export function ProviderModelsDialog({ provider, onClose, onSaved }: {
  provider: Provider;
  onClose: () => void;
  onSaved: (provider: Provider) => void;
}) {
  const [search, setSearch] = useState("");
  const [choices, setChoices] = useState(() => new Map<string, boolean>());
  const catalogue = useQuery({
    queryKey: ["provider-model-catalogue", provider.id],
    queryFn: ({ signal }) => api.refreshModels(provider.id, signal),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const savedNames = new Set(provider.models ?? []);
  const modelMap = new Map<string, ModelRow>();
  for (const name of savedNames) modelMap.set(name, { name });
  for (const item of catalogue.data?.items ?? []) modelMap.set(item.name, item);
  const models = [...modelMap.values()];
  const selectedNames = models.filter((item) => choices.get(item.name) ?? savedNames.has(item.name)).map((item) => item.name);
  const selectedSet = new Set(selectedNames);
  const addedCount = selectedNames.filter((name) => !savedNames.has(name)).length;
  const removedCount = [...savedNames].filter((name) => !selectedSet.has(name)).length;
  const term = search.trim().toLowerCase();
  const visible = models.filter((item) =>
    item.name.toLowerCase().includes(term) || item.display_name?.toLowerCase().includes(term),
  );
  const save = useMutation({
    mutationFn: () => api.updateProviderModels(provider.id, selectedNames),
    onSuccess: onSaved,
  });
  const busy = catalogue.isFetching || save.isPending;
  const setChecked = (names: string[], checked: boolean) => setChoices((current) => {
    const next = new Map(current);
    for (const name of names) next.set(name, checked);
    return next;
  });

  return <Dialog wide title={`刷新模型 · ${provider.name}`} onClose={() => { if (!save.isPending) onClose(); }}>
    <p className="text-sm text-loom-dim">勾选保留或加入模型，取消勾选可移除已添加的模型。保存后生效。</p>
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-xs text-loom-dim" role="status" aria-live="polite">
        {catalogue.isFetching ? "正在获取最新模型列表…" : `已选择 ${selectedNames.length} 个 · 待添加 ${addedCount} 个 · 待移除 ${removedCount} 个`}
      </p>
      <button type="button" className="btn subtle" disabled={busy} onClick={() => { void catalogue.refetch(); }}>
        <RefreshCw size={14} className={catalogue.isFetching ? "animate-spin" : ""} />
        {catalogue.isFetching ? "刷新中…" : "重新刷新"}
      </button>
    </div>
    {catalogue.error && <p className="error-banner" role="alert">获取模型失败：{catalogue.error.message}。可继续调整已保存模型，或重新刷新。</p>}
    {(catalogue.data || savedNames.size > 0) && <fieldset disabled={busy} className="mt-4 min-w-0">
      <input
        className="search-field w-full"
        placeholder="搜索模型 ID 或名称…"
        aria-label="搜索模型"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <div className="my-3 flex flex-wrap items-center justify-between gap-2 text-xs text-loom-dim">
        <span>共 {models.length} 个模型{term && `，匹配 ${visible.length} 个`}</span>
        <div className="flex gap-2">
          <button type="button" className="text-button" disabled={visible.length === 0} onClick={() => {
            setChecked(visible.map((item) => item.name), true);
          }}>{term ? "全选搜索结果" : "全选模型"}</button>
          <button type="button" className="text-button" disabled={selectedNames.length === 0} onClick={() => setChecked(models.map((item) => item.name), false)}>清空选择</button>
        </div>
      </div>
      {models.length === 0 ? <p className="py-6 text-sm text-loom-dim">供应商暂未返回可用模型，可稍后重新刷新。</p> : visible.length === 0 ? (
        <p className="py-6 text-sm text-loom-dim">没有匹配的模型，试试其他关键词。</p>
      ) : <ul className="max-h-80 divide-y divide-loom-line overflow-auto rounded-lg border border-loom-line">
        {visible.map((item) => {
          const added = savedNames.has(item.name);
          return <li key={item.name}>
            <label className="flex items-center gap-3 px-3 py-3 text-sm">
              <input
                type="checkbox"
                aria-label={`选择模型 ${item.name}`}
                checked={selectedSet.has(item.name)}
                onChange={(event) => setChecked([item.name], event.target.checked)}
              />
              <span className="min-w-0 flex-1 break-all">
                <span className="font-mono">{item.name}</span>
                {item.display_name && item.display_name !== item.name && <span className="mt-1 block text-xs text-loom-dim">{item.display_name}</span>}
              </span>
              {added && <span className="badge shrink-0">{selectedSet.has(item.name) ? "已添加" : "待移除"}</span>}
            </label>
          </li>;
        })}
      </ul>}
    </fieldset>}
    {provider.default_model && !selectedSet.has(provider.default_model) && (addedCount > 0 || removedCount > 0) && (
      <p className="mt-3 break-all text-xs text-loom-dim">
        {selectedNames.length > 0 ? `保存后默认模型将改为 ${selectedNames[0]}。` : "保存后将清空模型列表和默认模型。"}
      </p>
    )}
    {save.error && <p className="error-banner" role="alert">{save.error.message}</p>}
    <div className="dialog-actions">
      <button type="button" className="btn" disabled={save.isPending} onClick={onClose}>取消</button>
      <button type="button" className="btn primary" disabled={busy || (addedCount === 0 && removedCount === 0)} onClick={() => save.mutate()}>
        {save.isPending ? "保存中…" : `保存模型选择（${selectedNames.length}）`}
      </button>
    </div>
  </Dialog>;
}
