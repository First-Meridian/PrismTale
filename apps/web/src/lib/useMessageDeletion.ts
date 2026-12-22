import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type Message, type Run } from "./api";
import { forgetPendingTurn } from "./chatTurn";
import { clearDraft } from "./drafts";
import { EMPTY_TURN, useStreamStore } from "../stores/stream";

export function useMessageDeletion(sessionId: string) {
  const queryClient = useQueryClient();
  const keys = ["messages", "document", "context", "session", "runs", "user-runs", "run-trace", "run-event", "logs"];
  const cancel = () => Promise.all(keys.map((key) => queryClient.cancelQueries({ queryKey: [key, sessionId] })));
  return useMutation({
    mutationKey: ["delete-message", sessionId],
    mutationFn: (messageId: string) => api.deleteMessage(sessionId, messageId),
    onMutate: cancel,
    onSuccess: async (result) => {
      await cancel();
      const removed = new Set(result.deleted_message_ids);
      const removedRuns = new Set(result.deleted_run_ids);
      queryClient.setQueryData<{ items: Message[] }>(["messages", sessionId], (current) => {
        if (!current) return current;
        const replacement = current.items.find((item) => item.id === result.selected_message_id);
        return { ...current, items: current.items.filter((item) => !removed.has(item.id)).map((item) =>
          replacement && item.reply_to_id === replacement.reply_to_id ? { ...item, selected: item.id === replacement.id } : item) };
      });
      queryClient.setQueryData<string>(["document", sessionId], (current) => {
        if (!current) return current;
        const context = JSON.parse(current);
        context.messages = context.messages.filter((item: { id: string }) => !removed.has(item.id));
        if (result.summary_invalidated !== false) delete context.summary;
        return JSON.stringify(context);
      });
      for (const key of ["runs", "user-runs"]) queryClient.setQueriesData<{ items: Run[] }>({ queryKey: [key, sessionId] },
        (current) => current && ({ ...current, items: current.items.filter((run) => !removedRuns.has(run.id)) }));
      for (const id of removed) clearDraft(`app-document-edit-${sessionId}-${id}`);
      const stream = useStreamStore.getState();
      const turn = stream.turns[sessionId];
      if (turn && !turn.running && (removedRuns.has(turn.requestId ?? "")
        || [turn.userMessageId, turn.inputSaved?.user_message_id, turn.regenerating, turn.committedReplyId].some((id) => id && removed.has(id)))) {
        stream.patch(sessionId, { ...EMPTY_TURN });
        forgetPendingTurn(sessionId);
      }
      await Promise.all([...keys.map((key) => queryClient.invalidateQueries({ queryKey: [key, sessionId] })),
        queryClient.invalidateQueries({ queryKey: ["sessions"] })]);
    },
  });
}
