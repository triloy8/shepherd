export type FleetPeer = {
  id: string;
  name: string;
  origin: string;
  addresses: string[];
  role: "hub" | "node" | null;
  operator: boolean;
};

export type FleetView = {
  self: FleetPeer;
  peers: FleetPeer[];
};

/** A null update means trust could not be refreshed. Drop remote access. */
export type FleetDiscovery = {
  initial: FleetView;
  watch(update: (view: FleetView | null) => void): () => void;
};
