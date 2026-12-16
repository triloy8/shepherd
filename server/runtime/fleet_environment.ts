import type { FleetView } from "../ports/fleet.js";

type Environment = Record<string, string | undefined>;

export function fleetEnvironment(env: Environment, view: FleetView): Environment {
  if (view.self.role === "node") {
    return {
      ...env,
      SHEPHERD_SURFACES: "web",
      SHEPHERD_SIGNAL_WEBHOOK_ENABLED: "false",
      SHEPHERD_POLICY: env.SHEPHERD_POLICY === "workspace" ? "workspace" : "read_only",
    };
  }
  const surfaces = (env.SHEPHERD_SURFACES ?? "web").split(",").map((s) => s.trim());
  if (!surfaces.includes("web")) surfaces.push("web");
  return { ...env, SHEPHERD_SURFACES: surfaces.join(",") };
}
