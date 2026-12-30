import type { apiFor } from "./api";

export type Defaults = { device: string | null; agent: string; project: string; model: string; effort: string };
export const initialDefaults: Defaults = { device: null, agent: "", project: "~", model: "", effort: "" };
const key = "shepherd.conversationDefaults";

export function readDefaults(): Defaults {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (value && (value.device === null || (typeof value.device === "string" && /^[\w-]{0,128}$/.test(value.device))) &&
        [value.agent, value.project, value.model, value.effort].every(item => typeof item === "string") && value.project.trim()) return value;
  } catch { /* Storage is optional. */ }
  return initialDefaults;
}

export function storeDefaults(value: Defaults) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Keep in memory. */ }
}

// Only configure a newly created conversation. An agent or device override
// must never inherit settings from a different catalog.
export async function applyDefaults(client: Pick<ReturnType<typeof apiFor>, "deviceId" | "setModel" | "setEffort">,
  id: string, provider: string, defaults: Defaults) {
  if (defaults.device !== client.deviceId || defaults.agent !== provider) return;
  if (defaults.model) await client.setModel(id, defaults.model);
  if (defaults.effort) await client.setEffort(id, defaults.effort);
}

// A Home override belongs only to one device/agent pair and never changes saved defaults.
export function taskDefaults(defaults: Defaults, device: string, agent: string, project: string, override?: Defaults): Defaults {
  const matches = (entry?: Defaults) => entry?.device === device && entry.agent === agent;
  const source = matches(override) ? override : matches(defaults) ? defaults : undefined;
  return { device, agent, project: project.trim(), model: source?.model ?? "", effort: source?.effort ?? "" };
}
