export type GuidanceSnippetItem = {
  id: string;
  name: string;
  content: string;
  tags?: string[];
};

export const MAX_GUIDANCE_ROWS = 3;
export const GUIDANCE_CHIP_GAP = 6;
export const MAX_MEASURED_SNIPPETS = 60;
export const DEFAULT_UNMEASURED_VISIBLE = 12;

export function appendGuidanceSnippet(current: string, addition: string): string {
  const trimmed = current.trim();
  const next = addition.trim();
  if (!next) return current;
  if (!trimmed) return next;
  if (trimmed.includes(next)) return current;
  return `${current.replace(/\s+$/, "")}\n${next}`;
}

export function computeVisibleSnippetCount({
  chipWidths,
  totalCount,
  containerWidth,
  triggerWidth,
  prefixWidth = 0,
  gap = GUIDANCE_CHIP_GAP,
  maxRows = MAX_GUIDANCE_ROWS,
}: {
  chipWidths: number[];
  totalCount: number;
  containerWidth: number;
  triggerWidth: number;
  prefixWidth?: number;
  gap?: number;
  maxRows?: number;
}): number {
  if (totalCount <= 0) return 0;
  if (containerWidth <= 0 || chipWidths.length === 0) {
    return Math.min(totalCount, DEFAULT_UNMEASURED_VISIBLE);
  }

  const effectiveContainer = Math.max(1, Math.floor(containerWidth));
  const clampedPrefix = prefixWidth > 0 ? Math.min(Math.ceil(prefixWidth), effectiveContainer) : 0;
  const clampedTrigger = Math.min(Math.max(1, Math.ceil(triggerWidth)), effectiveContainer);

  const countRows = (widths: number[]): number => {
    let rows = 1;
    let used = clampedPrefix;
    for (const rawWidth of widths) {
      const width = Math.min(Math.max(1, Math.ceil(rawWidth)), effectiveContainer);
      if (used > 0 && used + gap + width > effectiveContainer) {
        rows += 1;
        used = width;
      } else {
        used = used === 0 ? width : used + gap + width;
      }
    }
    return rows;
  };

  if (totalCount <= chipWidths.length && countRows(chipWidths.slice(0, totalCount)) <= maxRows) {
    return totalCount;
  }

  let best = 0;
  const maxCandidate = Math.min(totalCount - 1, chipWidths.length);
  for (let count = 0; count <= maxCandidate; count++) {
    if (countRows([...chipWidths.slice(0, count), clampedTrigger]) <= maxRows) {
      best = count;
    } else {
      break;
    }
  }
  return best;
}
