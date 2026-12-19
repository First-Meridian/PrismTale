import type { Message } from "./api";

export function indexChatMessages(messages: Message[]) {
  const replies = new Map<string, Message[]>();
  const byId = new Map<string, Message>();
  const visible: Message[] = [];
  let lastSeq = 0;
  for (const message of messages) {
    byId.set(message.id, message);
    lastSeq = Math.max(lastSeq, message.seq);
    if (message.role !== "assistant") { visible.push(message); continue; }
    const key = message.reply_to_id || message.id;
    const versions = replies.get(key);
    if (versions) versions.push(message);
    else { replies.set(key, [message]); visible.push(message); }
  }
  // Only recent replies mount their rich text on initial load. Older message
  // anchors and version controls stay available while their bodies are deferred.
  const eager = new Set(visible.filter((message) => message.role === "assistant").slice(-3).map((message) => message.id));
  return { visible, replies, byId, lastSeq, eager };
}
