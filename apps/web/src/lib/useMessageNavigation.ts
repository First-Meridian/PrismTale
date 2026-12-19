import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { messageAtViewport, messageScrollTop } from "./messageNavigation";
import { messageEdgeScrollTop, type MessageEdge } from "./longMessageNavigation";
import { materializeMessageBody } from "./deferredMessageBody";

export function useMessageNavigation(viewport: RefObject<HTMLDivElement>, content: unknown, ready: boolean, onNavigate: () => void) {
  const [currentId, setCurrentId] = useState("");
  const [highlightedId, setHighlightedId] = useState("");
  const pinned = useRef("");
  const jump = useCallback((id: string) => {
    const container = viewport.current;
    const anchor = container && Array.from(container.querySelectorAll<HTMLElement>("[data-user-message-id]"))
      .find((element) => element.dataset.userMessageId === id);
    if (!container || !anchor) return;
    onNavigate();
    pinned.current = id;
    setCurrentId(id);
    setHighlightedId(id);
    container.scrollTo({ top: messageScrollTop(container, anchor), behavior: "instant" });
  }, [viewport, onNavigate]);

  const jumpToEdge = useCallback((message: HTMLElement, edge: MessageEdge) => {
    const container = viewport.current;
    if (!container || !container.contains(message)) return;
    materializeMessageBody(message);
    onNavigate();
    const userId = message.dataset.userMessageId ?? message.dataset.userTurnId;
    pinned.current = userId || "<message-edge>";
    if (userId) setCurrentId(userId);
    setHighlightedId("");
    container.scrollTo({ top: messageEdgeScrollTop(container, message, edge), behavior: "instant" });
  }, [viewport, onNavigate]);

  const resume = useCallback(() => { pinned.current = ""; setHighlightedId(""); }, []);

  useLayoutEffect(() => {
    const container = viewport.current;
    if (!container) return;
    let frame = 0;
    const anchors = container.querySelectorAll<HTMLElement>("[data-user-message-id]");
    const update = () => {
      frame = 0;
      if (pinned.current) return;
      const index = messageAtViewport(anchors, container.getBoundingClientRect().top);
      setCurrentId(anchors[index]?.dataset.userMessageId ?? "");
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const interact = () => { pinned.current = ""; schedule(); };
    const keydown = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) interact();
    };
    container.addEventListener("scroll", schedule, { passive: true });
    container.addEventListener("wheel", interact, { passive: true });
    container.addEventListener("pointerdown", interact, { passive: true });
    container.addEventListener("keydown", keydown);
    const observer = new ResizeObserver(schedule);
    observer.observe(container);
    if (container.firstElementChild) observer.observe(container.firstElementChild);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      container.removeEventListener("scroll", schedule);
      container.removeEventListener("wheel", interact);
      container.removeEventListener("pointerdown", interact);
      container.removeEventListener("keydown", keydown);
    };
  }, [viewport, content, ready]);

  return { currentId, highlightedId, jump, jumpToEdge, resume, isPinned: () => Boolean(pinned.current) };
}
