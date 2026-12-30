import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { apiFor, useApi } from "../api";
import type { Team } from "./team";
import type { ConversationRow } from "../catalog";
import { threadKey } from "../device";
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

// Resolve only the default label. Never resume or rename a manager to display its title.
export function useTeamTitles(teams: Team[], rows: ConversationRow[]) {
  const [extra, setExtra] = useState(new Map<string, string>());
  const known = new Map(rows.filter(r => (r.thread || r.handle?.name) && r.title !== "Team").map(r => [r.key, r.title]));
  const missing = new Map<string, string[]>();
  const named = teams.map(team => {
    const { group, source } = team;
    if (group.name !== "Team") return team;
    const device = source.device.id;
    const key = threadKey(device, group.managerThreadId);
    const liveName = source.state.details.get(group.id)?.snapshot?.manager.conversation?.name;
    const title = known.get(key) || (liveName !== "Team" && liveName);
    if (!title) {
      if (!missing.has(device)) missing.set(device, []);
      missing.get(device)!.push(group.managerThreadId);
    }
    return { ...team, title: title || extra.get(key) || `${group.project} · ${group.id.slice(-6)}` };
  });
  // A roster update need not trigger another lookup when the same managers are missing.
  const signature = JSON.stringify([...missing]);
  useEffect(() => {
    const abort = new AbortController();
    async function lookup(device: string, ids: string[]) {
      const client = apiFor(device);
      const wanted = new Set(ids);
      // Bound the work for missing/deleted threads. Loaded history always takes precedence.
      for (const archived of [false, true]) {
        let cursor: string | undefined;
        for (let i = 0; i < 3 && wanted.size && !abort.signal.aborted; i++) {
          const page = await client.threads(cursor, abort.signal, archived, 100).catch(() => null);
          if (!page || abort.signal.aborted) break;
          const found = new Map<string, string>();
          for (const thread of page.threads) {
            if (!wanted.delete(thread.threadId)) continue;
            const title = (thread.name !== "Team" && thread.name) || thread.preview?.trim().slice(0, 70);
            if (title) found.set(threadKey(device, thread.threadId), title);
          }
          if (found.size) setExtra(previous => new Map([...previous, ...found]));
          if (!page.nextCursor || cursor === page.nextCursor) break;
          cursor = page.nextCursor;
        }
      }
    }
    for (const [device, ids] of JSON.parse(signature) as [string, string[]][]) void lookup(device, ids);
    return () => abort.abort();
  }, [signature]);
  return named;
}
