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

/** A null update means trust could not be refreshed. Drop remote access. */
export type FleetDiscovery = {
  initial: FleetView;
  managedWorker?: boolean;
  watch(update: (view: FleetView | null) => void): () => void;
};
