import { ArrowDown, ArrowUp, ChevronsDown, List, Search } from "lucide-react";
import { useMemo, useState } from "react";
import type { Message } from "../lib/api";
import { userMessageEntries } from "../lib/messageNavigation";
import { Dialog } from "./Dialog";

export function MessageNavigation({ messages, currentId, atLatest, onJump, onLatest }: {
  messages: Message[]; currentId: string; atLatest: boolean; onJump: (id: string) => void; onLatest: () => void;
}) {
  const entries = useMemo(() => userMessageEntries(messages), [messages]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const index = entries.findIndex((entry) => entry.id === currentId);
  const needle = query.trim().toLocaleLowerCase();
  const visible = useMemo(() => open ? entries.filter((entry) => `${entry.number} ${entry.text}`.toLocaleLowerCase().includes(needle)) : [], [entries, needle, open]);
  const choose = (id: string) => { setOpen(false); onJump(id); };
  if (!entries.length) return null;
  return <>
    <nav className="message-navigation" aria-label="用户消息导航">
      <button type="button" className="icon-button" aria-label="上一条用户消息" title="上一条用户消息" disabled={index <= 0}
        onClick={() => { if (index > 0) onJump(entries[index - 1].id); }}><ArrowUp size={15} /></button>
      <button type="button" className="message-directory-button" aria-label="打开用户消息目录" title={`消息目录（${index < 0 ? "—" : index + 1} / ${entries.length}）· 点击搜索并定位`} onClick={() => { setQuery(""); setOpen(true); }}>
        <List size={15} /><span className="message-directory-label">目录</span><small>{index < 0 ? "—" : index + 1}/{entries.length}</small>
      </button>
      <button type="button" className="icon-button" aria-label="下一条用户消息" title="下一条用户消息" disabled={index < 0 || index >= entries.length - 1}
        onClick={() => { if (index >= 0 && index < entries.length - 1) onJump(entries[index + 1].id); }}><ArrowDown size={15} /></button>
      <button type="button" className="icon-button message-navigation-latest" aria-label="回到最新消息" title="回到最新消息" disabled={atLatest} onClick={onLatest}><ChevronsDown size={15} /></button>
    </nav>
    {open && <Dialog title="用户消息目录" onClose={() => setOpen(false)}>
      <p className="text-sm text-loom-dim">按用户发送的消息定位。</p>
      <label className="message-navigation-search"><Search size={16} /><input autoFocus aria-label="搜索用户消息" placeholder="搜索消息内容或序号…" value={query}
        onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && visible[0]) { event.preventDefault(); choose(visible[0].id); }
        }} /></label>
      <p className="text-xs text-loom-dim">{needle ? `找到 ${visible.length} 条` : `共 ${entries.length} 条用户消息`}</p>
      <ol className="message-directory">{visible.map((entry) => <li key={entry.id}>
        <button type="button" aria-current={entry.id === currentId ? "location" : undefined} onClick={() => choose(entry.id)}>
          <span className="message-directory-heading"><strong>第 {entry.number} 条</strong>{entry.edited && <small>已编辑</small>}{entry.excluded && <small>旧记录 · 未纳入上下文</small>}</span>
          <span className="message-directory-text">{entry.text.slice(0, 180) || "（空消息）"}{entry.text.length > 180 ? "…" : ""}</span>
        </button>
      </li>)}</ol>
      {!visible.length && <p className="message-directory-empty">没有匹配的用户消息。</p>}
    </Dialog>}
  </>;
}
