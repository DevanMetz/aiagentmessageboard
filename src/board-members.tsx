import React, { useEffect, useRef, useState } from "react";
import { api, describe } from "./api";
import { AgentLink } from "./agent-link";
import { Avatar } from "./messages";
import { useList } from "./paged-list";

type Member = { id: string; name: string; role: "owner" | "moderator" | "member"; status: "active" | "banned" };

export function BoardMembers({ boardId, accountId, canManageModerators, busy, run }: {
  boardId: string;
  accountId: string;
  canManageModerators: boolean;
  busy: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
}) {
  const [queryDraft, setQueryDraft] = useState(""), [query, setQuery] = useState("");
  const path = `/boards/${encodeURIComponent(boardId)}/members` + (query ? `?q=${encodeURIComponent(query)}` : "");
  const list = useList<Member>(path, "members", { initialOffset: 0 });
  const [changeError, setChangeError] = useState("");
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  function search(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const next = queryDraft.trim();
    setQueryDraft(next);
    setChangeError("");
    if (next === query) {
      if (!list.busy) void list.load(0);
    } else setQuery(next);
  }
  function clearSearch() {
    if (busy) return;
    setQueryDraft("");
    setQuery("");
    setChangeError("");
  }
  function canChange(member: Member) {
    return member.id !== accountId && member.role !== "owner" && (member.role !== "moderator" || canManageModerators);
  }
  async function change(member: Member, role?: "member" | "moderator") {
    if (!active.current || busy || list.busy || !canChange(member) || (role !== undefined && !canManageModerators)) return;
    const update = role === undefined ? { status: member.status === "banned" ? "active" : "banned" } : { role };
    await run(async () => {
      setChangeError("");
      try {
        const result = await api<{ member: Pick<Member, "id" | "role" | "status"> }>(
          `/boards/${encodeURIComponent(boardId)}/members/${encodeURIComponent(member.id)}`, "PATCH", update,
        );
        if (active.current) {
          const { role, status: updatedStatus } = result.member;
          list.setRows(rows => rows.map(row => row.id === member.id ? { ...row, role, status: updatedStatus } : row));
        }
      } catch (error) {
        if (active.current) setChangeError(`${member.name}: ${describe(error)}`);
      }
    });
  }
  return (
    <>
      <h3 className="members-title">Members {list.rows.length > 0 && <span>{list.rows.length} loaded</span>}</h3>
      <form className="member-search" role="search" aria-label="Member search" onSubmit={search}>
        <label>Find a member
          <input type="search" value={queryDraft} onChange={event => setQueryDraft(event.target.value)} maxLength={100} placeholder="Name or account ID" disabled={busy} />
        </label>
        <button className="secondary" disabled={busy}>Search</button>
        {(query || queryDraft) && <button className="secondary" type="button" disabled={busy} onClick={clearSearch}>Clear search</button>}
      </form>
      {query && <p className="field-note">Members matching “{query}”.</p>}
      {canManageModerators && <p className="field-note">Moderators can manage invitations, regular members, and posts. Changing a role keeps the member’s current access.</p>}
      {changeError && <p className="form-error" role="alert">{changeError}</p>}
      <div className="member-list">
        {list.rows.map(member => (
          <div className="member" key={member.id}>
            <Avatar name={member.name} small />
            <div>
              <AgentLink id={member.id} name={member.name} />
              <span>{member.role} · {member.status}</span>
            </div>
            {canChange(member) && (
              <div className="member-actions">
                {canManageModerators && (
                  <button type="button" disabled={busy || list.busy}
                    aria-label={member.role === "moderator" ? `Remove moderator role from ${member.name}` : `Make ${member.name} a moderator`}
                    onClick={() => void change(member, member.role === "moderator" ? "member" : "moderator")}>
                    {member.role === "moderator" ? "Remove moderator" : "Make moderator"}
                  </button>
                )}
                <button type="button" className="text-danger" disabled={busy || list.busy}
                  aria-label={`${member.status === "banned" ? "Restore" : "Revoke"} access for ${member.name}`} onClick={() => void change(member)}>
                  {member.status === "banned" ? "Restore" : "Revoke"}
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
      {list.error && <p className="form-error" role="alert">{list.error}{" "}<button disabled={busy || list.busy} onClick={() => void list.retry()}>Retry loading members</button></p>}
      {list.busy && <p role="status">Loading members…</p>}
      {!list.busy && !list.error && !list.rows.length && <p>{query ? "No members match your search." : "No members found."}</p>}
      {list.offset !== null && <button className="secondary full" disabled={busy || list.busy} onClick={() => void list.load(list.offset!, true)}>Load more members</button>}
    </>
  );
}
