import { memo, useMemo } from "react";
import { formatGenerationDuration, formatMessageTimestamp, messageStats } from "../lib/messageStats";

export const MessageStats = memo(function MessageStats({
  text,
  latencyMs,
  createdAt,
}: {
  text: string;
  latencyMs?: number | null;
  createdAt?: number | null;
}) {
  const { characters, tokens } = useMemo(() => messageStats(text), [text]);
  const duration = useMemo(
    () => (typeof latencyMs === "number" && Number.isFinite(latencyMs) && latencyMs >= 0 ? formatGenerationDuration(latencyMs) : null),
    [latencyMs],
  );
  const timeInfo = useMemo(
    () => (typeof createdAt === "number" && createdAt > 0 ? formatMessageTimestamp(createdAt) : null),
    [createdAt],
  );
  return <div className="message-stats" aria-label="消息字数与 token 估值">
    <span title="按消息原文的非空白字符计数，包含标点、代码和格式标记。">{characters.toLocaleString()} 字</span>
    <span aria-hidden="true">·</span>
    <span title="仅估算本条消息原文的 tokens，包含空白；不含预设、其他消息或工具协议，不代表实际计费用量。">≈ {tokens.toLocaleString()} tokens</span>
    {duration && <>
      <span aria-hidden="true">·</span>
      <span title={duration.detail}>{duration.label}</span>
    </>}
    {timeInfo && <>
      <span aria-hidden="true">·</span>
      <time dateTime={timeInfo.full} title={`回复生成于 ${timeInfo.full}`}>{timeInfo.short}</time>
    </>}
  </div>;
});
