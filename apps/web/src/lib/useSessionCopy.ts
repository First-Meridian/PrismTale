import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "./api";

export function useSessionCopy(sessionId: string) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return useMutation({
    mutationFn: ({ messageId }: { messageId?: string }) => messageId
      ? api.branchSession(sessionId, { message_id: messageId }) : api.duplicateSession(sessionId),
    onSuccess: (created) => {
      queryClient.setQueryData(["session", created.id], created);
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      if (mounted.current) navigate(`/chat/${created.id}`);
    },
  });
}
