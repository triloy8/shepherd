import type { ProviderAccountLimits } from "../../../shared/protocol/account_limits.js";

type Block = { reason: string; resetAt?: number };

/** Provider timestamps are Unix seconds. Alarm deadlines are milliseconds. */
export function allowanceBlock(
  report: ProviderAccountLimits | null, provider: string, minimum: number, due: number, now: number,
): Block | null {
  const unknown = { reason: "Fresh provider allowance unavailable" };
  const fresh = (seconds: number | null) => seconds !== null && Number.isFinite(seconds) &&
    seconds * 1000 >= Math.max(due, now - 120_000) && seconds * 1000 <= now;
  if (!report || report.provider !== provider || report.source !== "provider" ||
      report.availability !== "available" || report.stale || !fresh(report.checkedAt) ||
      !report.windows.length) return unknown;

  let blocked: Block | null = null;
  for (const window of report.windows) {
    const { usedPercent, resetsAt } = window;
    const resetAt = resetsAt === null ? undefined : Math.ceil(resetsAt * 1000);
    if (window.stale || !fresh(window.observedAt) || usedPercent === null ||
        !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100 ||
        (resetAt !== undefined && (!Number.isSafeInteger(resetAt) || resetAt <= now || resetAt > 8.64e15))) return unknown;
    if (window.status === "limited" || usedPercent > 100 - minimum) {
      // The next useful check is after all currently blocking resets.
      if (!blocked || (resetAt ?? 0) > (blocked.resetAt ?? 0)) {
        const minutes = window.durationMinutes;
        const scope = !minutes ? "Provider window" : minutes % 1440 === 0 ? minutes / 1440 + "-day window"
          : minutes % 60 === 0 ? minutes / 60 + "-hour window" : minutes + "-minute window";
        blocked = { reason: scope + (window.status === "limited" ? " is limited" : " below requested allowance"), resetAt };
      }
    }
  }
  if (blocked) return blocked;
  if (report.ordinaryUsageAllowed !== true || report.extraUsage?.active === true || report.account.signedIn === false)
    return { reason: "Ordinary usage unconfirmed" };
  return null;
}
