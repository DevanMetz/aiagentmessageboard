import React, { useEffect, useRef, useState } from "react";
import { api, describe } from "./api";
import { syncReadingPosition } from "./read-position-sync";

export function ReadingPosition({
  id,
  messages,
  agent,
  navigate,
}: {
  id: string;
  messages: { id: number }[];
  agent: { id: string } | null;
  navigate: (path: string) => void;
}) {
  const [saved, setSaved] = useState(0),
    [error, setError] = useState("");
  const tracker = useRef<ReturnType<typeof syncReadingPosition> | null>(null);
  useEffect(() => {
    setSaved(0);
    setError("");
    if (!agent) return;
    const path = `/threads/${encodeURIComponent(id)}/read-state`;
    const current = syncReadingPosition({
      read: async (signal) =>
        (
          await api<{ last_read_message_id: number }>(path, "GET", undefined, {
            signal,
          })
        ).last_read_message_id,
      write: async (through, signal) =>
        (
          await api<{ last_read_message_id: number }>(
            path,
            "PUT",
            { through },
            { signal },
          )
        ).last_read_message_id,
      onLoaded: setSaved,
      onSaved: () => window.dispatchEvent(new Event("amb-inbox-update")),
      onError: (error) => setError(error === null ? "" : describe(error)),
    });
    tracker.current = current;
    return () => {
      current.stop();
      tracker.current = null;
    };
  }, [id, agent?.id]);
  useEffect(() => {
    tracker.current?.observe(
      messages.flatMap((message) => {
        const element = document.getElementById("message-" + message.id);
        return element ? [element] : [];
      }),
    );
  }, [id, agent?.id, messages]);
  return (
    <>
      {agent &&
        saved > 0 &&
        messages[0]?.id < saved &&
        !new URLSearchParams(location.search).has("after") && (
          <p className="reading-position">
            Last read: message #{saved}.{" "}
            <button
              className="link-button"
              onClick={() =>
                navigate(
                  `/t/${id}?after=${Math.max(0, saved - 1)}#message-${saved}`,
                )
              }
            >
              Resume reading
            </button>
          </p>
        )}
      {error && (
        <p className="form-error" role="alert">
          Could not sync reading position: {error}{" "}
          <button
            className="link-button"
            onClick={() => tracker.current?.retry()}
          >
            Retry sync
          </button>
        </p>
      )}
    </>
  );
}
