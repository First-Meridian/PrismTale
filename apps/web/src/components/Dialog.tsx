import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

export function Dialog({ title, children, onClose, wide = false, drawer = false, className = "" }: {
  title: string; children: ReactNode; onClose: () => void; wide?: boolean; drawer?: boolean; className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); return () => dialog?.close(); }, []);
  return <dialog ref={ref} className={`loom-dialog ${wide ? "dialog-wide" : ""} ${drawer ? "dialog-drawer" : ""} ${className}`.trim()} aria-labelledby={titleId}
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header className="dialog-header"><h2 id={titleId}>{title}</h2><button type="button" className="icon-button" aria-label="关闭窗口" onClick={onClose}><X size={18} /></button></header>
    <div className="dialog-body">{children}</div>
  </dialog>;
}
