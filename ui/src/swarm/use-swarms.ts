import { useEffect, useMemo, useSyncExternalStore } from "react";
import { apiFor, useApi } from "../api";
import type { Device } from "../fleet";
import { swarmApi, useSwarmApi } from "./api";
import { selectedGroup, SwarmRoster } from "./roster";

// The device provider owns the client. Never share results across providers
// merely because their URL prefixes or thread ids happen to match.
const rosters = new WeakMap<ReturnType<typeof useApi>, SwarmRoster>();

export function useRoster() {
  const client = useApi();
  const api = useSwarmApi();
  let roster = rosters.get(client);
  if (!roster) {
    roster = new SwarmRoster(client.devicePrefix, api);
    rosters.set(client, roster);
  }
  const state = useSyncExternalStore(roster.subscribe, roster.getSnapshot, roster.getSnapshot);
  return { roster, state };
}

export function useSwarms(selected: string | null, open: boolean) {
  const { roster, state } = useRoster();
  const group = selectedGroup(state.groups, selected);
  useEffect(() => {
    if (open && (!state.online || !group)) roster.refresh();
  }, [roster, open, selected, state.online, group?.id]);
  return { roster, state, group };
}

// A browser has a small per-origin connection budget. Reuse the current
// device stream and poll other devices only while this workspace is open.
export function useDeviceRosters(devices?: Device[]) {
  const local = useApi();
  const { roster } = useRoster();
  const config = JSON.stringify(devices ?? []);
  const sources = useMemo(() => {
    const list: Device[] = JSON.parse(config);
    if (!list.some(d => d.id === local.deviceId)) list.unshift({ id: local.deviceId, name: local.deviceId || "This host" });
    return list.map(device => {
      const client = device.id === local.deviceId ? local : apiFor(device.id);
      return { device, client, roster: client === local ? roster : new SwarmRoster(client.devicePrefix, swarmApi(client), true) };
    });
  }, [local, roster, config]);
  const store = useMemo(() => {
    let states = sources.map(s => s.roster.getSnapshot());
    return {
      subscribe(listener: () => void) {
        const off = sources.map(s => s.roster.subscribe(listener));
        return () => off.forEach(stop => stop());
      },
      read() {
        const next = sources.map(s => s.roster.getSnapshot());
        if (states.some((s, i) => s !== next[i])) states = next;
        return states;
      },
    };
  }, [sources]);
  const states = useSyncExternalStore(store.subscribe, store.read);
  return sources.map((source, i) => ({ ...source, state: states[i] }));
}
