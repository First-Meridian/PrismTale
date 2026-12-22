import { Check, ChevronDown, Search } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { filterSelectOptions, nextEnabledOption, selectMenuPosition, type SelectOption } from "./selectOptions";
import "./Select.css";

type SelectProps = {
  id?: string;
  label: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  searchable?: boolean;
  allowCustom?: boolean;
  variant?: "field" | "ghost";
  className?: string;
};

export function Select({ id: triggerId, label, value, options, onChange, placeholder = "请选择", disabled = false,
  searchable = options.length > 7, allowCustom = false, variant = "field", className = "" }: SelectProps) {
  const id = useId();
  const listId = `${id}-list`;
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typeahead = useRef({ text: "", time: 0 });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeValue, setActiveValue] = useState<string | null>(null);
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null);
  const canSearch = searchable || allowCustom;
  const selected = options.find((option) => option.value === value);
  const shown = filterSelectOptions(options, query, allowCustom);
  const found = shown.findIndex((option) => option.value === activeValue && !option.disabled);
  const active = found >= 0 ? found : shown.findIndex((option) => !option.disabled);
  const optionId = (index: number) => `${id}-option-${index}`;

  const close = (restoreFocus: boolean) => {
    menu.current?.hidePopover();
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };
  const show = (edge?: "first" | "last") => {
    if (disabled) return;
    setQuery("");
    const enabled = options.filter((option) => !option.disabled);
    setActiveValue((edge === "first" ? enabled[0] : edge === "last" ? enabled.at(-1) : enabled.find((option) => option.value === value) ?? enabled[0])?.value ?? null);
    // A popup opened from a modal must stay inside that modal's focus scope.
    setPortalRoot(trigger.current?.closest("dialog") ?? document.body);
    setOpen(true);
  };
  const choose = (option: SelectOption) => {
    if (option.disabled || disabled) return;
    close(true);
    if (option.value !== value) onChange(option.value);
  };

  useLayoutEffect(() => {
    if (!open || !menu.current || !trigger.current) return;
    const popup = menu.current;
    popup.popover = "auto";
    popup.showPopover();
    const position = () => {
      const anchor = trigger.current;
      if (!anchor) return;
      const view = window.visualViewport;
      const viewport = { left: view?.offsetLeft ?? 0, top: view?.offsetTop ?? 0,
        width: view?.width ?? window.innerWidth, height: view?.height ?? window.innerHeight };
      const bounds = anchor.getBoundingClientRect();
      if (!anchor.getClientRects().length || bounds.bottom < viewport.top || bounds.top > viewport.top + viewport.height) {
        popup.hidePopover(); setOpen(false); return;
      }
      const initial = selectMenuPosition(bounds, viewport, canSearch ? 320 : 230, 360);
      popup.style.width = `${initial.width}px`;
      const contentHeight = Array.from(popup.children).reduce((height, child) =>
        height + (child === list.current ? child.scrollHeight : (child as HTMLElement).offsetHeight), 2);
      const result = selectMenuPosition(bounds, viewport, canSearch ? 320 : 230, contentHeight);
      popup.style.left = `${result.left}px`;
      popup.style.top = `${result.top}px`;
      popup.style.maxHeight = `${result.maxHeight}px`;
    };
    position();
    (search.current ?? list.current)?.focus({ preventScroll: true });
    const toggle = () => { if (!popup.matches(":popover-open")) setOpen(false); };
    const scroll = (event: Event) => { if (!popup.contains(event.target as Node)) position(); };
    const focusOutside = (event: FocusEvent) => {
      if (!popup.contains(event.target as Node) && event.target !== trigger.current) {
        popup.hidePopover(); setOpen(false);
      }
    };
    popup.addEventListener("toggle", toggle);
    document.addEventListener("focusin", focusOutside);
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", position);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    const observer = new ResizeObserver(position);
    observer.observe(popup);
    if (trigger.current) observer.observe(trigger.current);
    return () => {
      observer.disconnect();
      popup.removeEventListener("toggle", toggle);
      document.removeEventListener("focusin", focusOutside);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
      popup.hidePopover();
    };
  }, [open, canSearch]);

  useEffect(() => { if (disabled && open) close(false); }, [disabled, open]);
  useEffect(() => {
    if (!open || active < 0 || !list.current) return;
    const item = list.current.children[active] as HTMLElement | undefined;
    if (!item) return;
    const top = item.offsetTop - list.current.offsetTop;
    if (top < list.current.scrollTop) list.current.scrollTop = top;
    else if (top + item.offsetHeight > list.current.scrollTop + list.current.clientHeight) {
      list.current.scrollTop = top + item.offsetHeight - list.current.clientHeight;
    }
  }, [open, active, query]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); close(true);
    } else if (event.key === "Tab") {
      // Resume the form's tab sequence from the trigger, not the portaled popup.
      close(true);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = nextEnabledOption(shown, active, event.key === "ArrowDown" ? 1 : -1);
      setActiveValue(shown[next]?.value ?? null);
    } else if ((!canSearch || event.ctrlKey) && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      const enabled = shown.filter((option) => !option.disabled);
      setActiveValue((event.key === "Home" ? enabled[0] : enabled.at(-1))?.value ?? null);
    } else if (event.key === "Enter" || (!canSearch && event.key === " ")) {
      event.preventDefault(); event.stopPropagation();
      if (active >= 0) choose(shown[active]);
    } else if (!canSearch && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const now = Date.now();
      typeahead.current.text = now - typeahead.current.time < 700 ? typeahead.current.text + event.key : event.key;
      typeahead.current.time = now;
      const match = shown.find((option) => !option.disabled && option.label.toLocaleLowerCase().startsWith(typeahead.current.text.toLocaleLowerCase()));
      if (match) setActiveValue(match.value);
    }
  };

  return <>
    <button id={triggerId} ref={trigger} type="button" role="combobox" aria-label={label} aria-expanded={open}
      aria-haspopup="listbox" aria-controls={open ? listId : undefined} disabled={disabled}
      title={selected ? `${selected.label}${selected.description ? ` · ${selected.description}` : ""}` : value || placeholder}
      className={`select-trigger select-${variant} ${className}`} data-open={open || undefined}
      onClick={() => open ? close(true) : show()}
      onKeyDown={(event) => {
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault(); show(event.key === "Home" ? "first" : event.key === "End" ? "last" : undefined);
        }
      }}>
      <span className={`select-value ${!selected && !value ? "select-placeholder" : ""}`}>{selected?.label ?? (value || placeholder)}</span>
      <ChevronDown size={14} className="select-chevron" aria-hidden="true" />
    </button>
    {open && portalRoot && createPortal(<div ref={menu} className="select-menu" onKeyDown={onKeyDown}>
      {canSearch && <div className="select-search"><Search size={15} aria-hidden="true" /><input ref={search}
        role="combobox" aria-label={`搜索${label}`} aria-autocomplete="list" aria-expanded="true" aria-controls={listId}
        aria-activedescendant={active >= 0 ? optionId(active) : undefined}
        placeholder={allowCustom ? "搜索或输入模型 ID…" : `搜索${label}…`} value={query}
        onChange={(event) => { setQuery(event.target.value); setActiveValue(null); }} /></div>}
      <div ref={list} id={listId} role="listbox" aria-label={label} className="select-options"
        tabIndex={canSearch ? undefined : -1} aria-activedescendant={!canSearch && active >= 0 ? optionId(active) : undefined}>
        {shown.map((option, index) => <div id={optionId(index)} key={option.value} role="option"
          aria-selected={option.value === value} aria-disabled={option.disabled || undefined}
          className={`select-option ${index === active ? "is-active" : ""}`}
          onPointerMove={(event) => { if (event.pointerType === "mouse" && !option.disabled) setActiveValue(option.value); }}
          onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}>
          <span className="select-option-copy"><span>{option.label}</span>{option.description && <small>{option.description}</small>}</span>
          <span className="select-check" aria-hidden="true">{option.value === value && <Check size={15} />}</span>
        </div>)}
      </div>
      {shown.length === 0 && <p className="select-empty" role="status">没有匹配的选项</p>}
      <div className="select-footer"><span>{shown.length} 个选项</span><span>↑↓ 选择 · Enter 确认</span></div>
    </div>, portalRoot)}
  </>;
}
