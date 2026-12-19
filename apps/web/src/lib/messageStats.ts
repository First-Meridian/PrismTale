export function messageStats(text: string) {
  let characters = 0;
  let ascii = 0;
  let nonAscii = 0;
  for (const character of text) {
    if (!/\s/u.test(character)) characters++;
    if (character.codePointAt(0)! < 128) ascii++;
    else nonAscii++;
  }
  // Match the server's context.estimate_tokens, counting Unicode code points.
  return { characters, tokens: Math.ceil(ascii / 3 + nonAscii * 1.5) };
}

export function formatGenerationDuration(ms: number): { label: string; detail: string } {
  const safeMs = Math.max(0, Math.round(ms));
  const detail = `生成耗时 ${(safeMs / 1000).toFixed(2)} 秒（${safeMs.toLocaleString()} ms）`;
  if (safeMs < 1000) {
    return { label: `耗时 ${safeMs} ms`, detail };
  }
  if (safeMs < 60_000) {
    return { label: `耗时 ${(safeMs / 1000).toFixed(1)} 秒`, detail };
  }
  const minutes = Math.floor(safeMs / 60_000);
  const seconds = Math.round((safeMs % 60_000) / 1000);
  return {
    label: seconds > 0 ? `耗时 ${minutes} 分 ${seconds} 秒` : `耗时 ${minutes} 分钟`,
    detail,
  };
}

function pad2(num: number): string {
  return String(num).padStart(2, "0");
}

export function formatMessageTimestamp(
  timestamp: number,
  now: Date = new Date(),
): { short: string; full: string } | null {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
  const epochMs = timestamp > 1e11 ? timestamp : timestamp * 1000;
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) return null;

  const y = date.getFullYear();
  const m = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const mm = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());
  const full = `${y}-${m}-${d} ${hh}:${mm}:${ss}`;

  const sameDay =
    y === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return { short: `${hh}:${mm}`, full };
  }
  if (y === now.getFullYear()) {
    return { short: `${m}-${d} ${hh}:${mm}`, full };
  }
  return { short: `${y}-${m}-${d} ${hh}:${mm}`, full };
}
