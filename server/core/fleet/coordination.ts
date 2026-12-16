import type { FleetDiscovery, FleetFailure, FleetView } from "../../ports/fleet.js";
import { worker } from "./membership.js";

/** Only live connections to current workers appear in the roster. The adapter owns I/O. */
export class FleetCoordinator<Connection> {
  private view: FleetView | null;
  private failure?: FleetFailure;
  private readonly connections = new Map<string, Connection>();
  private readonly access = new Map<string, AbortController>();
  private readonly unwatch: () => void;

  constructor(discovery: FleetDiscovery, private readonly disconnect: (connection: Connection) => void) {
    this.view = discovery.initial;
    this.unwatch = discovery.watch((view, failure) => this.update(view, failure));
  }

  get membership() { return this.view; }

  get unavailable() { return this.failure === "unavailable"; }

  private update(view: FleetView | null, failure?: FleetFailure) {
    this.failure = view ? undefined : failure;
    this.view = view;
    for (const [id, controller] of this.access) {
      if (view?.self.id === id || view?.peers.some(peer => peer.id === id)) continue;
      this.access.delete(id);
      controller.abort();
    }
    for (const [id, connection] of this.connections) {
      if (worker(view, id)) continue;
      this.connections.delete(id);
      this.disconnect(connection);
    }
  }

  // Existing subscriptions must end when a member loses access.
  accessSignal(id: string): AbortSignal {
    const controller = this.access.get(id) ?? new AbortController();
    this.access.set(id, controller);
    return controller.signal;
  }

  connection(id: string) { return this.connections.get(id); }

  attach(id: string, connection: Connection): boolean {
    if (!worker(this.view, id) || this.connections.has(id)) return false;
    this.connections.set(id, connection);
    return true;
  }

  detach(id: string, connection: Connection) {
    // A delayed close from an earlier connection must leave its replacement intact.
    if (this.connections.get(id) === connection) this.connections.delete(id);
  }

  roster() {
    const devices = Array.from(this.connections.keys(), id => ({ id, name: worker(this.view, id)!.name }));
    return { hostName: this.view?.self.name, devices };
  }

  dispose() {
    this.unwatch();
    this.update(null);
  }
}
