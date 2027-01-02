import { expect, test } from "bun:test";
import { resourceRegistration } from "../server/core/surface/agent_resources.js";
import type { ProviderAccountLimits } from "../shared/protocol/account_limits.js";
import type { DynamicToolCallResponse } from "../shared/protocol/dynamic_tools.js";

function result(response: DynamicToolCallResponse) {
  const item = response.contentItems[0];
  if (!response.success || item?.type !== "text") throw Error("Expected a resource snapshot");
  return JSON.parse(item.text);
}

function fixture() {
  const state = { activeTurnId: "turn", provider: "local" };
  const report: ProviderAccountLimits = {
    provider: "local", availability: "available", checkedAt: 12, stale: false,
    source: "events", ordinaryUsageAllowed: true, message: "private diagnostic",
    account: { plan: "private plan", authentication: "subscription", signedIn: true },
    resets: { availableCount: 1, credits: [] }, extraUsage: null,
    windows: [{
      id: "private-id", groupId: null, label: "Short", subtitle: null, usedPercent: 86,
      durationMinutes: 300, observedAt: 10, resetsAt: 100, status: "available", stale: false,
    }],
  };
  const reads: string[] = [];
  const service = {
    getThreadState: () => state,
    listProviders: () => [{ id: "local", accountReporting: true }],
    getRuntimeActivity: () => ({ activeTurnThreadIds: ["private-thread"], pendingApprovalIds: ["private-approval"] }),
    readAccount: async (id: string, refresh = false) => { reads.push(id + ":" + refresh); return report; },
  };
  const sample = async () => ({ cpu: 25, ram: 50 });
  const call = { threadId: "thread", turnId: "turn", namespace: "shepherd", tool: "agent_resources", arguments: {}, callId: "call" };
  return { state, report, reads, service, sample, call };
}

test("shares simultaneous reads and exposes only allowance and aggregate activity", async () => {
  const { service, reads, sample, call } = fixture();
  let samples = 0;
  const tool = resourceRegistration(service, () => { samples++; return sample(); });
  const [a, b] = await Promise.all([tool.execute(call), tool.execute({ ...call, callId: "second" })]);
  expect(a).toEqual(b);
  expect(reads).toEqual(["local:false"]);
  expect(samples).toBe(1);
  expect(a.success).toBe(true);
  expect(JSON.stringify(a)).not.toContain("private");
  expect(result(a)).toMatchObject({
    provider: "local", host: { cpuUsedPercent: 25, ramUsedPercent: 50, busyConversations: 1, pendingApprovals: 1 },
    allowance: { source: "events", checkedAt: 12, windows: [{ remainingPercent: 14, resetsAt: 100 }] },
  });
  await tool.execute(call);
  expect(reads.length).toBe(2);
});

test("rejects overrides, inactive callers and changes during the read", async () => {
  const { service, reads, sample, call, state } = fixture();
  const tool = resourceRegistration(service, sample);
  for (const args of [{ provider: "other" }, { reset: true }, [], null]) {
    expect((await tool.execute({ ...call, arguments: args })).success).toBe(false);
  }
  expect((await tool.execute({ ...call, turnId: "old" })).success).toBe(false);
  expect(reads).toEqual([]);
  const pending = tool.execute(call);
  state.activeTurnId = "new";
  expect((await pending).success).toBe(false);
});

test("missing and stale usage never imply remaining capacity", async () => {
  const { service, sample, call, report } = fixture();
  const window = report.windows[0];
  report.windows.push({ ...window, stale: true }, { ...window, usedPercent: null });
  const tool = resourceRegistration(service, sample);
  const windows = async () => result(await tool.execute(call)).allowance.windows;
  expect((await windows()).map((w: { remainingPercent: number | null }) => w.remainingPercent)).toEqual([14, null, null]);
  report.stale = true;
  expect((await windows())[0]).toMatchObject({ stale: true, remainingPercent: null });
});

test("unsupported, failing and timed out providers preserve partial results and allow retry", async () => {
  const { service, sample, call, reads } = fixture();
  const run = async (tool: ReturnType<typeof resourceRegistration>) => result(await tool.execute(call));
  const unsupported = resourceRegistration({ ...service, listProviders: () => [] }, sample);
  expect((await run(unsupported)).allowance.availability).toBe("not_applicable");
  expect(reads).toEqual([]);
  const fail = async () => { throw Error("private diagnostic"); };
  const partial = await run(resourceRegistration({ ...service, readAccount: fail }, fail));
  expect(JSON.stringify(partial)).not.toContain("private");
  expect(partial.host.cpuUsedPercent).toBeNull();
  expect(partial.allowance.availability).toBe("unavailable");
  const tool = resourceRegistration(service, sample, 10);
  const original = service.readAccount;
  service.readAccount = () => new Promise(() => {});
  expect((await run(tool)).allowance.availability).toBe("unavailable");
  service.readAccount = original;
  expect((await run(tool)).allowance.availability).toBe("available");
});
