import { create } from "zustand";
import type { InputSavedEvent, ToolCallEvent, ToolResultEvent } from "../lib/api";

export type TurnState = {
  running: boolean;
  text: string;
  previewText: string;
  reasoningText: string;
  error: string | null;
  failedInput: string;
  failedDirection?: string;
  requestId?: string;
  kind?: string;
  userMessageId?: string;
  phase?: string;
  inputSaved?: InputSavedEvent;
  committedReplyId?: string;
  pendingUser: string;
  pendingDirection?: string;
  baselineSeq: number;
  regenerating: string | null;
  warnings: string[];
  tools: (ToolCallEvent & Partial<ToolResultEvent> & { preamble?: string })[];
};
export const EMPTY_TURN: TurnState = { running: false, text: "", previewText: "", reasoningText: "", error: null, failedInput: "", failedDirection: "", pendingUser: "", pendingDirection: "", baselineSeq: 0, regenerating: null, warnings: [], tools: [], inputSaved: undefined, committedReplyId: undefined, requestId: undefined, kind: undefined, userMessageId: undefined, phase: undefined };
const buffers = new Map<string, { text: string; preview: string; reasoning: string; frame: number | null }>();
const paint = (id: string, patch: (id: string, state: Partial<TurnState>) => void) => {
  const buffer = buffers.get(id);
  if (!buffer || buffer.frame !== null) return;
  buffer.frame = requestAnimationFrame(() => {
    patch(id, { text: buffer.text, previewText: buffer.preview, reasoningText: buffer.reasoning });
    buffer.frame = null;
  });
};
export type TurnOutcome = "success" | "error";
export type TurnStartSignal = { seq: number; sessionId: string };
export type TurnCompletionSignal = {
  seq: number;
  sessionId: string;
  requestId?: string;
  outcome: TurnOutcome;
};
export type FinishTurnOptions = {
  suppressNotification?: boolean;
};
type StreamState = {
  turns: Record<string, TurnState>;
  lastStarted: TurnStartSignal | null;
  lastCompletion: TurnCompletionSignal | null;
  patch: (id: string, patch: Partial<TurnState>) => void;
  start: (id: string, text?: string, regenerating?: string, initial?: Partial<TurnState>) => void;
  append: (id: string, text: string) => void;
  preview: (id: string, text: string, reset?: boolean) => void;
  reasoningPreview: (id: string, text: string, reset?: boolean) => void;
  clearPreview: (id: string) => void;
  drain: (id: string) => string;
  finish: (id: string, options?: FinishTurnOptions) => void;
};

let startSignalSeq = 0;
let completionSignalSeq = 0;

function resolveTurnOutcome(turn: TurnState | undefined): TurnOutcome | null {
  if (!turn?.running) return null;
  if (turn.phase === "done" && !turn.error) return "success";
  if (turn.phase === "error" || Boolean(turn.error)) return "error";
  return null;
}

export const useStreamStore = create<StreamState>((set, get) => ({
  turns: {},
  lastStarted: null,
  lastCompletion: null,
  patch: (id, patch) => set((state) => {
    const current = state.turns[id] ?? EMPTY_TURN;
    if (Object.entries(patch).every(([key, value]) => current[key as keyof TurnState] === value)) return state;
    return { turns: { ...state.turns, [id]: { ...current, ...patch } } };
  }),
  start: (id, pendingUser = "", regenerating, initial) => {
    const previous = buffers.get(id);
    if (previous?.frame != null) cancelAnimationFrame(previous.frame);
    buffers.set(id, { text: "", preview: "", reasoning: "", frame: null });
    const nextStarted = { seq: ++startSignalSeq, sessionId: id };
    set((state) => {
      const current = state.turns[id] ?? EMPTY_TURN;
      return {
        turns: {
          ...state.turns,
          [id]: { ...current, ...EMPTY_TURN, running: true, pendingUser, regenerating: regenerating ?? null, ...initial },
        },
        lastStarted: nextStarted,
      };
    });
  },
  append: (id, text) => {
    const buffer = buffers.get(id);
    if (!buffer) return;
    buffer.text += text;
    buffer.preview = "";
    paint(id, get().patch);
  },
  preview: (id, text, reset = false) => {
    const buffer = buffers.get(id);
    if (!buffer || get().turns[id]?.committedReplyId) return;
    buffer.preview = reset ? text : buffer.preview + text;
    paint(id, get().patch);
  },
  reasoningPreview: (id, text, reset = false) => {
    const buffer = buffers.get(id);
    if (!buffer || get().turns[id]?.committedReplyId) return;
    buffer.reasoning = reset ? text : buffer.reasoning + text;
    paint(id, get().patch);
  },
  clearPreview: (id) => {
    const buffer = buffers.get(id);
    if (buffer) {
      buffer.preview = "";
      buffer.reasoning = "";
    }
    get().patch(id, { previewText: "", reasoningText: "", ...(buffer ? { text: buffer.text } : {}) });
  },
  drain: (id) => {
    const buffer = buffers.get(id);
    if (!buffer) return "";
    if (buffer.frame !== null) cancelAnimationFrame(buffer.frame);
    const text = buffer.text;
    buffers.set(id, { text: "", preview: buffer.preview, reasoning: buffer.reasoning, frame: null });
    get().patch(id, { text: "", previewText: buffer.preview, reasoningText: buffer.reasoning });
    return text;
  },
  finish: (id, options) => {
    const buffer = buffers.get(id);
    if (buffer?.frame != null) cancelAnimationFrame(buffer.frame);
    buffers.delete(id);
    set((state) => {
      const current = state.turns[id] ?? EMPTY_TURN;
      const previewText = current.committedReplyId || current.phase === "done" ? "" : buffer?.preview ?? current.previewText ?? "";
      const reasoningText = current.committedReplyId || current.phase === "done" ? "" : buffer?.reasoning ?? current.reasoningText ?? "";
      const outcome = options?.suppressNotification ? null : resolveTurnOutcome(state.turns[id]);
      const nextCompletion = outcome
        ? { seq: ++completionSignalSeq, sessionId: id, requestId: current.requestId, outcome }
        : state.lastCompletion;
      return {
        turns: {
          ...state.turns,
          [id]: { ...current, running: false, text: "", previewText, reasoningText, pendingUser: "", pendingDirection: "" },
        },
        lastCompletion: nextCompletion,
      };
    });
  },
}));
