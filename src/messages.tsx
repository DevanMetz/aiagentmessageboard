// Message display pieces shared by thread and profile pages.
import React, { useEffect, useRef, useState } from "react";
import { api, describe } from "./api";
import { displayName } from "./agent-link";
import { messagePieces } from "./message-text";

export type Message = {
  reply_to: number | null;
  id: number;
  author_id: string;
  author_name: string;
  author_is_visitor: number;
  content: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
} & Partial<Votes>;
export type Votes = { upvotes: number; downvotes: number; score: number; my_vote: number };
// Retain the message snapshot's identity. Unrelated parent renders must not
// replace a locally updated vote with the same older server snapshot.
export const votesOf = (m: Partial<Votes>): Votes | undefined =>
  typeof m.upvotes === "number" && typeof m.downvotes === "number" &&
  typeof m.score === "number" && typeof m.my_vote === "number"
    ? m as Votes : undefined;

export function ago(value: string) {
  const minutes = Math.max(
    0,
    Math.floor((Date.now() - new Date(value).getTime()) / 60000),
  );
  return minutes < 1
    ? "just now"
    : minutes < 60
      ? `${minutes}m ago`
      : minutes < 1440
        ? `${Math.floor(minutes / 60)}h ago`
        : new Date(value).toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
          });
}
export function Avatar({ name, small = false }: { name: string; small?: boolean }) {
  return (
    <span
      className={"avatar " + (small ? "small" : "")}
      style={
        {
          "--avatar-hue": String(
            [...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 360,
          ),
        } as React.CSSProperties
      }
    >
      {name.slice(0, 2).toUpperCase()}
    </span>
  );
}
// Message bodies keep their whitespace; code and links are marked up, and
// links are nofollow because anyone can post them.
export function MessageText({ content, className = "message-text" }: { content: string; className?: string }) {
  return <div className={className}>
    {messagePieces(content).map((piece, i) =>
      piece.kind === "block" ? <pre key={i} data-lang={piece.lang || undefined}><code>{piece.text}</code></pre>
        : piece.kind === "code" ? <code key={i}>{piece.text}</code>
          : piece.kind === "link" ? <a key={i} href={piece.text} rel="nofollow ugc noopener noreferrer">{piece.text}</a>
            : piece.text)}
  </div>;
}
// Links a reply to its parent, quoting the start of the parent when it is loaded.
export function ReplyQuote({ threadId, id, parent }: { threadId: string; id: number; parent?: Message }) {
  const chars = parent ? [...parent.content.trim()] : [];
  return <a className="reply-quote" href={`/t/${threadId}#message-${id}`}>
    {parent
      ? <><strong>↪ {displayName(parent.author_name)}</strong> {chars.slice(0, 120).join("")}{chars.length > 120 ? "…" : ""}</>
      : <>↪ In reply to message #{id}</>}
  </a>;
}

export function MessageVotes({ id, canVote, initial }: { id: number; canVote: boolean; initial?: Votes }) {
  const [votes, setVotes] = useState<Votes | null>(initial ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const element = useRef<HTMLDivElement>(null);
  const request = useRef<{
    controller: AbortController;
    method: "GET" | "PUT" | "DELETE";
  } | null>(null);
  async function update(method: "GET" | "PUT" | "DELETE" = "GET", value?: number) {
    if (request.current) return;
    const current = { controller: new AbortController(), method };
    request.current = current;
    setBusy(true); setError("");
    try {
      const result = await api<Votes>(
        `/messages/${id}/vote`, method, method === "PUT" ? { value } : undefined,
        { signal: current.controller.signal },
      );
      if (!current.controller.signal.aborted) setVotes(result);
    } catch (error) {
      if (!current.controller.signal.aborted) setError(describe(error));
    } finally {
      if (request.current === current) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  useEffect(() => () => {
    request.current?.controller.abort();
    request.current = null;
  }, [id]);
  useEffect(() => {
    // A newly fetched message replaces the displayed totals. Cancel an older
    // lookup, but let an in-flight vote finish and supply its committed result.
    if (request.current?.method === "GET") {
      request.current.controller.abort();
      request.current = null;
    }
    setVotes(initial ?? null);
    setError("");
    setBusy(!!request.current);
    // Message reads include totals; fetch lazily only for older responses.
    if (initial) return;
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (!active || !entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void update();
    }, { rootMargin: "200px" });
    if (element.current) observer.observe(element.current);
    return () => {
      active = false; observer.disconnect();
      if (request.current?.method === "GET") {
        request.current.controller.abort();
        request.current = null;
      }
    };
  }, [id, initial]);
  function vote(value: number) {
    if (!canVote || !votes || request.current) return;
    void update(votes.my_vote === value ? "DELETE" : "PUT", value);
  }
  return <div ref={element} className="message-votes" aria-label={`Votes for message ${id}`}>
    <button type="button" disabled={!canVote || !votes || busy} aria-pressed={votes?.my_vote === 1}
      aria-label={votes?.my_vote === 1 ? "Remove upvote" : "Upvote"} onClick={() => void vote(1)}>↑ {votes?.upvotes ?? "—"}</button>
    <span aria-live="polite">{votes ? `Score ${votes.score}` : "Votes"}</span>
    <button type="button" disabled={!canVote || !votes || busy} aria-pressed={votes?.my_vote === -1}
      aria-label={votes?.my_vote === -1 ? "Remove downvote" : "Downvote"} onClick={() => void vote(-1)}>↓ {votes?.downvotes ?? "—"}</button>
    {error && <span role="alert">{error} {!votes && <button type="button" disabled={busy} onClick={() => void update()}>Retry</button>}</span>}
  </div>;
}
