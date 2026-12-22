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

const STATUS: Record<string, { label: string; tone: string }> = {
  done: { label: "已完成", tone: "success" },
  cancelled: { label: "已停止", tone: "muted" },
  blocked: { label: "被拦截", tone: "warning" },
  error: { label: "失败", tone: "danger" },
};

const count = (value?: number | null) => (typeof value === "number" ? value.toLocaleString() : "?");
const latency = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} 秒` : `${ms} ms`);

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
      <summary>
        <span>会话变量审计</span>
        <span className="audit-panel-facts">
          当前 {finalKeys.length} 项
          {promptMuts.length > 0 && ` · 宏写入 ${promptMuts.length} 次`}
          {replyOps.length > 0 && ` · 回复变更 ${replyOps.length} 条`}
        </span>
      </summary>
      <div className="audit-panel-body">
        {promptMuts.length > 0 && (
          <div>
            <p className="audit-caption">提示词宏变更（setvar / addvar / incvar / decvar）</p>
            <ul className="audit-code-list">
              {promptMuts.map((m, idx) => {
                const diff = formatVarDiff(m);
                return (
                  <li key={idx}>
                    [{m.scope || "chat"}] {m.op} {m.path || m.name || "?"}{diff ? ` : ${diff}` : ""}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {replyOps.length > 0 && (
          <div>
            <p className="audit-caption">回复 &lt;UpdateVariable&gt; 变更</p>
            <ul className="audit-code-list">
              {replyOps.map((op, idx) => {
                const diff = formatVarDiff(op);
                return (
                  <li key={idx}>
                    {op.op} {op.path || op.name || "?"}{diff ? ` : ${diff}` : ""}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {finalKeys.length > 0 && (
          <details className="workbench-disclosure">
            <summary>查看本轮最终变量快照（JSON）</summary>
            <pre className="document-raw max-h-56 overflow-auto">{JSON.stringify(finalVars, null, 2)}</pre>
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
      <summary>
        <span>世界书触发审计</span>
        <span className="audit-panel-facts">
          已触发 {activated.length} 条
          {dropped.length > 0 && <span className="ctx-tone-warn"> · 超预算截断 {dropped.length} 条</span>}
          {cooldown.length > 0 && ` · 冷却跳过 ${cooldown.length} 条`}
        </span>
      </summary>
      <div className="audit-panel-body">
        <p className="audit-caption">
          {trace.tokens_used ?? 0} / {trace.token_budget ? trace.token_budget : "∞"} tok · 递归 {trace.recursion_steps_used ?? 0} 层
          {evaluated.length > 0 && ` · 参与扫描：${evaluated.join("、")}`}
        </p>
        {activated.length > 0 ? (
          <ul className="audit-entries">
            {activated.map((entry, idx) => (
              <li key={idx}>
                <strong>{entry.title || "未命名条目"}</strong>
                <span>~{entry.tokens ?? 0} tok</span>
                <small>
                  {LORE_REASON_LABEL[entry.reason ?? ""] ?? entry.reason ?? "触发"}
                  {entry.matched_key && <>「{entry.matched_key}」</>}
                  {` · ${LORE_POS_LABEL[entry.position ?? 0] ?? `位置 ${entry.position}`}`}
                  {entry.position === 4 && entry.depth != null ? ` D${entry.depth}` : ""}
                  {entry.position === 7 && entry.outlet_name ? ` ::${entry.outlet_name}` : ""}
                  {` · 顺序 ${entry.order ?? 100}`}
                  {entry.lorebook && ` · ${entry.lorebook}`}
                </small>
              </li>
            ))}
          </ul>
        ) : (
          <p className="workbench-note">本轮无世界书条目命中。</p>
        )}
        {dropped.length > 0 && (
          <div>
            <p className="audit-caption ctx-tone-warn">因 Token 预算上限被截断</p>
            <ul className="audit-entries">
              {dropped.map((entry, idx) => (
                <li key={idx}>
                  <strong>{entry.title || "未命名条目"}</strong>
                  <span>~{entry.tokens ?? 0} tok</span>
                  <small>顺序 {entry.order ?? 100}{entry.lorebook && ` · ${entry.lorebook}`}</small>
                </li>
              ))}
            </ul>
          </div>
        )}
        {cooldown.length > 0 && (
          <p className="audit-caption">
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
    <section>
      <div className="workbench-card-title">
        <h2>请求历史</h2>
        <small>{items.length} 轮</small>
      </div>

      {logs.isLoading ? <p className="workbench-note" role="status">加载中…</p> : null}
      {logs.error && <p className="error-banner">{logs.error.message}</p>}

      <ul className="audit-list">
        {items.map((row) => {
          const open = openId === row.id;
          const status = STATUS[row.status ?? ""] ?? { label: row.status, tone: "danger" };
          return (
            <li key={row.id} className={open ? "is-open" : ""}>
              <button type="button" className="audit-row" aria-expanded={open} onClick={() => setOpenId(open ? null : row.id)}>
                <span className="audit-seq">#{row.turn}</span>
                <span className="audit-state" data-tone={status.tone}>
                  <i aria-hidden="true" />{status.label}
                  {row.kind === "summary" && <span className="badge">摘要</span>}
                  {row.pruned && <span className="badge">已精简报文</span>}
                </span>
                <span className="audit-latency">{latency(row.latency_ms ?? 0)}</span>
                <span className="audit-usage">
                  {count(row.prompt_tokens)} → {count(row.completion_tokens)} tokens
                  {row.cached_tokens ? `（缓存 ${count(row.cached_tokens)}）` : ""}
                </span>
              </button>

              {open ? (
                <div className="audit-detail">
                  {detail.isLoading ? <p className="workbench-note" role="status">读取中…</p> : null}
                  {detail.error && <p className="error-banner">{detail.error.message}</p>}
                  {detail.data && detail.data.id === row.id ? (
                    detail.data.pruned ? (
                      <div className="workbench-note">
                        <p>该轮较早的完整请求报文已按日志保留策略自动精简，仅保留耗时、状态与 Token 用量记录。</p>
                        {detail.data.assemble_report && (
                          <p>组装字符数：{String((detail.data.assemble_report as Record<string, unknown>).chars ?? "—")}</p>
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
                            {detail.data.error ? <p className="error-banner">{detail.data.error}</p> : null}
                            <p className="audit-params">
                              <span>模型：{String(req.model || "—")}</span>
                              <span>协议：{String(req.tools_mode || req.protocol || "—")}</span>
                              {reqParams.temperature !== undefined && <span>温度：{String(reqParams.temperature)}</span>}
                              {reqParams.top_p !== undefined && <span>Top P：{String(reqParams.top_p)}</span>}
                              {reqParams.max_tokens !== undefined && <span>Max Tokens：{String(reqParams.max_tokens)}</span>}
                            </p>

                            {loreTrace && <LorebookAuditPanel trace={loreTrace} />}
                            {varsTrace && <VariablesAuditPanel trace={varsTrace} />}

                            <div className="document-toolbar">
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

                            {viewMode === "json" ? (
                              <pre className="document-raw max-h-[54vh] overflow-auto">{rawJson}</pre>
                            ) : (
                              <div className="audit-messages">
                                {payloadMessages.map((msg, idx) => {
                                  const content = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? "");
                                  const hasTools = Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0;
                                  return (
                                    <details
                                      key={idx}
                                      className="audit-message"
                                      open={payloadMessages.length <= 4 || idx >= payloadMessages.length - 2}
                                    >
                                      <summary>
                                        <span className="audit-seq">#{idx + 1}</span>
                                        <span className="role-tag" data-role={msg.role || "unknown"}>{msg.role || "unknown"}</span>
                                        {msg.tool_call_id && <span className="badge">tool_result</span>}
                                        <span className="audit-message-source">
                                          {Array.isArray(msg.sources) && msg.sources.length > 0 ? msg.sources.join(" · ") : ""}
                                          {hasTools && `工具调用：${msg.tool_calls!.map((t) => t.function?.name || "tool").join(", ")}`}
                                        </span>
                                        <span className="audit-usage">{content.length.toLocaleString()} 字</span>
                                        <span className="audit-message-preview">
                                          {content ? content.replace(/\s+/g, " ").slice(0, 80) : "（无文本正文）"}
                                        </span>
                                      </summary>
                                      <div className="audit-message-body">
                                        {content ? <pre>{content}</pre> : null}
                                        {hasTools ? <pre className="text-ui-dim">{JSON.stringify(msg.tool_calls, null, 2)}</pre> : null}
                                      </div>
                                    </details>
                                  );
                                })}
                              </div>
                            )}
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
          <li className="workbench-note px-2 py-6 text-center">还没有请求记录。</li>
        ) : null}
      </ul>
    </section>
  );
}
