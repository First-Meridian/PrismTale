import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Circle, CircleAlert, Clock3, LoaderCircle, Square, Wrench } from "lucide-react";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type Run, type RunEvent } from "../lib/api";
import { durationLabel, isRunActive, runStatusLabel, timelineSteps, type TimelineStep } from "../lib/runTimeline";

function StepIcon({ step }: { step: TimelineStep }) {
  if (step.status === "running") return <LoaderCircle size={15} className="animate-spin" />;
  if (step.status === "error") return <CircleAlert size={15} />;
  if (step.status === "cancelled") return <Square size={13} />;
  return step.kind === "tool" ? <Wrench size={14} /> : <Check size={15} />;
}

function EventDetail({ sessionId, runId, event, input, committed = false }: { sessionId: string; runId: string; event: RunEvent; input?: boolean; committed?: boolean }) {
  const [full, setFull] = useState(false);
  const detail = useQuery({ queryKey: ["run-event", sessionId, runId, event.id],
    queryFn: () => api.getRunEvent(sessionId, runId, event.id), enabled: full });
  const data = detail.data?.data ?? event.data;
  const isSubmission = ["submit_reply", "append_reply"].includes(String(data.name));
  const hasDocument = input ? committed && isSubmission : Array.isArray(data.message_ids);
  const value = input ? data.args ?? data.args_preview ?? (isSubmission ? "提交成功后可查看完整正文。" : data) : data.output ?? data;
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return <div className="trace-detail">
    <span className="trace-detail-label">{input ? "调用参数" : "返回结果"}</span>
    <pre>{text}</pre>
    {Array.isArray(data.deleted_message_ids) && data.deleted_message_ids.length > 0 && <p className="text-loom-dim">本次历史上下文中的 {data.deleted_message_ids.length} 条消息已删除，此处仅展示仍保留的消息。</p>}
    {Boolean(data.args_truncated || data.output_truncated) && <p className="text-loom-dim">长内容仅显示前 4,000 字。</p>}
    {hasDocument && !full && <button className="text-button" onClick={() => setFull(true)}>{input ? "查看完整提交正文" : "查看本轮实际发送的上下文"}</button>}
    {detail.isFetching && <span role="status">正在读取详情…</span>}
    {detail.error && <p className="error-banner">{detail.error.message}<button className="text-button" onClick={() => void detail.refetch()}>重试</button></p>}
  </div>;
}

export function RunTimeline({ sessionId, run, onDocument }: { sessionId: string; run: Run; onDocument: () => void }) {
  const queryClient = useQueryClient();
  const active = isRunActive(run.status);
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? active;
  const trace = useQuery({ queryKey: ["run-trace", sessionId, run.id], queryFn: () => api.getRunTrace(sessionId, run.id),
    enabled: open || active, refetchInterval: (query) => isRunActive(query.state.data?.run.status ?? run.status) ? 800 : false });
  useEffect(() => { void queryClient.invalidateQueries({ queryKey: ["run-trace", sessionId, run.id] }); }, [run.status, queryClient, sessionId, run.id]);
  const current = !active && trace.data && isRunActive(trace.data.run.status) ? run : trace.data?.run ?? run;
  const steps = useMemo(() => timelineSteps(trace.data?.events ?? [], current), [trace.data?.events, current.status, current.error]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!active || !open) return; const timer = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(timer); }, [active, open]);
  const first = trace.data?.events.find((event) => event.created_at)?.created_at;
  const last = trace.data?.events.at(-1)?.created_at;
  const duration = first ? Math.max(0, (isRunActive(current.status) ? now : last ?? first) - first) : undefined;
  const currentStep = [...steps].reverse().find((step) => step.status === "running");
  const usage = trace.data?.events.find((event) => event.event === "usage")?.data;
  const title = run.kind === "regenerate" ? "重新生成过程" : run.kind === "summary" ? "摘要过程" : "执行过程";
  const failed = ["error", "interrupted", "blocked"].includes(current.status);
  return <section className={`run-timeline ${failed ? "run-failed" : ""}`} aria-label={title}>
    <button type="button" className="run-summary" aria-expanded={open} aria-controls={`trace-${run.id}`} onClick={() => setExpanded(!open)}>
      {isRunActive(current.status) ? <LoaderCircle size={15} className="animate-spin" /> : failed ? <CircleAlert size={15} /> : current.status === "cancelled" ? <Square size={13} /> : <Check size={15} />}
      <span className="run-summary-title">{title}<small>{currentStep?.title ?? runStatusLabel(current.status)}</small></span>
      {duration !== undefined && <span className="trace-duration"><Clock3 size={12} />{durationLabel(duration)}</span>}
      <ChevronDown size={14} className={open ? "rotate-180" : ""} />
    </button>
    {open && <div id={`trace-${run.id}`} className="run-details">
      <div className="run-meta"><time>{new Date(run.created_at * 1000).toLocaleString()}</time><span>{runStatusLabel(current.status)}</span>
        {usage && <span>tokens {String(usage.prompt_tokens ?? "?")} 输入 / {String(usage.completion_tokens ?? "?")} 输出</span>}
        <button className="text-button" onClick={onDocument}>查看当前上下文</button></div>
      {trace.isLoading && <p className="text-loom-dim" role="status">正在加载过程记录…</p>}
      {trace.error && <p className="error-banner">{trace.error.message}<button className="text-button" onClick={() => void trace.refetch()}>重试</button></p>}
      <ol className="trace-steps">{steps.map((step) => <li key={step.key} className={`trace-step trace-${step.status}`}>
        <span className="trace-step-icon"><StepIcon step={step} /></span>
        <div className="trace-step-body"><div className="trace-step-heading"><span>{step.title}</span><small>{step.status === "running" ? "执行中" : step.status === "done" ? "成功" : step.status === "error" ? "失败" : "未完成"}</small>
          {step.elapsedMs !== undefined ? <time>{durationLabel(step.elapsedMs)}</time> : step.status === "running" && step.startedAt ? <time>{durationLabel(now - step.startedAt)}</time> : null}</div>
          {step.detail && <p className="trace-description">{step.detail}</p>}
          {(step.input || step.output) && <details className="trace-payload"><summary>查看详情</summary>
            {step.startedAt && <p className="text-loom-dim">{new Date(step.startedAt).toLocaleTimeString()}</p>}
            {step.input && <EventDetail sessionId={sessionId} runId={run.id} event={step.input} input committed={step.output?.data.ok === true} />}
            {step.output && <EventDetail sessionId={sessionId} runId={run.id} event={step.output} />}
          </details>}
        </div>
      </li>)}</ol>
      {!steps.length && !trace.isLoading && <p className="text-loom-dim"><Circle size={12} className="inline mr-2" />{active ? "等待后端过程事件…" : "这轮没有保存详细过程记录。"}</p>}
      {current.error && !steps.some((step) => step.kind === "error") && <p className="error-banner">{current.error}</p>}
    </div>}
  </section>;
}

export const TurnActivity = memo(function TurnActivity({ sessionId, userMessageId, recentRuns, onDocument, pending, pendingRunId }: {
  sessionId: string; userMessageId: string; recentRuns: Run[]; onDocument: () => void;
  pending?: ReactNode; pendingRunId?: string;
}) {
  const known = recentRuns.filter((run) => run.user_message_id === userMessageId);
  const [historyOpen, setHistoryOpen] = useState(false);
  const history = useQuery({ queryKey: ["user-runs", sessionId, userMessageId],
    queryFn: () => api.listRuns(sessionId, userMessageId), enabled: historyOpen });
  const merged = new Map(known.map((run) => [run.id, run]));
  for (const run of history.data?.items ?? []) if (!merged.has(run.id)) merged.set(run.id, run);
  const all = [...merged.values()].sort((a, b) => b.created_at - a.created_at);
  const waitingForRun = pending && !all.some((run) => run.id === pendingRunId);
  const shown = historyOpen ? all : waitingForRun ? [] : known.slice(0, 1);
  const latest = known[0];
  useEffect(() => { if (historyOpen) void history.refetch(); }, [latest?.id, latest?.status, historyOpen]);
  return <div className="turn-activity">
    {waitingForRun && pending}
    {shown.map((run) => <RunTimeline key={run.id} sessionId={sessionId} run={run} onDocument={onDocument} />)}
    <button className="copy-button" onClick={() => setHistoryOpen(!historyOpen)}>{historyOpen ? "收起历次执行" : shown.length ? "查看本轮历次执行" : "查看本轮过程"}</button>
    {historyOpen && history.isFetching && <span className="text-xs text-loom-dim">加载中…</span>}
    {historyOpen && history.error && <p className="error-banner">{history.error.message}</p>}
    {historyOpen && history.data && !all.length && <p className="text-xs text-loom-dim">没有保存的执行记录。</p>}
  </div>;
});
