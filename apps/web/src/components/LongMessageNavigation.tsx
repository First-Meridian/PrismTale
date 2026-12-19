import { ArrowDownToLine, ArrowUpToLine } from "lucide-react";
import { useLayoutEffect, useState, type RefObject } from "react";
import { observeLongMessages, type MessageEdge } from "../lib/longMessageNavigation";

export function LongMessageNavigation({ viewport, onJump }: {
  viewport: RefObject<HTMLDivElement>; onJump: (message: HTMLElement, edge: MessageEdge) => void;
}) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const container = viewport.current;
    if (container) return observeLongMessages(container, setTarget);
  }, [viewport]);
  if (!target) return null;
  const jump = (edge: MessageEdge) => {
    const container = viewport.current;
    if (container && container.contains(target) && target.getBoundingClientRect().height > container.clientHeight) onJump(target, edge);
  };
  return <nav className="long-message-navigation" aria-label="当前长消息定位">
    <button type="button" className="icon-button" aria-label="跳到当前消息顶部" title="跳到当前消息顶部" onClick={() => jump("top")}><ArrowUpToLine size={16} /></button>
    <button type="button" className="icon-button" aria-label="跳到当前消息底部" title="跳到当前消息底部" onClick={() => jump("bottom")}><ArrowDownToLine size={16} /></button>
  </nav>;
}
