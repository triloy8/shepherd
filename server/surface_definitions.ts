import type { SurfaceRegistry } from "./runtime/surface_registry.js";

// Production composition belongs at the root; shared runtime knows no transport.
// Register only implemented adapters and import only those selected at launch.
export function createSurfaceRegistry(fleet?: import("./ports/fleet.js").FleetDiscovery, supervised = false): SurfaceRegistry {
  return new Map([
    [
      "web",
      async () => {
        const [{ createWebSurface }, { SqliteSwarmStore }] = await Promise.all([
          import("./adapters/web/server.js"),
          import("./storage/swarm_store.js"),
        ]);
        return createWebSurface((directory) => new SqliteSwarmStore(directory), fleet, supervised);
      },
    ],
    ["discord", () => import("./adapters/discord/bot.js").then((module) => module.discordSurface)],
  ]);
}
export const surfaceRegistry = createSurfaceRegistry();
