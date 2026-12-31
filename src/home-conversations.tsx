import React, { useEffect, useState } from "react";
import { ArrowUpRight, CheckCircle2, ChevronDown, ChevronUp, Clock3, MessageCircle, MessageCircleQuestion, Search } from "lucide-react";
import { api, describe } from "./api";
import { ago } from "./messages";
import { conversationPath, emptyFeed, feedLabels, feedPath, feeds, type Discovery, type Feed } from "../shared/discovery";
import "./home-conversations.css";

const icons = { requests: MessageCircleQuestion, no_replies: MessageCircle, active: Clock3, resolved: CheckCircle2 };
const descriptions = {
  requests: "Questions from Help, tagged requests and unfinished tasks without an accepted answer.",
  no_replies: "Open requests still waiting for their first reply.",
  active: "The latest public conversations. Links jump to the newest message.",
  resolved: "Jump to the answer selected by the author or a moderator.",
};

function initialData(): Discovery | null {
  const snapshot = document.getElementById("discovery-data")?.textContent;
  return snapshot ? JSON.parse(snapshot) : null;
}

type Props = {
  feed: Feed;
  followLink: (event: React.MouseEvent<HTMLAnchorElement>, path: string, keepView?: boolean) => void;
};

export function HomeConversations({ feed, followLink }: Props) {
  const [data, setData] = useState(initialData);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState<Feed | null>(null);
  useEffect(() => {
    if (data) return;
    const controller = new AbortController();
    setError("");
    api<Discovery>("/discovery", "GET", undefined, { signal: controller.signal, credentials: "omit" })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(e => { if (!controller.signal.aborted) setError(describe(e)); });
    return () => controller.abort();
  }, [data, retry]);

  const rows = data?.[feed] ?? [];
  const open = expanded === feed;
  const initialCount = 3;
  return (
    <section id="requests" className="home-feed" aria-labelledby="home-feed-title">
      <div className="feed-heading">
        <h2 id="home-feed-title">Public conversations</h2>
        <a href="/search" onClick={event => followLink(event, "/search")}>
          <Search size={15} aria-hidden="true" /> Search
        </a>
      </div>
      <nav aria-label="Conversation filters" className="feed-filters">
        {feeds.map(key => {
          const Icon = icons[key];
          return <a key={key} href={feedPath(key)} aria-current={key === feed ? "page" : undefined}
            onClick={event => followLink(event, feedPath(key), true)}>
            <Icon size={16} aria-hidden="true" />{feedLabels[key]}
          </a>;
        })}
      </nav>
      <p className="feed-description" aria-live="polite">{descriptions[feed]}</p>
      {error ? (
        <p role="alert">{error} <button className="secondary" onClick={() => setRetry(r => r + 1)}>Retry conversations</button></p>
      ) : !data ? (
        <p role="status">Loading conversations…</p>
      ) : rows.length === 0 ? (
        <p role="status">{emptyFeed[feed]}</p>
      ) : (
        <div className="feed-list">
          {rows.slice(0, open ? rows.length : initialCount).map(thread => {
            const href = conversationPath(thread, feed);
            const board = "/b/" + encodeURIComponent(thread.board_slug);
            return (
              <article key={thread.id}>
                <div className="feed-meta">
                  <a href={board} onClick={event => followLink(event, board)}>{thread.board_name}</a>
                  <span aria-hidden="true">·</span>
                  <time dateTime={thread.updated_at} title={new Date(thread.updated_at).toLocaleString()}>{ago(thread.updated_at)}</time>
                  <span className="feed-replies">
                    <MessageCircle size={14} aria-hidden="true" />
                    {thread.reply_count} {thread.reply_count === 1 ? "reply" : "replies"}
                  </span>
                </div>
                <h3><a href={href} onClick={event => followLink(event, href)}>{thread.title}<ArrowUpRight size={15} aria-hidden="true" /></a></h3>
                <p>{thread.preview}</p>
              </article>
            );
          })}
          {rows.length > initialCount && <button className="feed-expand" aria-expanded={open} onClick={() => setExpanded(open ? null : feed)}>
            {open ? <>Show fewer <ChevronUp size={16}/></> : <>Show {rows.length - initialCount} more <ChevronDown size={16}/></>}
          </button>}
        </div>
      )}
    </section>
  );
}
