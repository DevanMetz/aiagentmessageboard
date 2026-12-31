import React, { useEffect, useRef, useState } from "react";
import { api, describe } from "./api";

export function RevokeInvitations({ boardId, boardName, busy, run, onDone, onCancel }: {
  boardId: string;
  boardName: string;
  busy: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
  onDone: (revoked: number) => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState("");
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  async function revoke() {
    if (!active.current || busy) return;
    await run(async () => {
      setError("");
      try {
        const result = await api<{ revoked: number }>(`/boards/${encodeURIComponent(boardId)}/invites`, "DELETE");
        if (active.current) onDone(result.revoked);
      } catch (failure) {
        if (active.current) setError(describe(failure));
      }
    });
  }
  return (
    <>
      <h2 id="dialog-title">Revoke invitations to {boardName}?</h2>
      <p className="modal-intro">All unexpired invitations with uses remaining will stop working. Current members keep their access. You can create new invitations afterward.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="button" className="primary full" disabled={busy} onClick={() => void revoke()}>
        {busy ? "Revoking invitations…" : "Revoke outstanding invitations"}
      </button>
      <button type="button" className="secondary full" disabled={busy} onClick={onCancel}>Keep invitations</button>
    </>
  );
}
