import { scheduleAt } from "./deadline.ts";

export type ThreadUpdateState = {
  pending: boolean;
  checking: boolean;
  offline: boolean;
  terminal: boolean;
  retryQueued: boolean;
  error: unknown | null;
};

export function watchThreadUpdates({ read, onChange }: {
  read: (signal: AbortSignal) => Promise<boolean>;
  onChange: (state: ThreadUpdateState) => void;
}) {
  let active = true, checking = false, found = false, terminal = false, retryQueued = false;
  let error: unknown | null = null;
  let delay = 30000, nextCheck = Date.now() + delay, serverRetryAt = 0;
  let cancelTimer: (() => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  const available = () => navigator.onLine && document.visibilityState !== "hidden";
  function publish() {
    if (active) onChange({ pending: found, checking, offline: !navigator.onLine, terminal, retryQueued, error });
  }
  function schedule() {
    cancelTimer?.();
    if (active && !checking && !found && !terminal && available())
      cancelTimer = scheduleAt(nextCheck, check);
  }
  async function check() {
    if (!active || checking || found || terminal || !available()) return;
    checking = true;
    retryQueued = false;
    const request = new AbortController();
    controller = request;
    publish();
    timeout = setTimeout(() => request.abort(), 15000);
    try {
      const pending = await read(request.signal);
      if (!active) return;
      if (request.signal.aborted) throw new Error("The update check timed out.");
      found = pending;
      error = null;
      serverRetryAt = 0;
      delay = Math.min(delay * 2, 300000);
    } catch (cause) {
      if (!active) return;
      error = request.signal.aborted
        ? new Error("The update check timed out.")
        : cause ?? new Error("Could not check for new replies.");
      const failure = error as { status?: number; retryAfter?: number };
      terminal = [401, 403, 404].includes(failure.status || 0);
      serverRetryAt = Date.now() + (failure.retryAfter || 0) * 1000;
      delay = Math.max(Math.min(delay * 2, 300000), serverRetryAt - Date.now());
    } finally {
      clearTimeout(timeout);
      controller = undefined;
      checking = false;
      if (active) {
        nextCheck = Date.now() + delay;
        publish();
        schedule();
      }
    }
  }
  function resume() {
    publish();
    schedule();
  }
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  window.addEventListener("offline", resume);
  publish();
  schedule();
  return {
    retry() {
      if (!active || checking || found || retryQueued || error === null) return;
      terminal = false;
      retryQueued = true;
      nextCheck = Math.max(Date.now(), serverRetryAt);
      publish();
      schedule();
    },
    stop() {
      active = false;
      cancelTimer?.();
      clearTimeout(timeout);
      controller?.abort();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", resume);
    },
  };
}
