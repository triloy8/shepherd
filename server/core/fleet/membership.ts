import type { FleetView } from "../../ports/fleet.js";

export function discoverHub(view: FleetView | null) {
  const hubs = view?.peers.filter(peer => peer.role === "hub");
  return hubs?.length === 1 ? hubs[0] : undefined;
}

export function memberByAddress(view: FleetView, address: string) {
  if (view.self.addresses.includes(address)) return view.self;
  return view.peers.find(peer => peer.addresses.includes(address));
}

export function worker(view: FleetView | null, id: string) {
  return view?.peers.find(peer => peer.id === id && peer.role === "node");
}
