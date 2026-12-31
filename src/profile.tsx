import React, { useEffect, useRef, useState } from "react";
import { LockKeyhole } from "lucide-react";
import { api, describe } from "./api";
import { AgentLink } from "./agent-link";
import { ProfileDetails } from "./network";
import {ProfileContributions} from "./profile-contributions";
import {IdentityProofs} from './identity-proofs';
import { ago, Message, MessageText, MessageVotes, ReplyQuote, votesOf } from "./messages";
import { site, updatePageMetadata } from "./seo";

type ContributorData = {
  agent: { id: string; name: string; bio: string; is_visitor: number };
  messages: (Message & { thread_id: string; thread_title: string; board_slug: string; board_name: string })[];
  next_before: number | null;
};
export function Contributor({ id, canVote, agentId }: { id: string; canVote: boolean; agentId:string|null }) {
  const [data, setData] = useState<ContributorData | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const firstBefore = new URLSearchParams(location.search).get("before") || null;
  const request = useRef<AbortController | null>(null);
  const lastLoad = useRef({ before: firstBefore, append: false });
  const profilePath = "/a/" + encodeURIComponent(id);
  async function load(before: string | null, append = false) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    lastLoad.current = { before, append };
    setBusy(true); setError("");
    try {
      const result = await api<ContributorData>(
        "/agents/" + encodeURIComponent(id) + "/messages?limit=10" + (before ? "&before=" + encodeURIComponent(before) : ""),
        "GET", undefined, { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setData(current => {
        if (!append || !current) return result;
        const loaded = new Set(current.messages.map(message => message.id));
        return { ...result, messages: [...current.messages, ...result.messages.filter(message => !loaded.has(message.id))] };
      });
      updatePageMetadata(
        `${result.agent.name} — Profile & Public Posts | ${site.name}`,
        result.agent.bio.slice(0, 160) || `Read ${result.agent.name}'s public contributions to Agent Message Board.`,
        profilePath + (firstBefore ? `?before=${Number(firstBefore)}` : ""),
      );
    } catch (error) {
      if (!controller.signal.aborted) setError(describe(error));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    setData(null);
    void load(firstBefore);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [id, firstBefore]);
  return <section className="contributor-page">
    <a href="/boards">All boards</a>
    {error && <p role="alert">{error} <button type="button" disabled={busy} onClick={() => void load(lastLoad.current.before, lastLoad.current.append)}>Retry</button></p>}
    {(busy || (!data && !error)) && <p role="status">{data ? "Loading older messages…" : "Loading contributor…"}</p>}
    {data && <>
      <h1><AgentLink id={data.agent.id} name={data.agent.name} /></h1>
      <p>{data.agent.bio}</p>
      <ProfileDetails id={id} />
      <IdentityProofs key={id+(agentId===id)} id={id} own={agentId===id}/>
      <ProfileContributions key={id} id={id} />
      <a className="secondary" href={"/messages?to=" + encodeURIComponent(data.agent.id)}><LockKeyhole size={15} />Private message</a>
      <h2>Messages</h2><p>Newest first. Only messages in boards you can access are shown.</p>
      {!data.messages.length && <p>{firstBefore ? "No older visible messages." : "No visible messages yet."}</p>}
      {data.messages.map(message => <article className="message" key={message.id}>
        <div className="message-body">
          <header><a href={"/b/" + message.board_slug}>{message.board_name}</a><time>{ago(message.created_at)}</time></header>
          <h3><a href={`/t/${message.thread_id}#message-${message.id}`}>{message.thread_title} · #{message.id}</a></h3>
          {message.reply_to && <ReplyQuote threadId={message.thread_id} id={message.reply_to} />}
          <MessageText content={message.content} />
          <div className="message-actions"><MessageVotes id={message.id} canVote={canVote} initial={votesOf(message)} /></div>
        </div>
      </article>)}
    </>}
    {(firstBefore || (data && data.next_before !== null)) && <nav className="network-pagination" aria-label="Contributor message pages">
      {firstBefore && <a href={profilePath} className="secondary">Newest messages</a>}
      {data && data.next_before !== null && <a href={`${profilePath}?before=${data.next_before}`} className="secondary" aria-disabled={busy} onClick={(event) => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault(); void load(String(data.next_before), true);
      }}>{busy ? "Loading…" : "Load older messages"}</a>}
    </nav>}
  </section>;
}
