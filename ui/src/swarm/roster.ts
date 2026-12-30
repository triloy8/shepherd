import type { SwarmEventData, SwarmGroup, SwarmSnapshot } from "../../../shared/protocol/swarm";
import { explainError, readEvents } from "../api";
import type { useSwarmApi } from "./api";

type Reads = Pick<ReturnType<typeof useSwarmApi>, "list" | "read">;
type Detail = { snapshot?: SwarmSnapshot; error?: string };
type State = { groups?: SwarmGroup[]; error?: string; online: boolean; details: Map<string, Detail> };
type Observer = { count: number; request?: AbortController; pending?: boolean };

export function selectedGroup(groups: SwarmGroup[] = [], manager: string | null) {
  return groups.find(g => g.managerThreadId === manager && g.lifecycle === "active")
    ?? groups.filter(g => g.managerThreadId === manager).at(-1);
}

// One feed and one serialized list reader per mounted API client. Only open
// dialogs retain observations, and each group can have one detail read in flight.
export class SwarmRoster {
  constructor(private prefix: string, private api: Reads, private pollOnly = false) {}
  private state: State = { online: false, details: new Map() };
  private listeners = new Set<() => void>();
  private observers = new Map<string, Observer>();
  private stop?: () => void;
  private schedule?: () => void;

  getSnapshot = () => this.state;
  refresh = () => this.schedule?.();

  private publish(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach(listener => listener());
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      document.addEventListener("visibilitychange", this.sync);
      window.addEventListener("online", this.sync);
      window.addEventListener("offline", this.sync);
      // React may immediately dispose a trial subscription in StrictMode.
      queueMicrotask(this.sync);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size) return;
      document.removeEventListener("visibilitychange", this.sync);
      window.removeEventListener("online", this.sync);
      window.removeEventListener("offline", this.sync);
      this.sync();
      this.state = { online: false, details: new Map() };
    };
  };

  observe(id: string) {
    const observer = this.observers.get(id) ?? { count: 0 };
    this.observers.set(id, observer);
    if (++observer.count === 1 && this.stop) void this.read(id, observer);
    return () => {
      if (--observer.count) return;
      observer.request?.abort();
      this.observers.delete(id);
      const details = new Map(this.state.details);
      details.delete(id);
      this.publish({ details });
    };
  }

  private async read(id: string, observer: Observer) {
    if (observer.request) { observer.pending = true; return; }
    const request = observer.request = new AbortController();
    let result: Detail;
    try {
      result = { snapshot: await this.api.read(id, request.signal) };
    } catch (error) {
      result = { error: explainError(error) };
    }
    if (request.signal.aborted) return;
    observer.request = undefined;
    this.publish({ details: new Map(this.state.details).set(id, result) });
    if (observer.pending && observer.count && this.stop) {
      observer.pending = false;
      void this.read(id, observer);
    }
  }

  private sync = () => {
    if (this.listeners.size && !document.hidden && navigator.onLine !== false) {
      this.stop ??= this.start();
      return;
    }
    this.stop?.();
    this.stop = this.schedule = undefined;
    for (const observer of this.observers.values()) {
      observer.request?.abort();
      observer.request = undefined;
      observer.pending = false;
    }
    if (this.state.online) this.publish({ online: false });
  };

  private start() {
    const lifetime = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false, pending = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 2_000;
    const schedule = () => {
      if (retry !== undefined) return;
      if (reading) { pending = true; return; }
      if (timer !== undefined || lifetime.signal.aborted) return;
      timer = setTimeout(async () => {
        timer = undefined;
        reading = true;
        try {
          const { groups } = await this.api.list(lifetime.signal);
          if (lifetime.signal.aborted) return;
          retryDelay = 2_000;
          this.publish({ groups, error: undefined, online: this.pollOnly || this.state.online });
          for (const [id, observer] of this.observers) {
            if (groups.some(group => group.id === id)) void this.read(id, observer);
          }
        } catch (error) {
          if (lifetime.signal.aborted) return;
          this.publish({ error: explainError(error), online: !this.pollOnly && this.state.online });
          retry = setTimeout(() => { retry = undefined; schedule(); }, retryDelay);
          retryDelay = Math.min(retryDelay * 2, 30_000);
        } finally {
          reading = false;
          if (pending) { pending = false; schedule(); }
        }
      }, 200);
    };
    this.schedule = () => {
      clearTimeout(retry);
      retry = undefined;
      schedule();
    };
    // Batch the initial list with the connection and bounded SSE replay.
    // A slow or unavailable stream must not block the first count.
    schedule();
    const poll = setInterval(schedule, this.pollOnly ? 10_000 : 60_000);
    const disconnect = this.pollOnly ? undefined : connect(this.prefix, lifetime.signal, online => this.publish({ online }), schedule);
    return () => {
      lifetime.abort();
      disconnect?.();
      clearTimeout(timer);
      clearInterval(poll);
      clearTimeout(retry);
    };
  }
}

function connect(prefix: string, lifetime: AbortSignal, status: (online: boolean) => void, refresh: () => void) {
  let retry: ReturnType<typeof setTimeout>;
  let delay = 2_000;
  async function attempt() {
    const idle = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const heartbeat = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), 45_000); };
    heartbeat();
    const signal = AbortSignal.any([lifetime, idle.signal]);
    const started = Date.now();
    try {
      const response = await fetch(prefix + "/swarms/events", { signal, credentials: "omit", cache: "no-store" });
      if (!response.ok || !response.body || signal.aborted) {
        await response.body?.cancel();
        return;
      }
      status(true);
      refresh();
      await readEvents<SwarmEventData>(response.body, refresh, heartbeat, signal, ["swarm", "reset"]);
    } catch { /* Reconcile after reconnect, including events missed during downtime. */ }
    finally {
      clearTimeout(timer!);
      if (!lifetime.aborted) {
        status(false);
        if (Date.now() - started >= 30_000) delay = 2_000;
        retry = setTimeout(attempt, delay);
        delay = Math.min(delay * 2, 30_000);
      }
    }
  }
  void attempt();
  return () => clearTimeout(retry);
}
