export const delay = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
  const timer = setTimeout(finish, ms);
  signal.addEventListener("abort", finish, { once: true });
  if (signal.aborted) finish();
});

// Polls and visibility changes can join a read. Writes and stream events need
// one snapshot started after the last change, including for awaiting callers.
export function snapshotRefresh(
  signal: AbortSignal,
  read: (signal: AbortSignal) => Promise<"success" | "failure" | "conflict">,
  wait = delay,
) {
  let running: Promise<boolean> | undefined;
  let active: AbortController | undefined;
  let dirty = false;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  function cancelTimer() {
    clearTimeout(scheduled);
    scheduled = undefined;
  }
  signal.addEventListener("abort", cancelTimer, { once: true });
  async function drain() {
    let conflicts = 0;
    try {
      while (!signal.aborted) {
        dirty = false;
        active = new AbortController();
        const attempt = AbortSignal.any([signal, active.signal]);
        const result = await read(attempt);
        if (result === "conflict") {
          if (conflicts >= 3) return false;
          await wait(200 * 2 ** conflicts++, attempt);
        } else if (!dirty) return result === "success";
      }
      return false;
    } finally { running = undefined; active = undefined; }
  }
  function refresh(fresh = true): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    cancelTimer();
    if (running) {
      if (fresh) dirty = true;
      return running;
    }
    return running = drain();
  }
  function soon() {
    if (signal.aborted) return;
    if (running) { dirty = true; return; }
    if (scheduled === undefined) scheduled = setTimeout(refresh, 150);
  }
  function replace() {
    active?.abort();
    return refresh();
  }
  return { refresh, soon, replace };
}
