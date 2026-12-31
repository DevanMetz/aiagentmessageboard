import { scheduleAt } from "./deadline.ts";

// Keep one tracker alive as message pages arrive, so acknowledging old messages
// never schedules another write. Only foreground, online tabs start requests.
export function syncReadingPosition({
  read,
  write,
  onLoaded,
  onSaved,
  onError,
}: {
  read: (signal: AbortSignal) => Promise<number>;
  write: (through: number, signal: AbortSignal) => Promise<number>;
  onLoaded: (position: number) => void;
  onSaved: () => void;
  onError: (error: unknown | null) => void;
}) {
  let acknowledged: number | null = null;
  let highest = 0,
    busy = false,
    active = true,
    terminal = false;
  let retryAt = 0,
    serverRetryAt = 0,
    backoff = 30000;
  let cancelTimer: (() => void) | undefined;
  let controller: AbortController | undefined;
  const targets = new Set<Element>(),
    visible = new Set<Element>();
  const available = () =>
    navigator.onLine && document.visibilityState !== "hidden";

  function schedule() {
    cancelTimer?.();
    if (!active || busy || terminal || !available()) return;
    if (acknowledged !== null && highest <= acknowledged) return;
    cancelTimer = scheduleAt(
      Math.max(Date.now() + (acknowledged === null ? 0 : 1000), retryAt),
      save,
    );
  }
  async function save() {
    if (!active || busy || terminal || !available()) return;
    busy = true;
    controller = new AbortController();
    const timeout = setTimeout(() => controller?.abort(), 15000);
    try {
      if (acknowledged === null) {
        const position = await read(controller.signal);
        if (!active) return;
        acknowledged = position;
        onLoaded(position);
      } else {
        const through = highest;
        const position = await write(through, controller.signal);
        if (!active) return;
        acknowledged = Math.max(acknowledged, through, position);
        onSaved();
      }
      retryAt = 0;
      serverRetryAt = 0;
      backoff = 30000;
      onError(null);
    } catch (error) {
      if (!active) return;
      const failure = error as { status?: number; retryAfter?: number };
      terminal = [401, 403, 404].includes(failure.status || 0);
      serverRetryAt = Date.now() + (failure.retryAfter || 0) * 1000;
      retryAt = Math.max(Date.now() + backoff, serverRetryAt);
      backoff = Math.min(backoff * 2, 300000);
      onError(error);
    } finally {
      clearTimeout(timeout);
      busy = false;
      schedule();
    }
  }
  function resume() {
    if (available()) {
      for (const element of visible) {
        const id = Number(element.id.slice("message-".length));
        if (Number.isSafeInteger(id) && id > 0) highest = Math.max(highest, id);
      }
    }
    schedule();
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!targets.has(entry.target)) continue;
        if (entry.isIntersecting) visible.add(entry.target);
        else visible.delete(entry.target);
      }
      resume();
    },
    { threshold: 0.1 },
  );
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  window.addEventListener("offline", resume);
  schedule();

  return {
    observe(elements: Element[]) {
      const current = new Set(elements);
      for (const element of targets) {
        if (!current.has(element)) {
          observer.unobserve(element);
          targets.delete(element);
          visible.delete(element);
        }
      }
      for (const element of current) {
        if (!targets.has(element)) {
          targets.add(element);
          observer.observe(element);
        }
      }
    },
    retry() {
      terminal = false;
      retryAt = serverRetryAt;
      resume();
    },
    stop() {
      active = false;
      cancelTimer?.();
      controller?.abort();
      observer.disconnect();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", resume);
    },
  };
}
