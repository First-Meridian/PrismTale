import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pencil, Plus, Plug, X } from "lucide-react";
import { Dialog } from "../components/Dialog";
import { ProviderModelsDialog } from "../components/ProviderModelsDialog";
import { Select } from "../components/Select";
import { api, type ModelRow, type Provider } from "../lib/api";

const KINDS = [
  { value: "openai", label: "OpenAI / OpenAI 兼容" },
  { value: "anthropic", label: "Anthropic" },
  { value: "gemini", label: "Google Gemini" },
];

function parseHeadersJson(raw: string): { headers: Record<string, string>; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { headers: {}, error: null };
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { headers: {}, error: "自定义请求头必须是 JSON 对象，例如 {\"X-Custom\": \"value\"}" };
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v !== "string") {
        return { headers: {}, error: `请求头 ${k} 的值必须是字符串` };
      }
      if (k.trim()) headers[k.trim()] = v;
    }
    return { headers, error: null };
  } catch {
    return { headers: {}, error: "自定义请求头 JSON 格式无效" };
  }
}

export default function Providers() {
  const queryClient = useQueryClient();
  const providers = useQuery({ queryKey: ["providers"], queryFn: api.listProviders });

  const [name, setName] = useState("openai");
  const [kind, setKind] = useState("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [useSystemProxy, setUseSystemProxy] = useState(false);
  const [headersText, setHeadersText] = useState("");
  const [fetched, setFetched] = useState<ModelRow[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [defaultModel, setDefaultModel] = useState("");
  const [adding, setAdding] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const [editing, setEditing] = useState<Provider | null>(null);
  const [deleting, setDeleting] = useState<Provider | null>(null);
  const [migrating, setMigrating] = useState<Provider | null>(null);
  const [modelProvider, setModelProvider] = useState<Provider | null>(null);
  const [modelNotice, setModelNotice] = useState("");
  const resetModels = () => { setFetched(null); setSelected([]); setDefaultModel(""); };

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["providers"] });

  const parsedAddHeaders = parseHeadersJson(headersText);

  const probe = useMutation({
    mutationFn: () =>
      api.probeModels({
        kind,
        base_url: baseUrl.trim() ? baseUrl.trim() : null,
        api_key: apiKey,
        headers: parsedAddHeaders.headers,
        proxy_url: proxyUrl.trim() || null,
        use_system_proxy: useSystemProxy,
      }),
    onSuccess: (data) => {
      setFetched(data.items);
      setSelected(data.items.map((item) => item.name));
      setDefaultModel(data.items[0]?.name ?? "");
    },
  });

  const create = useMutation({
    mutationFn: () =>
      api.createProvider({
        name: name.trim(),
        kind,
        base_url: baseUrl.trim() ? baseUrl.trim() : null,
        api_key: apiKey,
        models: selected,
        default_model: selected.includes(defaultModel) ? defaultModel : selected[0] || null,
        headers: parsedAddHeaders.headers,
        proxy_url: proxyUrl.trim() || null,
        use_system_proxy: useSystemProxy,
      }),
    onSuccess: () => {
      setApiKey("");
      setProxyUrl("");
      setUseSystemProxy(false);
      setHeadersText("");
      setFetched(null);
      setSelected([]);
      setDefaultModel("");
      setAdding(false);
      void invalidate();
    },
  });

  const remove = useMutation({
    mutationFn: (providerId: string) => api.deleteProvider(providerId),
    onSuccess: () => {
      setDeleting(null);
      void invalidate();
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });
  const toggleEnabled = useMutation({ mutationFn: (provider: Provider) => api.updateProvider(provider.id, { enabled: !provider.enabled }), onSuccess: () => { void invalidate(); } });

  const toggle = (modelName: string) =>
    setSelected((current) =>
      current.includes(modelName)
        ? current.filter((item) => item !== modelName)
        : [...current, modelName],
    );

  return (
    <section className="providers-page mx-auto max-w-4xl">
      <div className="flex items-center justify-between gap-3"><h1 className="page-title">供应商</h1><button className="btn" onClick={() => setAdding(!adding)}>{adding ? <X size={16} /> : <Plus size={16} />}{adding ? "收起表单" : "添加供应商"}</button></div>
      <p className="mt-2 text-sm text-ui-dim">
        连接模型服务。API 密钥加密保存在本机。
      </p>
      {providers.isLoading && <p className="page-state text-ui-dim">正在加载供应商…</p>}
      {providers.error && <p className="error-banner">{providers.error.message}</p>}
      {remove.error && <p className="error-banner">{remove.error.message}</p>}
      {toggleEnabled.error && <p className="error-banner">{toggleEnabled.error.message}</p>}
      {create.isSuccess && <p className="mt-4 text-sm text-ui-dim">供应商已添加，可以开始新对话。</p>}
      {modelNotice && <p className="mt-4 text-sm text-ui-dim" role="status">{modelNotice}</p>}
      {(adding || (providers.data && providers.data.items.length === 0)) && <form
        className="provider-form mt-6 grid gap-4 rounded-xl border border-ui-line bg-ui-panel p-6 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && !create.isPending && !probe.isPending) create.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-xs text-ui-dim">
          名称
          <input
            className="rounded border border-ui-line bg-ui-bg px-2 py-1 text-sm text-ui-ink"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>

        <label className="flex flex-col gap-1 text-xs text-ui-dim">
          接口类型
          <Select label="接口类型" value={kind} options={KINDS}
            onChange={(value) => { setKind(value); resetModels(); }} />
        </label>

        <label className="flex flex-col gap-1 text-xs text-ui-dim">
          API 地址（留空使用默认地址）
          <input
            className="rounded border border-ui-line bg-ui-bg px-2 py-1 text-sm text-ui-ink"
            placeholder="http://127.0.0.1:8100/v1"
            value={baseUrl}
            onChange={(event) => { setBaseUrl(event.target.value); resetModels(); }}
          />
        </label>

        <label className="flex flex-col gap-1 text-xs text-ui-dim">
          API 密钥（本地无鉴权服务可留空）
          <input
            type="password"
            className="rounded border border-ui-line bg-ui-bg px-2 py-1 text-sm text-ui-ink"
            placeholder="如 Ollama / LM Studio 可留空"
            value={apiKey}
            onChange={(event) => { setApiKey(event.target.value); resetModels(); }}
            autoComplete="off"
          />
        </label>

        <details className="sm:col-span-2 rounded-lg border border-ui-line bg-ui-bg/50 p-3">
          <summary className="text-xs font-medium text-ui-dim">高级网络配置（代理与自定义请求头）</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-ui-dim">
              专属代理地址（HTTP / SOCKS5）
              <input
                className="rounded border border-ui-line bg-ui-bg px-2 py-1 text-sm text-ui-ink"
                placeholder="如 http://127.0.0.1:7890（留空直连）"
                value={proxyUrl}
                onChange={(event) => setProxyUrl(event.target.value)}
              />
            </label>
            <label className="flex items-center gap-2 self-end rounded border border-ui-line bg-ui-bg px-3 py-2 text-xs text-ui-dim">
              <input
                type="checkbox"
                checked={useSystemProxy}
                onChange={(event) => setUseSystemProxy(event.target.checked)}
              />
              <span>允许使用系统环境变量代理</span>
            </label>
            <label className="sm:col-span-2 flex flex-col gap-1 text-xs text-ui-dim">
              自定义 HTTP 请求头（JSON 对象）
              <textarea
                rows={2}
                className="rounded border border-ui-line bg-ui-bg px-2 py-1 font-mono text-xs text-ui-ink"
                placeholder='{"HTTP-Referer": "https://example.com", "X-Title": "PrismTale"}'
                value={headersText}
                onChange={(event) => setHeadersText(event.target.value)}
              />
            </label>
            {parsedAddHeaders.error && <p className="sm:col-span-2 text-xs text-red-400">{parsedAddHeaders.error}</p>}
          </div>
        </details>

        {fetched ? (
          <div className="sm:col-span-2">
            <input className="search-field mb-3" placeholder="筛选模型…" aria-label="筛选模型" value={modelSearch} onChange={(event) => setModelSearch(event.target.value)} />
            <div className="mb-1 flex items-center justify-between text-xs text-ui-dim">
              <span>共 {fetched.length} 个模型，勾选后添加（默认模型用单选）</span>
              <button
                type="button"
                className="rounded border border-ui-line px-2 py-0.5"
                onClick={() => setSelected(fetched.map((item) => item.name))}
              >
                全选
              </button>
            </div>
            <ul className="max-h-56 divide-y divide-ui-line overflow-auto rounded border border-ui-line">
              {fetched.filter((item) => item.name.toLowerCase().includes(modelSearch.toLowerCase())).map((item) => (
                <li key={item.name} className="flex items-center gap-2 px-2 py-1 text-xs">
                  <input
                    type="checkbox"
                    aria-label={`选择模型 ${item.name}`}
                    checked={selected.includes(item.name)}
                    onChange={() => toggle(item.name)}
                  />
                  <span className="font-mono text-ui-ink">{item.name}</span>
                  {item.display_name && item.display_name !== item.name ? (
                    <span className="text-ui-dim">{item.display_name}</span>
                  ) : null}
                  <label className="ml-auto flex items-center gap-1 text-ui-dim">
                    <input
                      type="radio"
                      name="default-model"
                      checked={defaultModel === item.name}
                      onChange={() => { setDefaultModel(item.name); if (!selected.includes(item.name)) setSelected([...selected, item.name]); }}
                    />
                    默认
                  </label>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <button
            type="button"
            onClick={() => probe.mutate()}
            disabled={probe.isPending || Boolean(parsedAddHeaders.error) || (!apiKey.trim() && !baseUrl.trim())}
            className="btn"
          >
            {probe.isPending ? "获取中…" : "获取模型"}
          </button>

          <button
            type="submit"
            disabled={create.isPending || probe.isPending || Boolean(parsedAddHeaders.error) || !name.trim()}
            className="btn primary"
          >
            {create.isPending ? "保存中…" : "添加"}
          </button>

          {probe.error ? (
            <span className="text-xs text-red-400">{String(probe.error)}</span>
          ) : null}
          {create.error ? (
            <span className="text-xs text-red-400">{String(create.error)}</span>
          ) : null}
          {remove.error ? (
            <span className="text-xs text-red-400">{String(remove.error)}</span>
          ) : null}
        </div>
      </form>}

      <ul className="provider-list">
        {(providers.data?.items ?? []).map((provider) => {
          const models = provider.models ?? [];
          return (
          <li key={provider.id} className="provider-card">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-3 font-medium text-sm"><Plug size={17} className="text-ui-dim" />{provider.name}{provider.enabled === false && <span className="badge">已停用</span>}</div>
                <div className="mt-3 break-all font-mono text-xs text-ui-dim">
                  {provider.kind} · {provider.base_url ?? "默认端点"}
                </div>
                <div className="mt-1 text-xs text-ui-dim">
                  默认模型：<span className="font-mono">{provider.default_model ?? "未设置"}</span>
                  {" · "}
                  已存 {models.length} 个模型
                  {provider.proxy_url ? ` · 代理 ${provider.proxy_url}` : provider.use_system_proxy ? " · 系统代理" : ""}
                  {provider.headers && Object.keys(provider.headers).length > 0 ? ` · ${Object.keys(provider.headers).length} 个自定义头` : ""}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button className="btn subtle" disabled={toggleEnabled.isPending} onClick={() => toggleEnabled.mutate(provider)}>{provider.enabled === false ? "启用" : "停用"}</button>
                <button className="btn subtle" onClick={() => setMigrating(provider)}>迁移会话</button>
                <span className="badge">
                  {provider.api_key_set ? "已配置密钥" : "无密钥 / 本地"}
                </span>
                <button
                  type="button"
                  className="btn subtle"
                  onClick={() => setEditing(provider)}
                ><Pencil size={14} />编辑</button>
                <button
                  type="button"
                  onClick={() => { setModelNotice(""); setModelProvider(provider); }}
                  className="rounded border border-ui-line px-3 py-1 text-xs text-ui-dim disabled:opacity-40"
                >
                  刷新模型
                </button>
                <button
                  type="button"
                  onClick={() => {
                    remove.reset(); setDeleting(provider);
                  }}
                  disabled={remove.isPending}
                  className="rounded border border-red-800 px-3 py-1 text-xs text-red-300 disabled:opacity-40"
                >
                  删除
                </button>
              </div>
            </div>

            {models.length > 0 ? (
              <details className="mt-4"><summary className="text-xs text-ui-dim">查看 {models.length} 个可用模型</summary><div className="mt-3 flex flex-wrap gap-2">
                {models.map((model) => (
                  <span
                    key={model}
                    className="badge break-all"
                  >
                    {model}
                  </span>
                ))}
              </div></details>
            ) : null}
          </li>
          );
        })}
        {providers.data && providers.data.items.length === 0 ? (
          <li className="bg-ui-panel p-4 text-sm text-ui-dim">还没有 provider。</li>
        ) : null}
      </ul>
      {modelProvider && <ProviderModelsDialog key={modelProvider.id} provider={providers.data?.items.find((item) => item.id === modelProvider.id) ?? modelProvider}
        onClose={() => setModelProvider(null)} onSaved={(updated) => {
          queryClient.setQueryData<{ items: Provider[] }>(["providers"], (current) => current && ({
            items: current.items.map((item) => item.id === updated.id ? updated : item),
          }));
          setModelNotice(`${updated.name} 的模型选择已保存。`);
          setModelProvider(null);
          void invalidate();
        }} />}
      {editing && <ProviderEditor provider={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void invalidate(); }} />}
      {deleting && <Dialog title={`移除 ${deleting.name}`} onClose={() => { if (!remove.isPending) setDeleting(null); }}><p className="text-sm text-ui-dim">移除此连接及保存的密钥，关联会话、消息、回复版本与请求记录全部保留。之后可在聊天页选择其他供应商继续。</p>{remove.error && <p className="error-banner">{remove.error.message}</p>}<div className="dialog-actions"><button className="btn" disabled={remove.isPending} onClick={() => setDeleting(null)}>取消</button><button className="btn danger" disabled={remove.isPending} onClick={() => remove.mutate(deleting.id)}>{remove.isPending ? "移除中…" : "移除连接，保留历史"}</button></div></Dialog>}
      {migrating && <ProviderMigration provider={migrating} targets={(providers.data?.items ?? []).filter((item) => item.id !== migrating.id && item.enabled !== false)} onClose={() => setMigrating(null)} onSaved={() => { setMigrating(null); void queryClient.invalidateQueries({ queryKey: ["sessions"] }); }} />}
    </section>
  );
}

function ProviderMigration({ provider, targets, onClose, onSaved }: { provider: Provider; targets: Provider[]; onClose: () => void; onSaved: () => void }) {
  const [target, setTarget] = useState(targets[0]?.id || "");
  const current = targets.find((item) => item.id === target);
  const [model, setModel] = useState(current?.default_model || current?.models?.[0] || "");
  const move = useMutation({ mutationFn: () => api.migrateProvider(provider.id, target, model), onSuccess: onSaved });
  return <Dialog title={`迁移 ${provider.name} 的会话`} onClose={onClose}><div className="space-y-4"><p className="text-sm text-ui-dim">将所有关联会话的后续请求切换到目标供应商。历史回复来源、预设和消息不变。</p><label className="field">目标供应商<Select label="迁移目标" value={target} options={targets.map((item) => ({ value: item.id, label: item.name }))} onChange={(value) => { setTarget(value); const item = targets.find((p) => p.id === value); setModel(item?.default_model || item?.models?.[0] || ""); }} /></label><label className="field">目标模型<Select label="迁移模型" value={model} allowCustom options={(current?.models ?? []).map((name) => ({ value: name, label: name }))} onChange={setModel} /></label>{move.error && <p className="error-banner">{move.error.message}</p>}</div><div className="dialog-actions"><button className="btn" onClick={onClose}>取消</button><button className="btn primary" disabled={move.isPending || !target || !model.trim()} onClick={() => move.mutate()}>迁移会话</button></div></Dialog>;
}

function ProviderEditor({ provider, onClose, onSaved }: { provider: Provider; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(provider.name);
  const [url, setUrl] = useState(provider.base_url || "");
  const [key, setKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [model, setModel] = useState(provider.default_model || "");
  const [proxyUrl, setProxyUrl] = useState(provider.proxy_url || "");
  const [useSystemProxy, setUseSystemProxy] = useState(Boolean(provider.use_system_proxy));
  const [headersText, setHeadersText] = useState(
    provider.headers && Object.keys(provider.headers).length > 0 ? JSON.stringify(provider.headers, null, 2) : "",
  );
  const parsedHeaders = parseHeadersJson(headersText);
  const norm = (v: string) => v.trim().replace(/\/+$/, "");
  const urlChanged = norm(url) !== norm(provider.base_url || "");
  const needsKeyConfirmation = urlChanged && provider.api_key_set && !key.trim() && !clearKey;
  const save = useMutation({ mutationFn: () => api.updateProvider(provider.id, {
    name: name.trim(),
    base_url: url.trim(),
    default_model: model.trim(),
    headers: parsedHeaders.headers,
    proxy_url: proxyUrl.trim(),
    use_system_proxy: useSystemProxy,
    ...(clearKey ? { api_key: "" } : key.trim() ? { api_key: key.trim() } : {}),
  }), onSuccess: onSaved });
  return <Dialog title={`编辑 ${provider.name}`} onClose={() => { if (!save.isPending) onClose(); }}>
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (name.trim() && !needsKeyConfirmation && !parsedHeaders.error) save.mutate(); }}>
      <label className="field">名称<input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label className="field">API 地址<input type="url" placeholder="留空使用默认地址" value={url} onChange={(event) => setUrl(event.target.value)} /></label>
      <label className="field">替换 API 密钥<input type="password" autoComplete="new-password" disabled={clearKey} placeholder={clearKey ? "已选择清空密钥" : "留空保留现有密钥"} value={key} onChange={(event) => setKey(event.target.value)} /></label>
      {provider.api_key_set && <label className="flex items-center gap-2 text-xs text-ui-dim"><input type="checkbox" checked={clearKey} onChange={(event) => setClearKey(event.target.checked)} /><span>清空已保存的 API 密钥（切换为本地免密服务）</span></label>}
      {needsKeyConfirmation && <p className="warning-banner">已更改 API 地址：为防止现有密钥被发往新端点，请重新输入 API 密钥或勾选“清空已保存的 API 密钥”。</p>}
      <label className="field">默认模型<Select label="默认模型" value={model} onChange={setModel} allowCustom
        options={[{ value: "", label: "未设置默认模型" }, ...(provider.models ?? []).map((item) => ({ value: item, label: item }))]} />
        <small>可选择已有模型，或输入新的模型 ID。</small></label>
      <details className="rounded-lg border border-ui-line bg-ui-bg/50 p-3" open={Boolean(proxyUrl || useSystemProxy || headersText)}>
        <summary className="text-xs font-medium text-ui-dim">高级网络配置（代理与自定义请求头）</summary>
        <div className="mt-3 space-y-3">
          <label className="field">专属代理地址（HTTP / SOCKS5）<input placeholder="如 http://127.0.0.1:7890（留空直连）" value={proxyUrl} onChange={(event) => setProxyUrl(event.target.value)} /></label>
          <label className="flex items-center gap-2 text-xs text-ui-dim"><input type="checkbox" checked={useSystemProxy} onChange={(event) => setUseSystemProxy(event.target.checked)} /><span>允许使用系统环境变量代理</span></label>
          <label className="field">自定义 HTTP 请求头（JSON 对象）<textarea rows={3} className="font-mono text-xs" placeholder='{"X-Custom-Header": "value"}' value={headersText} onChange={(event) => setHeadersText(event.target.value)} /></label>
          {parsedHeaders.error && <p className="error-banner">{parsedHeaders.error}</p>}
        </div>
      </details>
      {save.error && <p className="error-banner">{save.error.message}</p>}
      <div className="dialog-actions"><button type="button" className="btn" disabled={save.isPending} onClick={onClose}>取消</button><button className="btn primary" disabled={save.isPending || !name.trim() || needsKeyConfirmation || Boolean(parsedHeaders.error)}>{save.isPending ? "保存中…" : "保存修改"}</button></div>
    </form>
  </Dialog>;
}
