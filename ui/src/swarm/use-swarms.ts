import { useEffect, useSyncExternalStore } from "react";
import { useApi } from "../api";
import { useSwarmApi } from "./api";
import { selectedGroup, SwarmRoster } from "./roster";

// The device provider owns the client. Never share results across providers
// merely because their URL prefixes or thread ids happen to match.
const rosters = new WeakMap<ReturnType<typeof useApi>, SwarmRoster>();

export function useSwarms(selected: string | null, open: boolean) {
  const client = useApi();
  const api = useSwarmApi();
  let roster = rosters.get(client);
  if (!roster) {
    roster = new SwarmRoster(client.devicePrefix, api);
    rosters.set(client, roster);
  }
  const state = useSyncExternalStore(roster.subscribe, roster.getSnapshot, roster.getSnapshot);
  const group = selectedGroup(state.groups, selected);
  const id = open ? group?.id : undefined;
  useEffect(() => id ? roster.observe(id) : undefined, [roster, id]);
  useEffect(() => {
    const current = roster.getSnapshot();
    if (open && current.groups && (!current.online || !selectedGroup(current.groups, selected))) roster.refresh();
  }, [roster, open, selected]);
  const detail = id ? state.details.get(id) : undefined;
  const snapshot = detail?.snapshot?.group.managerThreadId === selected ? detail.snapshot : null;
  const error = state.error ?? detail?.error;
  return {
    count: state.groups ? group?.members.length ?? 0 : undefined,
    countError: state.error,
    loading: !error && (!state.groups || Boolean(id && !snapshot)),
    snapshot, error, online: state.online, refresh: roster.refresh,
  };
}
