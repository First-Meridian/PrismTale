import type { Run, RunEvent } from "./api";

export type TimelineStep = {
  key: number; kind: "context" | "request" | "tool" | "reply" | "finish" | "error" | "stop";
  title: string; status: "running" | "done" | "error" | "cancelled"; startedAt?: number;
  elapsedMs?: number; detail: string; input?: RunEvent; output?: RunEvent;
};

export const isRunActive = (status: string) => ["preparing", "running", "stopping"].includes(status);
export const runStatusLabel = (status: string) => ({ preparing: "准备中", running: "执行中", stopping: "正在停止", done: "已完成", error: "失败", blocked: "被拦截", cancelled: "已停止", interrupted: "已中断" }[status] ?? status);
export const durationLabel = (ms: number) => ms < 1000 ? `${Math.max(0, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} 秒`;

export function timelineSteps(events: RunEvent[], run: Pick<Run, "status" | "error">): TimelineStep[] {
  const steps: TimelineStep[] = [];
  const add = (event: RunEvent, step: Omit<TimelineStep, "key" | "startedAt">) => {
    steps.push({ key: event.id, startedAt: event.created_at ?? undefined, ...step });
  };
  for (const event of events) {
    const data = event.data;
    if (["input_saved", "document_written"].includes(event.event)) add(event, { kind: "context", title: data.reused ? "使用原有用户消息" : "用户消息已保存", status: "done", detail: "后端已确认保存", output: event });
    if (event.event === "context_prepared") add(event, { kind: "context", title: "上下文工具消息已组装", status: "done", detail: `${data.message_count} 条消息 · 插入请求第 ${Number(data.position) + 1} 条`, output: event });
    if (event.event === "model_request") add(event, { kind: "request", title: data.stage === "read" ? "请求模型读取文档" : data.stage === "completion" ? "模型结束确认（旧流程）" : data.stage === "summary" ? "模型生成摘要" : "模型生成回复", status: "running", detail: [data.provider_name, data.model].filter(Boolean).join(" · "), input: event });
    if (event.event === "tool_call") add(event, { kind: "tool", title: String(data.name), status: "running", detail: data.content_chars ? `提交 ${Number(data.content_chars).toLocaleString()} 字正文` : "调用工具", input: event });
    if (["tool_result", "model_response"].includes(event.event)) {
      const kind = event.event === "tool_result" ? "tool" : "request";
      const step = [...steps].reverse().find((item) => item.kind === kind && item.status === "running" && item.input?.data.id === data.id);
      if (step) {
        step.output = event;
        step.status = data.ok === false ? "error" : "done";
        step.elapsedMs = typeof data.elapsed_ms === "number" ? data.elapsed_ms : event.created_at && step.startedAt ? event.created_at - step.startedAt : undefined;
        step.detail = data.error ? String(data.error) : data.message_count ? `读取 ${data.message_count} 条消息 · ${Number(data.chars).toLocaleString()} 字`
          : data.chars !== undefined ? `返回 ${Number(data.chars).toLocaleString()} 字` : data.text ? String(data.text) : step.detail;
      } else add(event, { kind, title: kind === "tool" ? "工具返回" : "模型返回", status: data.ok === false ? "error" : "done", detail: String(data.error ?? ""), output: event });
    }
    if (event.event === "reply_committed") add(event, { kind: "reply", title: data.reused ? "读取已保存的回复" : "回复已保存", status: "done", detail: "正文已可阅读", output: event });
    if (event.event === "stop_requested") add(event, { kind: "stop", title: "请求停止", status: "done", detail: "等待正在执行的步骤退出", output: event });
    if (event.event === "error") add(event, { kind: "error", title: "本轮未完成", status: "error", detail: String(data.message ?? ""), output: event });
    if (event.event === "done") add(event, { kind: "finish", title: data.cancelled ? "本轮已停止" : "本轮已完成", status: data.cancelled ? "cancelled" : "done", detail: "", output: event });
  }
  if (!isRunActive(run.status)) {
    for (const step of steps) if (step.status === "running") {
      step.status = ["error", "blocked"].includes(run.status) ? "error" : "cancelled";
      step.detail = run.error || "本步骤未收到完成结果";
    }
  }
  return steps;
}
