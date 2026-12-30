import type { ThreadTokenUsage } from "../../../shared/protocol/requests";
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
const count = (value: unknown) => number(value)?.toLocaleString() ?? "Unknown";
const optional = (value: number | null | undefined) => value == null ? "Not reported" : count(value);

export function contextPercent(usage: ThreadTokenUsage | null | undefined) {
  const tokens = number(usage?.last?.totalTokens);
  const windowSize = number(usage?.contextWindow);
  return tokens !== null && windowSize !== null && windowSize > 0 ? Math.round(100 * tokens / windowSize) : null;
}

export function ContextUsage({ usage }: { usage: ThreadTokenUsage | null }) {
  if (!usage) return <p className="text-xs text-muted">No context telemetry yet. Send a turn first.</p>;
  const percent = contextPercent(usage);
  return <>
    {percent !== null && <>
      <h3>{percent}% of context used</h3>
      <meter className="context-meter" value={percent} max={100} aria-label="Context used" />
    </>}
    <dl className="settings-facts">
    <dt>Last turn tokens</dt><dd>{count(usage.last?.totalTokens)}</dd>
    <dt>Context window</dt><dd>{count(usage.contextWindow)}</dd>
    <dt>Total tokens</dt><dd>{count(usage.total?.totalTokens)}</dd>
    <dt>Input / cache read / cache write</dt><dd>{count(usage.total?.inputTokens)} / {optional(usage.total?.cacheReadInputTokens)} / {optional(usage.total?.cacheWriteInputTokens)}</dd>
    <dt>Output / reasoning</dt><dd>{count(usage.total?.outputTokens)} / {optional(usage.total?.reasoningOutputTokens)}</dd>
    </dl>
  </>;
}
