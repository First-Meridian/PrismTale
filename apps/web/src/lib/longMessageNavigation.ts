export type MessageEdge = "top" | "bottom";

type Bounds = { top: number; bottom: number; height: number };
type MeasuredElement = { getBoundingClientRect: () => Bounds };
type MessageViewport = MeasuredElement & { clientHeight: number; scrollHeight: number; scrollTop: number };

export function longMessageAtViewport<T extends MeasuredElement>(messages: readonly T[], viewport: MessageViewport): T | null {
  const height = viewport.clientHeight;
  if (height <= 0) return null;
  const middle = viewport.getBoundingClientRect().top + height / 2;
  // DOM order is also vertical order; only the message under the viewport's
  // midpoint owns the floating controls, never a neighbouring short message.
  let low = 0, high = messages.length;
  while (low < high) {
    const index = Math.floor((low + high) / 2);
    if (messages[index].getBoundingClientRect().bottom <= middle) low = index + 1;
    else high = index;
  }
  const message = messages[low];
  const bounds = message?.getBoundingClientRect();
  return bounds && bounds.top <= middle && bounds.height > height ? message : null;
}

export function messageEdgeScrollTop(viewport: MessageViewport, message: MeasuredElement, edge: MessageEdge): number {
  const bounds = message.getBoundingClientRect();
  const top = viewport.getBoundingClientRect().top;
  const offset = edge === "top" ? bounds.top - top - 16 : bounds.bottom - top - viewport.clientHeight + 16;
  return Math.max(0, Math.min(viewport.scrollHeight - viewport.clientHeight, viewport.scrollTop + offset));
}

export function observeLongMessages(viewport: HTMLElement, onTarget: (target: HTMLElement | null) => void): () => void {
  const column = viewport.querySelector<HTMLElement>(".message-column");
  if (!column) { onTarget(null); return () => {}; }
  let messages: HTMLElement[] = [];
  let frame = 0;
  const update = () => { frame = 0; onTarget(longMessageAtViewport(messages, viewport)); };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
  const sizes = new ResizeObserver(schedule);
  sizes.observe(viewport);
  sizes.observe(column);
  const refresh = () => {
    const next = Array.from(column.querySelectorAll<HTMLElement>(":scope > .message"));
    const previous = new Set(messages), incoming = new Set(next);
    for (const message of messages) if (!incoming.has(message)) sizes.unobserve(message);
    for (const message of next) if (!previous.has(message)) sizes.observe(message);
    messages = next;
    schedule();
  };
  const children = new MutationObserver(refresh);
  children.observe(column, { childList: true });
  viewport.addEventListener("scroll", schedule, { passive: true });
  refresh();
  return () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    children.disconnect();
    viewport.removeEventListener("scroll", schedule);
  };
}
