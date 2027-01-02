import type { ListedConversation, WebConversationsResponse, WebThreadsResponse } from "../../shared/protocol/web";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SurfaceConversation } from "../../shared/protocol/conversation";
import type { StoredThreadSummary } from "../../shared/protocol/requests";
import { api, apiFor, ApiError, explainError, isFleetUnavailable } from "./api";
import { prefixFor, threadKey } from "./device";

export type Device = { id: string; name: string };
export const host: Device = { id: "", name: "This host" };
export type Catalog = {
  device: Device;
  threads: StoredThreadSummary[];
  handles: ListedConversation[];
  detached?: WebConversationsResponse["detached"];
  previews?: WebThreadsResponse["previews"];
  offline?: boolean;
  cursor: string | null;
  error?: string;
  unavailableProviders?: string[];
};

export function fleetDevices(hostName: string | undefined, devices: Device[]): Device[] {
  const local = hostName ? { ...host, name: hostName } : host;
  const nodes = devices.filter(d => d.id && prefixFor(d.id)).sort((a, b) => a.id.localeCompare(b.id));
  return [local, ...nodes];
}

export function rowsFor(pages: Catalog[]) {
  const handles = new Map(pages.flatMap(({ device, handles }) =>
    handles.map(handle => [threadKey(device.id, handle.threadId), handle] as const)));
  const rows = pages.flatMap(({ device, threads }) => threads.map(thread => {
    const key = threadKey(device.id, thread.threadId);
    return { key, device, thread, handle: handles.get(key) };
  }));
  const time = (item: StoredThreadSummary) => item.updatedAt ?? item.createdAt ?? 0;
  return rows.sort((a, b) => time(b.thread) - time(a.thread));
}

export async function fetchCatalog(device: Device, archived: boolean, signal: AbortSignal, previous?: Catalog): Promise<Catalog> {
  const client = apiFor(device.id);
  const threads = new Map(previous?.threads.map(t => [t.threadId, t]));
  const seen = new Set<string | undefined>();
  // Older hosts can return filtered pages with a cursor but no new rows.
  async function loadThreads() {
    let cursor = previous?.cursor ?? undefined;
    do {
      if (seen.has(cursor)) throw new Error("Repeated conversation cursor");
      seen.add(cursor);
      const page = await client.threads(cursor, signal, archived);
      for (const thread of page.threads) threads.set(thread.threadId, thread);
      if (!page.nextCursor || threads.size > (previous?.threads.length ?? 0) || page.unavailableProviders?.length) return page;
      cursor = page.nextCursor;
    } while (true);
  }
  const [stored, handles] = await Promise.all([
    loadThreads(),
    previous || archived ? Promise.resolve<WebConversationsResponse>({ conversations: previous?.handles ?? [], detached: previous?.detached }) : client.conversations(signal),
  ]);
  return { device, threads: [...threads.values()], handles: handles.conversations ?? [], cursor: stored.nextCursor,
    detached: handles.detached, previews: archived ? [...previous?.previews ?? [], ...stored.previews ?? []] : undefined,
    unavailableProviders: stored.unavailableProviders,
    error: stored.unavailableProviders?.length ? "Unavailable agents: " + stored.unavailableProviders.join(", ") : undefined };
}

export function catalogFailure(device: Device, previous: Catalog | undefined, error: unknown): Catalog {
  const transient = !(error instanceof ApiError) || error.status >= 500 || error.status === 408 || error.status === 429;
  const cached = transient && previous?.device.id === device.id ? previous : undefined;
  return { threads: [], handles: [], cursor: null, ...cached, device, offline: transient,
    error: explainError(error) + (cached?.threads.length || cached?.handles.length ? " Showing previous results." : "") };
}

export function retainUnavailable(page: Catalog, previous?: Catalog): Catalog {
  const unavailable = page.unavailableProviders;
  if (!unavailable?.length || previous?.device.id !== page.device.id) return page;
  const ids = new Set(page.threads.map(thread => thread.threadId));
  const cached = previous.threads.filter(thread => unavailable.includes(thread.provider) && !ids.has(thread.threadId));
  return cached.length ? { ...page, threads: [...page.threads, ...cached], error: page.error + ". Showing previous results for these agents." } : page;
}

function canPoll() {
  return document.visibilityState === "visible" && navigator.onLine;
}

// Each visible, online stretch owns its timers and requests.
export function whileAvailable(start: () => () => void) {
  let stop: (() => void) | undefined;
  function sync() {
    if (canPoll()) stop ??= start();
    else { stop?.(); stop = undefined; }
  }
  window.addEventListener("online", sync);
  window.addEventListener("offline", sync);
  document.addEventListener("visibilitychange", sync);
  sync();
  return () => {
    stop?.();
    window.removeEventListener("online", sync);
    window.removeEventListener("offline", sync);
    document.removeEventListener("visibilitychange", sync);
  };
}

export function useFleet() {
  const [retry, setRetry] = useState(0);
  const [devices, setDevices] = useState([host]);
  const [rosterError, setRosterError] = useState("");
  const unavailable = useRef(false);
  function retryDiscovery() {
    unavailable.current = true;
    setRosterError("Fleet discovery is temporarily unavailable. Retrying…");
  }
  useEffect(() => {
    let unsupported = false;
    return whileAvailable(() => {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout>;
      async function poll() {
        try {
          const { hostName, devices } = await api.request<{ hostName?: string; devices: Device[] }>("/fleet", "GET", undefined,
            AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
          const next = fleetDevices(hostName, devices);
          if (controller.signal.aborted) return;
          // Retry catalog reads even if the same devices return.
          const recovered = unavailable.current;
          unavailable.current = false;
          setDevices(old => !recovered && JSON.stringify(old) === JSON.stringify(next) ? old : next);
          setRosterError("");
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof ApiError && error.status === 404) {
            unsupported = true;
            setDevices(old => old.length === 1 && old[0] === host ? old : [host]);
            setRosterError("");
            return;
          }
          if (isFleetUnavailable(error)) retryDiscovery();
          else if (!(error instanceof ApiError) || error.status >= 500) {
            unavailable.current = true;
            setRosterError("Reconnecting to Shepherd…");
          } else setRosterError(explainError(error));
        }
        timer = setTimeout(poll, 5000);
      }
      if (!unsupported) void poll();
      return () => { controller.abort(); clearTimeout(timer); };
    });
  }, [retry]);

  const [archived, setArchived] = useState(false);
  const [livePages, setLivePages] = useState<Catalog[]>([]);
  const [archives, setArchives] = useState<Catalog[]>([]);
  const pages = archived ? archives : livePages;
  const setPages = archived ? setArchives : setLivePages;
  const [pending, setPending] = useState<"refresh" | "more" | null>("refresh");
  const expanded = useRef({ live: false, archive: false });
  const view = archived ? "archive" : "live";
  const version = useRef(0);
  const previousRoster = useRef(devices);
  const running = useRef<AbortController | null>(null);
  const currentRefresh = useRef<((more?: Catalog[]) => Promise<void>) | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  const retryFleet = () => { unavailable.current = true; setRetry(n => n + 1); };
  // Poll the inexpensive runtime projection even after a history page was expanded.
  // Never replace a newer catalog, resurrect a detached handle or mix device identities.
  useEffect(() => whileAvailable(() => {
    const controller = new AbortController();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    async function read(device: Device) {
      const current = version.current;
      let delay = 4000;
      try {
        const data = await apiFor(device.id).conversations(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
        if (!Array.isArray(data.conversations)) throw new Error("Missing conversation list");
        if (controller.signal.aborted || current !== version.current || running.current) return;
        setLivePages(list => list.map(page => {
          if (page.device.id !== device.id) return page;
          if (!page.offline && JSON.stringify([page.handles, page.detached]) === JSON.stringify([data.conversations, data.detached])) return page;
          return { ...page, handles: data.conversations, detached: data.detached, offline: false };
        }));
      } catch (error) {
        if (controller.signal.aborted || current !== version.current || running.current) return;
        if (isFleetUnavailable(error)) retryDiscovery();
        delay = 10000;
        setLivePages(list => list.map(page => page.device.id === device.id ? { ...page, offline: true } : page));
      } finally {
        if (!controller.signal.aborted) timers.set(device.id, setTimeout(() => read(device), delay));
      }
    }
    for (const device of devices) timers.set(device.id, setTimeout(() => read(device), 4000));
    return () => { controller.abort(); for (const id of timers.values()) clearTimeout(id); };
  }), [devices]);
  const refresh = useCallback(async (more?: Catalog[]) => {
    // Completed actions can still hold a callback from a previous view or roster.
    if (currentRefresh.current !== refresh || !canPoll()) return;
    running.current?.abort();
    const controller = new AbortController();
    version.current++;
    running.current = controller;
    expanded.current[view] = !!more;
    setPending(more ? "more" : "refresh");
    await Promise.all(devices.map(async device => {
      const prior = more?.find(page => page.device.id === device.id);
      if (more && !prior?.cursor) return;
      function updatePage(resolve: (previous?: Catalog) => Catalog) {
        if (controller.signal.aborted) return;
        setPages(current => {
          const previous = current.find(p => p.device.id === device.id);
          return [...current.filter(p => p.device.id !== device.id), resolve(previous)];
        });
      }
      try {
        const page = await fetchCatalog(device, archived, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]), prior);
        updatePage(previous => retainUnavailable(page, previous));
      } catch (error) {
        if (controller.signal.aborted) return;
        if (isFleetUnavailable(error)) return retryDiscovery();
        updatePage(previous => catalogFailure(device, previous, error));
      }
    }));
    if (!controller.signal.aborted) { running.current = null; setPending(null); }
  }, [devices, archived]);
  const recent = useCallback(() => {
    if (!expanded.current[view] && !running.current) void refresh();
  }, [refresh]);
  useEffect(() => {
    if (previousRoster.current !== devices) {
      previousRoster.current = devices;
      expanded.current = { live: false, archive: false };
    }
    if (!canPoll()) setPending(null);
    const connected = (p: Catalog) => devices.some(d => d.id === p.device.id);
    setLivePages(current => current.filter(connected));
    setArchives(current => current.filter(connected));
    return whileAvailable(() => {
      currentRefresh.current = refresh;
      if (expanded.current[view]) {
        // Keep loaded pages and their scroll anchor across view changes.
        setPending(null);
      } else recent();
      const timer = setInterval(recent, 30000);
      window.addEventListener("focus", recent);
      return () => {
        currentRefresh.current = null;
        running.current?.abort();
        running.current = null;
        setPending(null);
        clearInterval(timer);
        window.removeEventListener("focus", recent);
      };
    });
  }, [recent, refresh, devices]);
  // Attaching a stored thread changes its handle, not the catalog or its cursor.
  function attached(deviceId: string, handle: SurfaceConversation) {
    version.current++;
    setLivePages(current => current.map(page => {
      if (page.device.id !== deviceId || !page.threads.some(t => !t.archived && t.threadId === handle.threadId)) return page;
      return { ...page, handles: [...page.handles.filter(h => h.threadId !== handle.threadId), handle] };
    }));
  }
  function changeView(next: boolean) {
    if (archived === next) { void refresh(); return; }
    running.current?.abort();
    running.current = null;
    setArchived(next);
  }
  function invalidateHistory() {
    expanded.current = { archive: false, live: false };
  }
  return { devices, pages, livePages, archives, retryFleet, online, invalidateHistory, archived, changeView, recent, refresh, attached, pending, rosterError };
}
