import { useLayoutEffect, useRef, useState } from "react";
import {
  computeVisibleSnippetCount,
  DEFAULT_UNMEASURED_VISIBLE,
  GUIDANCE_CHIP_GAP,
  MAX_GUIDANCE_ROWS,
  MAX_MEASURED_SNIPPETS,
  type GuidanceSnippetItem,
} from "../lib/guidanceSnippets";
import { Select } from "./Select";

export function GuidanceSnippetBar({
  snippets,
  disabled = false,
  prefixLabel,
  ariaLabel = "常用指导词选择",
  onSelect,
}: {
  snippets: GuidanceSnippetItem[];
  disabled?: boolean;
  prefixLabel?: string;
  ariaLabel?: string;
  onSelect: (content: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [visibleCount, setVisibleCount] = useState<number>(() =>
    Math.min(snippets.length, DEFAULT_UNMEASURED_VISIBLE),
  );

  useLayoutEffect(() => {
    const container = containerRef.current;
    const measure = measureRef.current;
    if (!container || !measure || snippets.length === 0) {
      setVisibleCount((prev) => (prev === 0 ? prev : 0));
      return;
    }

    const recalculate = () => {
      const width = container.clientWidth;
      if (width <= 0) return;
      const prefixEl = measure.querySelector<HTMLElement>("[data-measure-prefix]");
      const triggerEl = measure.querySelector<HTMLElement>("[data-measure-trigger]");
      const chipEls = Array.from(measure.querySelectorAll<HTMLElement>("[data-measure-chip]"));
      const next = computeVisibleSnippetCount({
        chipWidths: chipEls.map((el) => el.getBoundingClientRect().width),
        totalCount: snippets.length,
        containerWidth: Math.max(1, width - 1),
        triggerWidth: triggerEl ? triggerEl.getBoundingClientRect().width : 116,
        prefixWidth: prefixEl ? prefixEl.getBoundingClientRect().width : 0,
        gap: GUIDANCE_CHIP_GAP,
        maxRows: MAX_GUIDANCE_ROWS,
      });
      setVisibleCount((prev) => (prev === next ? prev : next));
    };

    recalculate();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => recalculate());
    observer.observe(container);
    return () => observer.disconnect();
  }, [snippets, prefixLabel]);

  if (snippets.length === 0) return null;

  const clampedVisible = Math.min(visibleCount, snippets.length);
  const visibleSnippets = snippets.slice(0, clampedVisible);
  const overflowSnippets = snippets.slice(clampedVisible);

  return (
    <div ref={containerRef} className="guidance-snippet-bar-wrap">
      <div ref={measureRef} className="guidance-snippet-measure" aria-hidden="true">
        {prefixLabel && (
          <span data-measure-prefix="" className="guidance-snippet-label">
            {prefixLabel}
          </span>
        )}
        {snippets.slice(0, MAX_MEASURED_SNIPPETS).map((snippet) => (
          <span key={snippet.id} data-measure-chip="" className="guidance-chip">
            {snippet.name}
          </span>
        ))}
        <span data-measure-trigger="" className="guidance-chip guidance-more-measure">
          更多（{snippets.length}）… ▾
        </span>
      </div>
      <div className="guidance-snippet-bar" aria-label={ariaLabel}>
        {prefixLabel && <span className="guidance-snippet-label">{prefixLabel}</span>}
        {visibleSnippets.map((snippet) => (
          <button
            key={snippet.id}
            type="button"
            className="guidance-chip"
            disabled={disabled}
            title={snippet.content}
            onClick={() => onSelect(snippet.content)}
          >
            {snippet.name}
          </button>
        ))}
        {overflowSnippets.length > 0 && (
          <Select
            label="更多常用指导词"
            variant="ghost"
            searchable
            disabled={disabled}
            value=""
            placeholder={`更多（${overflowSnippets.length}）…`}
            options={overflowSnippets.map((snippet) => ({
              value: snippet.id,
              label: snippet.name,
              description: snippet.content.replace(/\s+/g, " ").slice(0, 72),
            }))}
            onChange={(selectedId) => {
              const found = overflowSnippets.find((snippet) => snippet.id === selectedId);
              if (found) onSelect(found.content);
            }}
          />
        )}
      </div>
    </div>
  );
}
