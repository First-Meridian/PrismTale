import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { estimatedBodyHeight, observeMessageBody } from "../lib/deferredMessageBody";

export const DeferredMessageBody = memo(function DeferredMessageBody({ text, eager = false, children }: {
  text: string; eager?: boolean; children: ReactNode;
}) {
  const shell = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(eager);
  const [focused, setFocused] = useState(false);
  const [placeholderHeight, setPlaceholderHeight] = useState(() => estimatedBodyHeight(text, 320));
  const measured = useRef(0);
  const expanded = useRef<boolean[]>([]);
  const visible = eager || near || focused;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const currentText = useRef(text);

  useLayoutEffect(() => {
    const element = shell.current;
    if (!element) return;
    if (currentText.current !== text) { measured.current = 0; expanded.current = []; currentText.current = text; }
    if (!visible) setPlaceholderHeight(measured.current || estimatedBodyHeight(text, element.clientWidth));
  }, [text, visible]);

  useLayoutEffect(() => {
    const element = shell.current;
    if (!element) return;
    const reveal = () => { flushSync(() => setNear(true)); };
    const unsubscribe = observeMessageBody(element, (isNear) => {
      if (!isNear && visibleRef.current && content.current) {
        measured.current = content.current.getBoundingClientRect().height;
        expanded.current = Array.from(content.current.querySelectorAll("details")).map((details) => details.open);
        setPlaceholderHeight(measured.current);
      }
      setNear(isNear);
    });
    const resize = new ResizeObserver(() => {
      const width = element.clientWidth;
      if (!visibleRef.current) {
        // Width changes invalidate heights measured at the previous line wrapping.
        if (width !== lastWidth) { measured.current = 0; setPlaceholderHeight(estimatedBodyHeight(currentText.current, width)); }
      }
      lastWidth = width;
    });
    let lastWidth = element.clientWidth;
    resize.observe(element);
    element.addEventListener("reveal-message-body", reveal);
    return () => { unsubscribe(); resize.disconnect(); element.removeEventListener("reveal-message-body", reveal); };
  }, []);

  useLayoutEffect(() => {
    if (!visible || !content.current) return;
    const element = content.current;
    for (const [index, details] of Array.from(element.querySelectorAll("details")).entries()) {
      if (expanded.current[index]) details.open = true;
    }
    const resize = new ResizeObserver(() => { measured.current = element.getBoundingClientRect().height; });
    resize.observe(element);
    return () => resize.disconnect();
  }, [visible, text]);

  return <div ref={shell} data-deferred-body={visible ? "rendered" : "placeholder"}
    onFocusCapture={() => setFocused(true)} onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
    {visible ? <div ref={content} className="deferred-message-content">{children}</div>
      : <div className="deferred-message-placeholder" style={{ height: placeholderHeight }}>
        <button type="button" className="text-button" onClick={() => setNear(true)}>显示消息正文</button>
      </div>}
  </div>;
});
