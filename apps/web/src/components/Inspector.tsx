import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { CopyButton } from "./Markdown";

type RequestMessageItem = {
  role?: string;
  content?: string;
  sources?: string[];
  tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
  tool_call_id?: string;
};

/** Inspector: structured card + raw JSON view of what actually went out per turn. */
export function Inspector({ sessionId }: { sessionId: string }) {
  const logs = useQuery({
    queryKey: ["logs", sessionId],
    queryFn: () => api.listLogs(sessionId),
  });
  const [openId, setOpenId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"cards" | "json">("cards");
  const detail = useQuery({
    queryKey: ["log", openId],
    queryFn: () => api.getLog(openId as string),
    enabled: Boolean(openId),
  });

  const items = [...(logs.data?.items ?? [])].reverse();

  return (
    <section className="mt-2 rounded-lg border border-loom-line bg-loom-panel p-3">
      <div className="flex items-center justify-between text-xs text-loom-dim">
        <h2 className="font-semibold uppercase tracking-wide">请求历史</h2>
        <span className="font-mono">{items.length} 轮</span>
      </div>

      {logs.isLoading ? <p className="mt-2 text-xs text-loom-dim">加载中…</p> : null}
      {logs.error && <p className="error-banner">{logs.error.message}</p>}

      <ul className="mt-2 divide-y divide-loom-line text-xs">
        {items.map((row) => {
          const open = openId === row.id;
          return (
            <li key={row.id} className="py-1">
              <button
                type="button"
                onClick={() => setOpenId(open ? null : row.id)}
                className="flex w-full flex-wrap items-center gap-3 py-3 text-left"
              >
                <span className="font-mono text-loom-dim">#{row.turn}</span>
                <span
                  className={
                    row.status === "done"
                      ? "text-green-400"
                      : row.status === "cancelled"
                        ? "text-yellow-400"
                        : row.status === "blocked"
                          ? "text-orange-400"
                          : "text-red-400"
                  }
                >
                  {{ done: "已完成", cancelled: "已停止", blocked: "被拦截", error: "失败" }[row.status ?? ""] ?? row.status}
                </span>
                <span className="font-mono text-loom-dim">
                  {row.prompt_tokens ?? "?"}→{row.completion_tokens ?? "?"} tok
                  {row.cached_tokens ? ` (缓存 ${row.cached_tokens})` : ""}
                </span>
                <span className="font-mono text-loom-dim">{row.latency_ms ?? 0} ms</span>
                {row.pruned && <span className="badge">已精简报文</span>}
                <span className="ml-auto text-loom-dim">{open ? "收起" : "查看详情"}</span>
              </button>

              {open ? (
                <div className="mt-2 mb-3 space-y-3 border-t border-loom-line pt-3">
                  {detail.isLoading ? <p className="text-loom-dim">读取中…</p> : null}
                  {detail.error && <p className="error-banner">{detail.error.message}</p>}
                  {detail.data && detail.data.id === row.id ? (
                    detail.data.pruned ? (
                      <div className="rounded-lg border border-loom-line bg-loom-bg p-3 text-loom-dim space-y-1.5">
                        <p>该轮较早的完整请求报文已按日志保留策略自动精简，仅保留耗时、状态与 Token 用量记录。</p>
                        {detail.data.assemble_report && (
                          <p className="font-mono text-[11px]">
                            组装字符数：{String((detail.data.assemble_report as Record<string, unknown>).chars ?? "—")}
                          </p>
                        )}
                      </div>
                    ) : (
                      (() => {
                        const req = (detail.data.request ?? {}) as Record<string, unknown>;
                        const payloadMessages = (Array.isArray(req.messages) ? req.messages : []) as RequestMessageItem[];
                        const reqParams = (req.params ?? {}) as Record<string, unknown>;
                        const rawJson = JSON.stringify(req, null, 2);
                        return (
                          <>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-loom-dim">
                              <span className="badge">模型：{String(req.model || "—")}</span>
                              <span className="badge">协议：{String(req.tools_mode || req.protocol || "—")}</span>
                              {reqParams.temperature !== undefined && (
                                <span className="badge">温度：{String(reqParams.temperature)}</span>
                              )}
                              {reqParams.top_p !== undefined && (
                                <span className="badge">Top P：{String(reqParams.top_p)}</span>
                              )}
                              {reqParams.max_tokens !== undefined && (
                                <span className="badge">Max Tokens：{String(reqParams.max_tokens)}</span>
                              )}
                              <div className="ml-auto flex items-center gap-2">
                                <button
                                  type="button"
                                  className={`copy-button ${viewMode === "cards" ? "composer-direction-active" : ""}`}
                                  onClick={() => setViewMode("cards")}
                                >
                                  分段卡片（{payloadMessages.length}）
                                </button>
                                <button
                                  type="button"
                                  className={`copy-button ${viewMode === "json" ? "composer-direction-active" : ""}`}
                                  onClick={() => setViewMode("json")}
                                >
                                  原始 JSON
                                </button>
                                <CopyButton text={rawJson} label="复制 JSON" />
                              </div>
                            </div>

                            {viewMode === "json" ? (
                              <pre className="max-h-[54vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-loom-line bg-loom-bg p-3 font-mono text-[11px] leading-6">
                                {rawJson}
                              </pre>
                            ) : (
                              <div className="max-h-[54vh] overflow-y-auto space-y-2 pr-1">
                                {payloadMessages.map((msg, idx) => {
                                  const content = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? "");
                                  const hasTools = Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0;
                                  return (
                                    <details
                                      key={idx}
                                      className="rounded-lg border border-loom-line bg-loom-bg px-3 py-2"
                                      open={payloadMessages.length <= 4 || idx >= payloadMessages.length - 2}
                                    >
                                      <summary className="flex flex-wrap items-center gap-2 cursor-pointer select-none">
                                        <span className="font-mono text-loom-dim">#{idx + 1}</span>
                                        <span className="badge">{msg.role || "unknown"}</span>
                                        {Array.isArray(msg.sources) && msg.sources.length > 0 && (
                                          <span className="badge">{msg.sources.join(" · ")}</span>
                                        )}
                                        {hasTools && (
                                          <span className="badge">
                                            工具调用：{msg.tool_calls!.map((t) => t.function?.name || "tool").join(", ")}
                                          </span>
                                        )}
                                        {msg.tool_call_id && <span className="badge">tool_result</span>}
                                        <span className="text-[11px] text-loom-dim truncate max-w-md">
                                          {content ? content.replace(/\s+/g, " ").slice(0, 56) : "（无文本正文）"}
                                        </span>
                                        <span className="ml-auto font-mono text-[10px] text-loom-dim">
                                          {content.length.toLocaleString()} 字
                                        </span>
                                      </summary>
                                      <div className="mt-2 border-t border-loom-line pt-2 space-y-2">
                                        {content ? (
                                          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-6 text-loom-ink">
                                            {content}
                                          </pre>
                                        ) : null}
                                        {hasTools ? (
                                          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-loom-dim">
                                            {JSON.stringify(msg.tool_calls, null, 2)}
                                          </pre>
                                        ) : null}
                                      </div>
                                    </details>
                                  );
                                })}
                              </div>
                            )}

                            {detail.data.error ? <p className="error-banner">{detail.data.error}</p> : null}
                          </>
                        );
                      })()
                    )
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
        {items.length === 0 && !logs.isLoading ? (
          <li className="py-2 text-loom-dim">还没有请求记录。</li>
        ) : null}
      </ul>
    </section>
  );
}
