type Subscription = (visible: boolean) => void;
const roots = new WeakMap<Element, { observer: IntersectionObserver; listeners: Map<Element, Subscription> }>();

export function observeMessageBody(element: HTMLElement, update: Subscription): () => void {
  const root = element.closest(".chat-scroll, .document-content");
  if (!root || typeof IntersectionObserver === "undefined") { update(true); return () => {}; }
  let group = roots.get(root);
  if (!group) {
    const listeners = new Map<Element, Subscription>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
    }, { root, rootMargin: "800px 0px" });
    group = { observer, listeners };
    roots.set(root, group);
  }
  group.listeners.set(element, update);
  group.observer.observe(element);
  return () => {
    group!.observer.unobserve(element);
    group!.listeners.delete(element);
    if (!group!.listeners.size) { group!.observer.disconnect(); roots.delete(root); }
  };
}

export function estimatedBodyHeight(text: string, width: number): number {
  const columns = Math.max(12, Math.floor((width || 320) / 10));
  let lines = 0;
  for (const line of text.split("\n")) lines += Math.max(1, Math.ceil(line.length / columns));
  return Math.max(48, lines * 25);
}

export function materializeMessageBody(message: HTMLElement) {
  for (const body of message.querySelectorAll<HTMLElement>("[data-deferred-body]")) {
    body.dispatchEvent(new Event("reveal-message-body"));
  }
}
