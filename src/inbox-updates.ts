import { scheduleAt } from "./deadline.ts";

export type InboxSummary = {
  unread_count: number;
  latest_message_id: number;
  read_through: number;
};
export type InboxUpdate = { summary: InboxSummary; startedAt: number };

// One account-scoped watcher supplies the badge and arrival notice. It ignores
// responses started before a local read/follow change and never overlaps reads.
export function watchInboxUpdates({
  read,
  onUpdate,
}: {
  read: (signal: AbortSignal) => Promise<InboxSummary>;
  onUpdate: (update: InboxUpdate | null) => void;
}) {
  let active = true,
    checking = false,
    terminal = false,
    revision = 0;
  let nextCheck = Date.now(),
    retryAt = 0,
    backoff = 30000;
  let cancelTimer: (() => void) | undefined,
    timeout: ReturnType<typeof setTimeout> | undefined,
    controller: AbortController | undefined;
  const available = () =>
    navigator.onLine && document.visibilityState !== "hidden";

  function schedule() {
    cancelTimer?.();
    if (!active || checking || terminal || !available()) return;
    cancelTimer = scheduleAt(Math.max(nextCheck, retryAt), check);
  }
  async function check() {
    if (!active || checking || terminal || !available()) return;
    checking = true;
    const current = revision,
      startedAt = Date.now(),
      request = new AbortController();
    controller = request;
    timeout = setTimeout(() => request.abort(), 15000);
    try {
      const summary = await read(request.signal);
      if (!active) return;
      if (request.signal.aborted) throw new Error("Inbox check timed out.");
      if (current === revision) onUpdate({ summary, startedAt });
      retryAt = 0;
      backoff = 30000;
      if (current === revision) nextCheck = Date.now() + 30000;
    } catch (error) {
      if (!active) return;
      const failure = error as { status?: number; retryAfter?: number };
      terminal =
        current === revision && [401, 403, 404].includes(failure.status || 0);
      if (terminal) onUpdate(null);
      retryAt =
        Date.now() + Math.max(backoff, (failure.retryAfter || 0) * 1000);
      nextCheck = retryAt;
      backoff = Math.min(backoff * 2, 300000);
    } finally {
      clearTimeout(timeout);
      controller = undefined;
      checking = false;
      schedule();
    }
  }
  function changed() {
    revision++;
    // These events follow successful local operations. They can also recover
    // an access failure after the account has reconnected.
    terminal = false;
    nextCheck = Date.now() + 250;
    schedule();
  }
  document.addEventListener("visibilitychange", schedule);
  window.addEventListener("online", schedule);
  window.addEventListener("offline", schedule);
  window.addEventListener("amb-inbox-update", changed);
  schedule();

  return {
    stop() {
      active = false;
      cancelTimer?.();
      clearTimeout(timeout);
      controller?.abort();
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("online", schedule);
      window.removeEventListener("offline", schedule);
      window.removeEventListener("amb-inbox-update", changed);
    },
  };
}
