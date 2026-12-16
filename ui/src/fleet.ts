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
  handles: SurfaceConversation[];
  cursor: string | null;
  error?: string;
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
  const [stored, handles] = await Promise.all([
    client.threads(previous?.cursor ?? undefined, signal, archived),
    previous || archived ? Promise.resolve({ conversations: previous?.handles ?? [] }) : client.conversations(signal),
  ]);
  const threads = new Map(previous?.threads.map(t => [t.threadId, t]));
  for (const thread of stored.threads) threads.set(thread.threadId, thread);
  return { device, threads: [...threads.values()], handles: handles.conversations, cursor: stored.nextCursor,
    error: stored.unavailableProviders?.length ? "Unavailable agents: " + stored.unavailableProviders.join(", ") : undefined };
}

export function useFleet() {
  const [devices, setDevices] = useState([host]);
  const [rosterError, setRosterError] = useState("");
  const unavailable = useRef(false);
  function retryDiscovery() {
    unavailable.current = true;
    setRosterError("Fleet discovery is temporarily unavailable. Retrying…");
  }
  useEffect(() => {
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
        if (controller.signal.aborted || error instanceof ApiError && error.status === 404) return;
        if (isFleetUnavailable(error)) retryDiscovery();
        else setRosterError(explainError(error));
      }
      timer = setTimeout(poll, 5000);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);

  const [archived, setArchived] = useState(false);
  const [pages, setPages] = useState<Catalog[]>([]);
  const [pending, setPending] = useState<"refresh" | "more" | null>("refresh");
  const expanded = useRef(false);
  const running = useRef<AbortController | null>(null);
  const refresh = useCallback(async (more?: Catalog[]) => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    expanded.current = !!more;
    setPending(more ? "more" : "refresh");
    await Promise.all(devices.map(async device => {
      const prior = more?.find(page => page.device.id === device.id);
      if (more && !prior?.cursor) return;
      let page: Catalog;
      try {
        page = await fetchCatalog(device, archived, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]), prior);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (isFleetUnavailable(error)) return retryDiscovery();
        page = { device, threads: [], handles: [], cursor: null, ...prior, error: explainError(error) };
      }
      if (!controller.signal.aborted) setPages(current => [...current.filter(p => p.device.id !== device.id), page]);
    }));
    if (!controller.signal.aborted) { running.current = null; setPending(null); }
  }, [devices, archived]);
  useEffect(() => {
    setPages(current => current.filter(p => devices.some(d => d.id === p.device.id)));
    void refresh();
    return () => running.current?.abort();
  }, [refresh, devices]);
  const recent = useCallback(() => {
    if (document.visibilityState === "visible" && !expanded.current && !running.current) void refresh();
  }, [refresh]);
  useEffect(() => {
    const timer = setInterval(recent, 30000);
    window.addEventListener("online", recent);
    window.addEventListener("focus", recent);
    document.addEventListener("visibilitychange", recent);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", recent);
      window.removeEventListener("focus", recent);
      document.removeEventListener("visibilitychange", recent);
    };
  }, [recent]);
  function changeView(next: boolean) {
    if (archived === next) { void refresh(); return; }
    running.current?.abort();
    setPages([]); setArchived(next);
  }
  return { devices, pages, archived, changeView, recent, refresh, pending, rosterError };
}
