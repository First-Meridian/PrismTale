import type { Trace } from "../lib/api";

type Piece = { text: string; macro?: { raw: string; trace?: Trace } };

/** Split raw fragment text into literal runs and `{{...}}` macros. */
function split(raw: string): Piece[] {
  const pattern = /\{\{[\s\S]*?\}\}/g;
  const pieces: Piece[] = [];
  let cursor = 0;
  for (let match = pattern.exec(raw); match !== null; match = pattern.exec(raw)) {
    if (match.index > cursor) pieces.push({ text: raw.slice(cursor, match.index) });
    pieces.push({ text: match[0], macro: { raw: match[0] } });
    cursor = match.index + match[0].length;
  }
  if (cursor < raw.length) pieces.push({ text: raw.slice(cursor) });
  return pieces;
}

/**
 * Renders a fragment's *raw* content with every macro highlighted by kind and a
 * hover tooltip of `raw → result` (PRESET-SPEC §7). Traces come from the engine;
 * a macro with no trace is either skipped or unknown.
 */
export function MacroText({ raw, traces }: { raw: string; traces: Trace[] }) {
  const byOffset = new Map<number, Trace>();
  for (const trace of traces) {
    if (!byOffset.has(trace.offset)) byOffset.set(trace.offset, trace);
  }

  let offset = 0;
  return (
    <pre className="macro-text">
      {split(raw).map((piece, index) => {
        if (!piece.macro) {
          const node = <span key={index}>{piece.text}</span>;
          offset += Array.from(piece.text).length;
          return node;
        }
        const candidate = byOffset.get(offset);
        const trace = candidate?.raw === piece.text ? candidate : undefined;
        offset += Array.from(piece.text).length;
        const title = trace
          ? `${trace.raw} → ${trace.result === "" ? "（空串）" : trace.result}`
          : "未求值（块被跳过，或该宏未被识别）";
        return (
          <span key={index} title={title} className="macro-token" data-kind={trace?.kind}>
            {piece.text}
          </span>
        );
      })}
    </pre>
  );
}
