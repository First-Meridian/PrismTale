export function ReplyNormalizationNote({ meta }: { meta?: Record<string, unknown> }) {
  const value = meta?.newline_normalization;
  if (!value || typeof value !== "object") return null;
  const info = value as { kind?: unknown; count?: unknown; version?: unknown; escaped_newlines?: unknown; backslash_linebreaks?: unknown };
  if (info.kind !== "escaped_newlines" || typeof info.count !== "number" || !Number.isSafeInteger(info.count) || info.count <= 0) return null;
  const positive = (count: unknown): count is number => typeof count === "number" && Number.isSafeInteger(count) && count > 0;
  const details = info.version === 2 ? [
    positive(info.escaped_newlines) ? `已将 ${info.escaped_newlines} 处转义换行转换为实际换行` : "",
    positive(info.backslash_linebreaks) ? `已移除 ${info.backslash_linebreaks} 处换行前多余的反斜杠` : "",
  ].filter(Boolean).join("；") : `保存时将 ${info.count} 处转义换行转换为实际换行`;
  return <p className="reply-normalization-note" aria-label="回复格式处理说明">
    <span className="badge">已兼容换行</span>
    <span>{details || `已规范 ${info.count} 处异常换行`}。</span>
  </p>;
}
