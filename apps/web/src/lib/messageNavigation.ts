import type { Message } from "./api";

export function userMessageEntries(messages: Message[]) {
  return messages.filter((message) => message.role === "user").sort((a, b) => a.seq - b.seq).map((message, index) => ({
    id: message.id,
    number: index + 1,
    text: message.content.replace(/\s+/g, " ").trim(),
    excluded: message.excluded,
    edited: Boolean(message.context_revision),
  }));
}

export function messageAtViewport(anchors: ArrayLike<{ getBoundingClientRect: () => { top: number } }>, top: number) {
  if (!anchors.length) return -1;
  let low = 0, high = anchors.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (anchors[middle].getBoundingClientRect().top <= top + 24) low = middle + 1;
    else high = middle;
  }
  return Math.max(0, low - 1);
}

export function messageScrollTop(viewport: { scrollTop: number; getBoundingClientRect: () => { top: number } },
  anchor: { getBoundingClientRect: () => { top: number } }) {
  return Math.max(0, viewport.scrollTop + anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 16);
}
