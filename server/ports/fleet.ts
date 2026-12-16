export type FleetPeer = {
  id: string;
  name: string;
  origin: string;
  addresses: string[];
  role: "hub" | "node" | null;
};

export type FleetView = {
  /** Only devices owned by this Tailscale user may appear in this view. */
  owner: number;
  self: FleetPeer;
  peers: FleetPeer[];
};

export type FleetFailure = "unavailable" | "denied";

/** A null view always revokes remote access. The reason only affects diagnostics and retries. */
export type FleetDiscovery = {
  initial: FleetView;
  watch(update: (view: FleetView | null, failure?: FleetFailure) => void): () => void;
};
