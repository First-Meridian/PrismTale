import assert from "node:assert/strict";
import { test } from "node:test";
import { timelineSteps } from "../src/lib/runTimeline.ts";

const event = (id, type, data) => ({ id, event: type, data, created_at: 1000 + id * 100 });

test("tool calls keep separate input, output, timing and errors", () => {
  const events = [event(1, "model_request", { id: "read", stage: "read", model: "test" }),
    event(2, "model_response", { id: "read", elapsed_ms: 95 }),
    event(3, "tool_call", { id: "c1", name: "read_context", args: {} }),
    event(4, "tool_result", { id: "c1", ok: true, chars: 120, message_count: 3, elapsed_ms: 6 }),
    event(5, "tool_call", { id: "c2", name: "append_reply" }),
    event(6, "tool_result", { id: "c2", ok: false, error: "disk full" }),
    event(7, "error", { message: "write failed" })];
  const steps = timelineSteps(events, { status: "error", error: "write failed" });
  assert.equal(steps[0].status, "done");
  assert.equal(steps[1].elapsedMs, 6);
  assert.deepEqual(steps[1].input, events[2]);
  assert.deepEqual(steps[1].output, events[3]);
  assert.equal(steps[2].status, "error");
  assert.equal(steps[2].detail, "disk full");
});

test("a committed reply finishes the document timeline without another model request", () => {
  const steps = timelineSteps([event(1, "reply_committed", { message_id: "a1" }),
    event(2, "done", { message_id: "a1", cancelled: false })], { status: "done", document_mode: true });
  assert.equal(steps[0].status, "done");
  assert.equal(steps[1].status, "done");
  assert.equal(steps[1].title, "本轮已完成");
  assert.ok(steps.every((step) => step.kind !== "request"));
  assert.equal(steps.length, 2);
});

test("read and answer steps retain their own provider and model after completion", () => {
  const events = [event(1, "model_request", { id: "read", stage: "read", provider_name: "Cheap provider", model: "small" }),
    event(2, "model_response", { id: "read", elapsed_ms: 20 }),
    event(3, "model_request", { id: "write", stage: "answer", provider_name: "Main provider", model: "large" }),
    event(4, "model_response", { id: "write", elapsed_ms: 100 })];
  const steps = timelineSteps(events, { status: "done", document_mode: true });
  assert.deepEqual(steps.map((step) => step.detail), ["Cheap provider · small", "Main provider · large"]);
  assert.ok(steps.every((step) => step.status === "done"));
});

test("cancelled and interrupted requests never leave a perpetual running tool", () => {
  const events = [event(1, "tool_call", { id: "c1", name: "append_reply" })];
  for (const status of ["cancelled", "interrupted"]) {
    const steps = timelineSteps(events, { status });
    assert.equal(steps[0].status, "cancelled");
  }
});

test("repeated tool IDs in separate rounds attach results to the open call", () => {
  const events = [event(1, "tool_call", { id: "same", name: "read" }), event(2, "tool_result", { id: "same", ok: true }),
    event(3, "tool_call", { id: "same", name: "read" }), event(4, "tool_result", { id: "same", ok: false, error: "failed" })];
  const steps = timelineSteps(events, { status: "done" });
  assert.equal(steps[0].output.id, 2);
  assert.equal(steps[1].output.id, 4);
  assert.equal(steps[0].status, "done");
  assert.equal(steps[1].status, "error");
});
