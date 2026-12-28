import { useEffect, useSyncExternalStore } from "react";
import { useApi } from "../api";
import { useSwarmApi } from "./api";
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
