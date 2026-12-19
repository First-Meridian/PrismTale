import type { Message, Run } from "./api";
import { EMPTY_TURN, type TurnState } from "../stores/stream.ts";

export type RegenerationView = {
  key: string;
  userMessageId: string;
  committedReplyId?: string;
  turn: TurnState;
  run?: Run;
  busy: boolean;
};

const isInPlaceKind = (kind?: string) => kind === "regenerate" || kind === "continue";

export function regenerationView(messages: Message[], turn: TurnState, runs: Run[]): RegenerationView | undefined {
  const active = runs.find((run) => ["preparing", "running", "stopping"].includes(run.status));
  const useActive = isInPlaceKind(active?.kind) && (!turn.running || turn.requestId === active?.id);
  const local = (isInPlaceKind(turn.kind) || Boolean(turn.regenerating)) && Boolean(turn.requestId || turn.regenerating);
  if (!useActive && !local) return;
  const key = useActive ? active!.id : (turn.requestId || turn.regenerating!);
  const run = runs.find((item) => item.id === key);
  const state = key === turn.requestId || (!useActive && local)
    ? turn
    : { ...EMPTY_TURN, requestId: key, kind: active?.kind ?? "regenerate", phase: run?.status };
  const targetReply = state.regenerating ? messages.find((item) => item.id === state.regenerating && item.role === "assistant") : undefined;
  const userMessageId = state.userMessageId ?? state.inputSaved?.user_message_id
    ?? targetReply?.reply_to_id ?? run?.user_message_id ?? targetReply?.id;
  if (!userMessageId) return;
  const hasTurnReply = messages.some(
    (item) => item.role === "assistant" && (item.reply_to_id === userMessageId || (!item.reply_to_id && item.id === userMessageId)),
  );
  const hasUserAnchor = messages.some((item) => item.role === "user" && item.id === userMessageId) || Boolean(targetReply && !targetReply.reply_to_id && targetReply.id === userMessageId);
  if (!hasUserAnchor || !hasTurnReply) return;
  const saved = messages.find((item) => item.role === "assistant" && (item.reply_to_id === userMessageId || item.id === userMessageId) && item.meta.run_id === key);
  return { key, userMessageId, run, turn: state, committedReplyId: state.committedReplyId || run?.message_id || saved?.id,
    busy: state.running || Boolean(run && ["preparing", "running", "stopping"].includes(run.status)) };
}
