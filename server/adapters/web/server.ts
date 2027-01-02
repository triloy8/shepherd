import type { ProjectBoard } from "../../ports/project_board.js";
import { configureLogbook } from "./logbook.js";
import { homedir } from "node:os";
import { join, isAbsolute } from "node:path";
import type { SurfaceAdapter, SurfaceDefinition, SurfaceAdapterContext } from "../../core/surface_api.js";
import type { SwarmStore } from "../../ports/swarm_store.js";
import { readWebConfig, type WebConfig } from "../shared/browser_config.js";
import { createWebAdapter, type WebServe } from "../shared/browser_server.js";
import { loadUiAssets, type UiAssets } from "../shared/browser_ui_assets.js";
import type { FleetDiscovery } from "../../ports/fleet.js";
import { FleetHub } from "./fleet_hub.js";
import { fleetNode } from "./fleet_node.js";
import { WebChatApi } from "./api.js";

export function createWebSurface(store: (directory: string) => SwarmStore, fleet?: FleetDiscovery, supervised = false): SurfaceDefinition {
  return { configure(environment) {
    const config = readWebConfig(environment);
    if (fleet) config.deviceId = fleet.initial.self.id;
    const board = configureLogbook(environment);
    const directory = environment.SHEPHERD_SWARM_STATE_DIR ?? join(homedir(), ".shepherd", "swarm-groups");
    if (!isAbsolute(directory)) throw new Error("SHEPHERD_SWARM_STATE_DIR must be an absolute path.");
    if (fleet?.initial.self.role === "node")
      return context => withStore(store(directory), db => fleetNode(context, new WebChatApi(context, config, db, board), fleet, supervised));
    if (fleet) config.origins = [fleet.initial.self.origin];
    return context => createWebChatAdapter(context, config, store(directory), undefined, loadUiAssets,
      fleet ? new FleetHub(fleet) : undefined, board);
  } };
}
export function createWebChatAdapter(context: SurfaceAdapterContext, config: WebConfig, store: SwarmStore, serve?: WebServe, assetsLoader: () => Promise<UiAssets> = loadUiAssets, extension?: FleetHub, board?: ProjectBoard) {
  return withStore(store, db => createWebAdapter(context, config, serve, assetsLoader, {
    extension, createApi: activeConfig => {
      const api = new WebChatApi(context, activeConfig, db, board);
      extension?.bindMail(api);
      return api;
    },
  }));
}

function withStore<T extends SurfaceAdapter>(store: SwarmStore, create: (store: SwarmStore) => T): T {
  try {
    const adapter = create(store);
    return {
      ...adapter,
      async stop() {
        try { await adapter.stop(); } finally { store.close(); }
      },
    };
  } catch (error) {
    store.close();
    throw error;
  }
}
