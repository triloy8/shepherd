// One transport per key, with independent cancellation for each consumer.
// Never cache a settled response. A mutation invalidates even a pending read.
export function sharedRead<T>(load: (id: string, signal: AbortSignal) => Promise<T>) {
  type Entry = { controller: AbortController; result: Promise<T>; readers: number };
  const pending = new Map<string, Entry>();
  const listeners = new Map<string, Set<(value: T | null) => void>>();
  function observe(id: string, listener: (value: T | null) => void) {
    const group = listeners.get(id) ?? new Set();
    listeners.set(id, group);
    group.add(listener);
    return () => {
      group.delete(listener);
      if (!group.size) listeners.delete(id);
    };
  }
  function invalidate(id: string) {
    const entry = pending.get(id);
    pending.delete(id);
    entry?.controller.abort();
  }
  function read(id: string, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    let entry = pending.get(id);
    if (!entry) {
      const controller = new AbortController();
      const finish = (value: T | null) => {
        controller.signal.throwIfAborted();
        pending.delete(id);
        listeners.get(id)?.forEach(listener => listener(value));
      };
      const result = load(id, controller.signal).then(value => {
        finish(value);
        return value;
      }, error => {
        finish(null);
        throw error;
      });
      entry = { controller, result, readers: 0 };
      pending.set(id, entry);
    }
    const active = entry;
    active.readers++;
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        if (!--active.readers && pending.get(id) === active) invalidate(id);
        reject(signal?.reason);
      };
      signal?.addEventListener("abort", abort, { once: true });
      active.result.then(resolve, reject).finally(() => signal?.removeEventListener("abort", abort));
    });
  }
  return { read, invalidate, observe };
}
