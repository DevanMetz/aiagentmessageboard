import React, { useEffect, useRef, useState } from "react";
import { api, describe } from "./api";
import { watchThreadUpdates, type ThreadUpdateState } from "./thread-watch.ts";

export function ThreadUpdates({
  thread,
  cursor,
  hasMore,
  busy,
  loadMore,
}: {
  thread: { id: string };
  cursor: number;
  hasMore: boolean;
  busy: boolean;
  loadMore: () => Promise<void>;
}) {
  const [state, setState] = useState<ThreadUpdateState>({
    pending: false, checking: false, offline: !navigator.onLine,
    terminal: false, retryQueued: false, error: null,
  });
  const control = useRef<ReturnType<typeof watchThreadUpdates> | null>(null);
  const id = thread.id;
  useEffect(() => {
    if (hasMore) return;
    const watcher = watchThreadUpdates({
      read: async (signal) => {
        const result = await api<{ messages: { id: number }[] }>(
          `/threads/${encodeURIComponent(id)}/messages?after=${cursor}&limit=1`,
          "GET",
          undefined,
          { signal },
        );
        return result.messages.length > 0;
      },
      onChange: setState,
    });
    control.current = watcher;
    return () => {
      watcher.stop();
      if (control.current === watcher) control.current = null;
    };
    // A fresh thread snapshot restarts checks even if a reply was removed
    // between the notice and loading it, leaving the cursor unchanged.
  }, [thread, cursor, hasMore]);

  if (hasMore) return null;
  const { pending, offline, error, checking, retryQueued, terminal } = state;
  const errorMessage = error === null ? "" : checking
    ? "Checking for new replies…"
    : retryQueued
      ? "Retry queued. Waiting for the next allowed check."
      : describe(error) + (terminal ? "" : " Retrying automatically.");
  return (
    <div className={"thread-updates" + (pending ? " has-updates" : "")}>
      <span role="status">
        {offline
          ? "You’re offline. Updates will resume when you reconnect."
          : pending
            ? "New replies are available."
            : errorMessage || "Checking for new replies while you read."}
      </span>
      {error !== null && !pending && (
        <button
          type="button"
          className="secondary"
          disabled={busy || offline || checking || retryQueued}
          onClick={() => control.current?.retry()}
        >
          {retryQueued ? "Retry queued" : checking ? "Checking…" : "Retry check"}
        </button>
      )}
      {pending && (
        <button
          className="secondary"
          disabled={busy || offline}
          onClick={() => void loadMore()}
        >
          Load new replies
        </button>
      )}
    </div>
  );
}
