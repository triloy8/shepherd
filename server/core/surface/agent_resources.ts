import type { ProviderAccountLimits } from "../../../shared/protocol/account_limits.js";
import type { DynamicToolCallResponse } from "../../../shared/protocol/dynamic_tools.js";
import type { ConversationService } from "../conversation/conversation_service.js";
import type { DynamicToolRegistration } from "../conversation/dynamic_tool_registry.js";

type Resources = Pick<ConversationService, "getRuntimeActivity" | "readAccount"> & {
  getThreadState(threadId: string): { provider: string; activeTurnId: string | null };
  listProviders(): { id: string; accountReporting?: boolean }[];
};
type Metrics = { cpu: number | null; ram: number | null };

function response(success: boolean, value: unknown): DynamicToolCallResponse {
  return { success, contentItems: [{ type: "text", text: JSON.stringify(value) }] };
}

function allowance(report: ProviderAccountLimits | null, supported: boolean) {
  if (!report) return {
    availability: supported ? "unavailable" : "not_applicable", source: "none",
    checkedAt: null, stale: true, ordinaryUsageAllowed: null, windows: [],
  };
  const { availability, source, checkedAt, stale, ordinaryUsageAllowed } = report;
  return {
    availability, source, checkedAt, stale, ordinaryUsageAllowed,
    windows: report.windows.map(window => {
      const { label, durationMinutes, usedPercent, status, observedAt, resetsAt } = window;
      const outdated = stale || window.stale;
      const remainingPercent = !outdated && availability === "available" &&
        usedPercent !== null && usedPercent >= 0 && usedPercent <= 100
        ? 100 - usedPercent : null;
      return { label, durationMinutes, usedPercent, remainingPercent, status, observedAt, resetsAt, stale: outdated };
    }),
  };
}

export function resourceRegistration(
  service: Resources, sample: () => Promise<Metrics>, timeoutMs = 5000,
): DynamicToolRegistration {
  const reads = new Map<string, Promise<ProviderAccountLimits | null>>();
  let sampling: Promise<{ metrics: Metrics | null; observedAt: number }> | undefined;

  // Share only overlapping reads. The provider owns cache freshness.
  function read(provider: string) {
    const existing = reads.get(provider);
    if (existing) return existing;
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const pending = Promise.race([service.readAccount(provider, false), timeout])
      .catch(() => null).finally(() => {
        clearTimeout(timer);
        reads.delete(provider);
      });
    reads.set(provider, pending);
    return pending;
  }

  return {
    namespace: "shepherd", namespaceDescription: "Services supplied by the Shepherd conversation bridge.",
    name: "agent_resources",
    description: "Read this conversation's provider allowance windows and local host load. Times are Unix seconds. Quota may be shared. Stale or missing readings cannot confirm capacity. No resources are reserved.",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    async execute({ threadId, turnId, arguments: args }) {
      if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length) {
        return response(false, { error: "agent_resources takes no arguments." });
      }
      const denied = () => response(false, { error: "An active conversation turn is required." });
      try {
        const state = service.getThreadState(threadId);
        if (!turnId || state.activeTurnId !== turnId) return denied();
        const provider = state.provider;
        const supported = !!service.listProviders().find(item => item.id === provider)?.accountReporting;
        sampling ??= sample().catch(() => null)
          .then(metrics => ({ metrics, observedAt: Date.now() / 1000 }))
          .finally(() => { sampling = undefined; });
        const [{ metrics, observedAt }, report] = await Promise.all([sampling, supported ? read(provider) : null]);
        const current = service.getThreadState(threadId);
        if (current.activeTurnId !== turnId || current.provider !== provider) return denied();
        const activity = service.getRuntimeActivity();
        return response(true, {
          provider, allowance: allowance(report?.provider === provider ? report : null, supported),
          host: {
            observedAt, cpuUsedPercent: metrics?.cpu ?? null, ramUsedPercent: metrics?.ram ?? null,
            busyConversations: activity.activeTurnThreadIds.length, pendingApprovals: activity.pendingApprovalIds.length,
          },
        });
      } catch { return denied(); }
    },
  };
}
