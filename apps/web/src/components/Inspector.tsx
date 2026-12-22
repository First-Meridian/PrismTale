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

type LoreTraceEntry = {
  title?: string;
  lorebook?: string;
  reason?: string;
  matched_key?: string;
  recursion_step?: number;
  position?: number;
  depth?: number | null;
  order?: number;
  tokens?: number;
  outlet_name?: string;
  cooldown_until_turn?: number;
  delay?: number;
  group?: string;
  probability?: number;
};

type LoreTrace = {
  lorebooks_evaluated?: string[];
  activated?: LoreTraceEntry[];
  dropped_by_budget?: LoreTraceEntry[];
  skipped_by_cooldown?: LoreTraceEntry[];
  skipped_by_delay?: LoreTraceEntry[];
  skipped_by_group?: LoreTraceEntry[];
  skipped_by_probability?: LoreTraceEntry[];
  tokens_used?: number;
  token_budget?: number;
  recursion_steps_used?: number;
};

const LORE_REASON_LABEL: Record<string, string> = {
  constant: "常驻",
  keyword: "关键词",
  recursion: "递归",
  sticky: "粘性保持",
};

const LORE_POS_LABEL: Record<number, string> = {
  0: "角色前",
  1: "角色后",
  2: "示例前",
  3: "示例后",
  4: "@D 深度",
  5: "作者注前",
  6: "作者注后",
  7: "Outlet 出口",
};

type VariableMutationRecord = {
  scope?: string;
  op?: string;
  path?: string;
  name?: string;
  old?: unknown;
  new?: unknown;
  value?: unknown;
};

type VariablesTrace = {
  initial?: Record<string, unknown>;
  prompt_mutations?: VariableMutationRecord[];
  reply_updates?: VariableMutationRecord[];
  final?: Record<string, unknown>;
};

function formatVarDiff(entry: VariableMutationRecord): string {
  const hasNew = entry.new !== undefined;
  const hasOld = entry.old !== undefined && entry.old !== null;
  if (hasNew) {
    return hasOld ? `${JSON.stringify(entry.old)} → ${JSON.stringify(entry.new)}` : JSON.stringify(entry.new);
  }
  if (entry.value !== undefined) {
    return JSON.stringify(entry.value);
  }
  if (entry.op === "unset" || entry.op === "remove") {
    return hasOld ? `${JSON.stringify(entry.old)} → (已删除)` : "(已删除)";
  }
  return "";
}

function VariablesAuditPanel({ trace }: { trace: VariablesTrace }) {
  const promptMuts = Array.isArray(trace.prompt_mutations) ? trace.prompt_mutations : [];
  const replyOps = Array.isArray(trace.reply_updates) ? trace.reply_updates : [];
  const finalVars = trace.final && typeof trace.final === "object" ? trace.final : {};
  const finalKeys = Object.keys(finalVars);
  if (promptMuts.length === 0 && replyOps.length === 0 && finalKeys.length === 0) {
    return null;
  }
  return (
    <details className="ui-collapsible" open={promptMuts.length > 0 || replyOps.length > 0}>
      <summary className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-ui-ink">会话变量审计</span>
        <span className="badge">当前变量 {finalKeys.length} 项</span>
        {promptMuts.length > 0 && <span className="badge">宏写入 {promptMuts.length} 次</span>}
        {replyOps.length > 0 && <span className="badge text-green-400">回复变更 {replyOps.length} 条</span>}
      </summary>
      <div className="mt-2 border-t border-ui-line pt-2 space-y-2 text-[11px]">
        {promptMuts.length > 0 && (
          <div>
            <p className="text-ui-dim mb-1">提示词宏变更（setvar / addvar / incvar / decvar）：</p>
            <ul className="space-y-1 font-mono">
              {promptMuts.map((m, idx) => {
                const diff = formatVarDiff(m);
                return (
                  <li key={idx} className="rounded border border-ui-line/60 bg-ui-panel px-2 py-1">
                    [{m.scope || "chat"}] {m.op} {m.path || m.name || "?"}{diff ? ` : ${diff}` : ""}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {replyOps.length > 0 && (
          <div>
            <p className="text-ui-dim mb-1">回复 &lt;UpdateVariable&gt; 变更：</p>
            <ul className="space-y-1 font-mono">
              {replyOps.map((op, idx) => {
                const diff = formatVarDiff(op);
                return (
                  <li key={idx} className="rounded border border-ui-line/60 bg-ui-panel px-2 py-1">
                    {op.op} {op.path || op.name || "?"}{diff ? ` : ${diff}` : ""}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {finalKeys.length > 0 && (
          <details>
            <summary className="cursor-pointer text-ui-dim">查看本轮最终变量快照（JSON）</summary>
            <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded border border-ui-line bg-ui-panel p-2 font-mono text-[11px]">
              {JSON.stringify(finalVars, null, 2)}
            </pre>
          </details>
        )}
      </div>
    </details>
  );
}

function LorebookAuditPanel({ trace }: { trace: LoreTrace }) {
  const activated = Array.isArray(trace.activated) ? trace.activated : [];
  const dropped = Array.isArray(trace.dropped_by_budget) ? trace.dropped_by_budget : [];
  const cooldown = Array.isArray(trace.skipped_by_cooldown) ? trace.skipped_by_cooldown : [];
  const evaluated = Array.isArray(trace.lorebooks_evaluated) ? trace.lorebooks_evaluated : [];
  if (evaluated.length === 0 && activated.length === 0 && dropped.length === 0 && cooldown.length === 0) {
    return null;
  }
  return (
    <details className="ui-collapsible" open={activated.length > 0 || dropped.length > 0}>
      <summary className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-ui-ink">世界书触发审计</span>
        <span className="badge">已触发 {activated.length} 条</span>
        {dropped.length > 0 && <span className="badge text-orange-400">超预算截断 {dropped.length} 条</span>}
        {cooldown.length > 0 && <span className="badge">冷却跳过 {cooldown.length} 条</span>}
        <span className="ml-auto font-mono text-[10px] text-ui-dim">
          {trace.tokens_used ?? 0} / {trace.token_budget ? trace.token_budget : "∞"} tok · 递归 {trace.recursion_steps_used ?? 0} 层
        </span>
      </summary>
      <div className="mt-2 border-t border-ui-line pt-2 space-y-2 text-[11px]">
        {evaluated.length > 0 && (
          <p className="text-ui-dim">参与扫描世界书：{evaluated.join("、")}</p>
        )}
        {activated.length > 0 ? (
          <ul className="space-y-1">
            {activated.map((entry, idx) => (
              <li key={idx} className="flex flex-wrap items-center gap-1.5 rounded border border-ui-line/70 bg-ui-panel px-2 py-1">
                <strong className="text-ui-ink">{entry.title || "未命名条目"}</strong>
                {entry.lorebook && <span className="text-ui-dim">[{entry.lorebook}]</span>}
                <span className="badge">{LORE_REASON_LABEL[entry.reason ?? ""] ?? entry.reason ?? "触发"}</span>
                {entry.matched_key && <span className="font-mono text-ui-dim">命中: {entry.matched_key}</span>}
                <span className="badge">
                  {LORE_POS_LABEL[entry.position ?? 0] ?? `位置 ${entry.position}`}
                  {entry.position === 4 && entry.depth != null ? ` D${entry.depth}` : ""}
                  {entry.position === 7 && entry.outlet_name ? ` ::${entry.outlet_name}` : ""}
                </span>
                <span className="ml-auto font-mono text-ui-dim">order={entry.order ?? 100} · ~{entry.tokens ?? 0} tok</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ui-dim">本轮无世界书条目命中。</p>
        )}
        {dropped.length > 0 && (
          <div className="space-y-1">
            <p className="text-orange-400 font-medium">因 Token 预算上限被截断：</p>
            <ul className="space-y-1">
              {dropped.map((entry, idx) => (
                <li key={idx} className="text-ui-dim">
                  · {entry.title || "未命名条目"}（{entry.lorebook}，~{entry.tokens ?? 0} tok，order={entry.order ?? 100}）
                </li>
              ))}
            </ul>
          </div>
        )}
        {cooldown.length > 0 && (
          <p className="text-ui-dim">
            冷却跳过：{cooldown.map((c) => `${c.title || "未命名"}（至第 ${c.cooldown_until_turn} 轮）`).join("、")}
          </p>
        )}
      </div>
    </details>
  );
}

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
    <section className="mt-2 rounded-lg border border-ui-line bg-ui-panel p-3">
      <div className="flex items-center justify-between text-xs text-ui-dim">
        <h2 className="font-semibold uppercase tracking-wide">请求历史</h2>
        <span className="font-mono">{items.length} 轮</span>
      </div>

      {logs.isLoading ? <p className="mt-2 text-xs text-ui-dim">加载中…</p> : null}
      {logs.error && <p className="error-banner">{logs.error.message}</p>}

      <ul className="mt-2 divide-y divide-ui-line text-xs">
        {items.map((row) => {
          const open = openId === row.id;
          return (
            <li key={row.id} className="py-1">
              <button
                type="button"
                onClick={() => setOpenId(open ? null : row.id)}
                className="flex w-full flex-wrap items-center gap-3 py-3 text-left"
              >
                <span className="font-mono text-ui-dim">#{row.turn}</span>
                {row.kind === "summary" && <span className="badge">摘要</span>}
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
                <span className="font-mono text-ui-dim">
                  {row.prompt_tokens ?? "?"}→{row.completion_tokens ?? "?"} tok
                  {row.cached_tokens ? ` (缓存 ${row.cached_tokens})` : ""}
                </span>
                <span className="font-mono text-ui-dim">{row.latency_ms ?? 0} ms</span>
                {row.pruned && <span className="badge">已精简报文</span>}
                <span className="ml-auto text-ui-dim">{open ? "收起" : "查看详情"}</span>
              </button>

              {open ? (
                <div className="mt-2 mb-3 space-y-3 border-t border-ui-line pt-3">
                  {detail.isLoading ? <p className="text-ui-dim">读取中…</p> : null}
                  {detail.error && <p className="error-banner">{detail.error.message}</p>}
                  {detail.data && detail.data.id === row.id ? (
                    detail.data.pruned ? (
                      <div className="rounded-lg border border-ui-line bg-ui-bg p-3 text-ui-dim space-y-1.5">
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
                        const assembleReport = (detail.data.assemble_report ?? {}) as Record<string, unknown>;
                        const loreTrace = assembleReport.lorebook && typeof assembleReport.lorebook === "object"
                          ? (assembleReport.lorebook as LoreTrace)
                          : null;
                        const varsTrace = assembleReport.variables && typeof assembleReport.variables === "object"
                          ? (assembleReport.variables as VariablesTrace)
                          : null;
                        const rawJson = JSON.stringify(req, null, 2);
                        return (
                          <>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-ui-dim">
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
                                <div className="segmented-tabs" role="tablist" aria-label="请求查看方式">
                                  <button
                                    type="button"
                                    role="tab"
                                    aria-selected={viewMode === "cards"}
                                    className={viewMode === "cards" ? "is-active" : ""}
                                    onClick={() => setViewMode("cards")}
                                  >
                                    分段卡片（{payloadMessages.length}）
                                  </button>
                                  <button
                                    type="button"
                                    role="tab"
                                    aria-selected={viewMode === "json"}
                                    className={viewMode === "json" ? "is-active" : ""}
                                    onClick={() => setViewMode("json")}
                                  >
                                    原始 JSON
                                  </button>
                                </div>
                                <CopyButton text={rawJson} label="复制 JSON" />
                              </div>
                            </div>

                            {loreTrace && <LorebookAuditPanel trace={loreTrace} />}
                            {varsTrace && <VariablesAuditPanel trace={varsTrace} />}

                            {viewMode === "json" ? (
                              <pre className="max-h-[54vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-ui-line bg-ui-bg p-3 font-mono text-[11px] leading-6">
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
                                      className="ui-collapsible"
                                      open={payloadMessages.length <= 4 || idx >= payloadMessages.length - 2}
                                    >
                                      <summary className="flex flex-wrap items-center gap-2">
                                        <span className="font-mono text-ui-dim">#{idx + 1}</span>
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
                                        <span className="text-[11px] text-ui-dim truncate max-w-md">
                                          {content ? content.replace(/\s+/g, " ").slice(0, 56) : "（无文本正文）"}
                                        </span>
                                        <span className="ml-auto font-mono text-[10px] text-ui-dim">
                                          {content.length.toLocaleString()} 字
                                        </span>
                                      </summary>
                                      <div className="mt-2 border-t border-ui-line pt-2 space-y-2">
                                        {content ? (
                                          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-6 text-ui-ink">
                                            {content}
                                          </pre>
                                        ) : null}
                                        {hasTools ? (
                                          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-ui-dim">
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
          <li className="py-2 text-ui-dim">还没有请求记录。</li>
        ) : null}
      </ul>
    </section>
  );
}
