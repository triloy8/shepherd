import { discovery, fleetEnvironment, readNetwork } from "./runtime/tailscale.js";
import { loadCommonEnvironment, readBoolean } from "./config/environment.js";
import { readRuntimeConfig } from "./config/runtime_environment.js";
import { createSurfaceRegistry } from "./surface_definitions.js";
import { prepareSurfaces } from "./runtime/surface_registry.js";
import { createSurfaceHost } from "./runtime/surface_host.js";
import { installShutdownHandlers } from "./runtime/process_lifecycle.js";
import { assertDefaultProviderAcceptsThreadDefaults, assertInstalledProvider, threadDefaultNotices } from "./runtime/provider_services.js";

async function main(): Promise<void> {
  const childEnvironment = loadCommonEnvironment();
  // An existing worker supervisor may still be running during an upgrade.
  const legacyWorker = process.argv.includes("--managed-worker");
  const supervised = legacyWorker || process.argv.includes("--supervised");
  const enabled = legacyWorker || process.argv.includes("--fleet") || readBoolean(process.env.SHEPHERD_FLEET_ENABLED, "SHEPHERD_FLEET_ENABLED", false);
  const read = () => readNetwork(process.env);
  const fleet = enabled ? discovery(await read(), read) : undefined;
  if (legacyWorker && fleet?.initial.self.role !== "node")
    throw Error("Managed workers require a shepherd-<name> node. Refusing to start a hub.");
  const env = fleet ? fleetEnvironment(process.env, fleet.initial) : process.env;
  if (fleet) console.info("Fleet", fleet.initial.self.role, fleet.initial.self.name);
  const config = readRuntimeConfig(env);
  if (config.defaultProvider) assertInstalledProvider(config.defaultProvider);
  const surfaces = await prepareSurfaces(env, createSurfaceRegistry(fleet && { ...fleet, supervised }));
  const threadDefaults = { policy: config.policy };
  assertDefaultProviderAcceptsThreadDefaults(threadDefaults, config.defaultProvider);
  for (const notice of threadDefaultNotices(threadDefaults)) console.warn(notice);
  // Complete all config validation before creating a runtime or opening clients.
  if (process.argv.includes("--check-config")) {
    console.info(`Shepherd configuration valid. Selected surfaces: ${surfaces.map(({ id }) => id).join(", ")}`);
    return;
  }
  const host = createSurfaceHost({ config, surfaces, serviceRole: supervised ? fleet?.initial.self.role ?? undefined : undefined, environment: childEnvironment });
  const removeHandlers = installShutdownHandlers(host.stop);
  try { await host.start(); }
  catch (error) { removeHandlers(); throw error; }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
