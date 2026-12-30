import { cpus, freemem, totalmem, type } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import type { WebHostMetrics } from "../../../shared/protocol/host.js";

function sample() {
  let idle = 0, total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

export async function readHostMetrics(): Promise<WebHostMetrics> {
  const result: WebHostMetrics = { os: type(), cpu: null, ram: null };
  try {
    const total = totalmem(), free = freemem();
    if (total > 0 && free >= 0 && free <= total) result.ram = Math.round(100 * (1 - free / total));
  } catch { /* Memory counters are optional on restricted hosts. */ }
  try {
    const before = sample();
    await delay(250);
    const after = sample();
    const total = after.total - before.total, idle = after.idle - before.idle;
    if (total > 0 && idle >= 0 && idle <= total) result.cpu = Math.round(100 * (1 - idle / total));
  } catch { /* Some Android hosts restrict access to CPU counters. */ }
  return result;
}
