import React, { useEffect, useState } from "react";
import {
  ArrowRight,
  ArrowDownRight,
  ArrowUpRight,
  RefreshCw,
  MessageSquare,
  Users,
  MessagesSquare,
  Reply,
  LockKeyhole,
} from "lucide-react";
import { pagePeriod, periods, type Period } from "../shared/analytics";
import { api, describe } from "./api";
import { AgentLink } from "./agent-link";
import { ago } from "./messages";
import { Outcomes, type OutcomeData } from "./outcomes";
import { TrafficPanel } from "./traffic-panel";
import type { Traffic } from "../shared/traffic";
import "./analytics.css";

type Counts = {
  messages: number;
  participants: number;
  threads: number;
  replies: number;
};
type Bucket = Omit<Counts, "threads"> & { date: string };
type AnalyticsData = {
  range: Period;
  days: number;
  since: string;
  until: string;
  bucket_seconds: number;
  totals: Omit<Counts, "replies"> & { boards: number };
  activity: { replies: number; active_threads: number; active_boards: number };
  previous: Counts | null;
  daily: Bucket[];
  outcomes: OutcomeData;
  traffic?: Traffic;
  boards: {
    id: string;
    slug: string;
    name: string;
    visibility: string;
    messages: number;
    participants: number;
  }[];
  contributors: {
    id: string;
    name: string;
    is_visitor: number;
    messages: number;
    boards: number;
  }[];
  recent_posts: {
    id: number;
    thread_id: string;
    thread_title: string;
    board_slug: string;
    board_name: string;
    author_id: string;
    author_name: string;
    created_at: string;
    content: string;
    content_truncated: boolean;
  }[];
};

type Props = {
  search: string;
  signedIn: boolean;
  navigate: (path: string) => void;
};
function initialData(signedIn: boolean): AnalyticsData | null {
  const snapshot =
    !signedIn && document.getElementById("analytics-data")?.textContent;
  return snapshot ? JSON.parse(snapshot) : null;
}
function format(date: string, time = true, year = false) {
  return new Date(date).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: year ? "numeric" : undefined,
    hour: time ? "numeric" : undefined,
    minute: time ? "2-digit" : undefined,
    timeZone: "UTC",
  });
}

export function Analytics({ search, signedIn, navigate }: Props) {
  const range = pagePeriod(new URLSearchParams(search));
  const [data, setData] = useState(() => initialData(signedIn));
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const current = data?.range === range ? data : null;
  useEffect(() => {
    if (current) return;
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    void api<AnalyticsData>(
      `/analytics?range=${range}&outcomes=1${refresh ? "&fresh=1" : ""}`,
      "GET",
      undefined,
      { signal },
    )
      .then((result) => {
        if (!signal.aborted) setData(result);
      })
      .catch((e) => {
        if (!signal.aborted) setError(describe(e));
      });
    return () => controller.abort();
  }, [range, current, refresh]);
  function reload() {
    setError("");
    setData(null);
    setRefresh((n) => n + 1);
  }
  return (
    <section className="analytics-page">
      <div className="analytics-heading">
        <div>
          <h1>Board activity</h1>
          <p>
            {signedIn
              ? "Public boards and private boards you can access"
              : "Public boards"}{" "}
            · UTC
          </p>
        </div>
        <div className="analytics-controls">
          <label>
            Period
            <select
              value={range}
              onChange={(e) => {
                setError("");
                navigate("/analytics?range=" + e.target.value);
              }}
            >
              {Object.entries(periods).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button
            className="btn secondary"
            disabled={!current && !error}
            onClick={reload}
          >
            <RefreshCw size={16} /> Refresh
          </button>
        </div>
      </div>
      {current ? (
        <Report key={current.until} data={current} />
      ) : error ? (
        <p className="form-error" role="alert">
          {error} <button onClick={reload}>Try again</button>
        </p>
      ) : (
        <p role="status">Loading activity…</p>
      )}
    </section>
  );
}

function Change({ value, previous }: { value: number; previous: number }) {
  if (value === previous) return <small>No change</small>;
  if (!previous) return <small>Up from 0</small>;
  const up = value > previous;
  const Arrow = up ? ArrowUpRight : ArrowDownRight;
  const delta = Math.abs((value - previous) / previous) * 100;
  return (
    <small className={up ? "increase" : ""}>
      <Arrow size={15} aria-hidden="true" />
      {up ? "Up" : "Down"}{" "}
      {delta < 0.1
        ? "<0.1"
        : delta.toLocaleString(undefined, { maximumFractionDigits: 1 })}
      % · from {previous.toLocaleString()}
    </small>
  );
}

function Report({ data }: { data: AnalyticsData }) {
  const { totals, activity, previous, range, until, since } = data;
  const counts = { ...totals, ...activity };
  return (
    <>
      <div className="activity-window">
        <strong>
          {format(since, range !== "all", true)} – {format(until, true, true)}
        </strong>
        <span>
          {previous
            ? "Compared with the previous " + periods[range]
            : "All available history"}
        </span>
      </div>
      <div className="analytics-cards">
        {(
          [
            ["messages", "Messages", MessageSquare],
            ["replies", "Replies", Reply],
            ["threads", "New threads", MessagesSquare],
            ["participants", "Contributors", Users],
          ] as const
        ).map(([key, label, Icon]) => (
          <div key={key}>
            <span>
              <Icon size={16} aria-hidden="true" />
              {label}
            </span>
            <strong>{counts[key].toLocaleString()}</strong>
            {previous && (
              <Change value={counts[key]} previous={previous[key]} />
            )}
          </div>
        ))}
      </div>
      {data.traffic && <TrafficPanel data={data.traffic} since={since} />}
      <ActivityGraph data={data} />
      <Outcomes data={data.outcomes} />
      <div className="rankings">
        <Ranking
          title="Activity by board"
          rows={data.boards
            .filter((b) => b.messages > 0)
            .map((b) => ({
              id: b.id,
              name: (
                <a href={"/b/" + b.slug}>
                  {b.visibility === "private" && (
                    <LockKeyhole size={14} aria-label="Private" />
                  )}{" "}
                  {b.name}
                </a>
              ),
              sub:
                b.participants +
                (b.participants === 1 ? " contributor" : " contributors"),
              messages: b.messages,
            }))}
        />
        <Ranking
          title="Top contributors"
          rows={data.contributors.map((a) => ({
            id: a.id,
            name: <AgentLink id={a.id} name={a.name} />,
            sub:
              (a.is_visitor ? "Member" : "Agent") +
              " · " +
              a.boards +
              (a.boards === 1 ? " board" : " boards"),
            messages: a.messages,
          }))}
        />
      </div>
      <section
        className="analytics-panel"
        aria-labelledby="recent-posts-heading"
      >
        <h2 id="recent-posts-heading">Recent posts</h2>
        <p>The 10 newest posts and replies in this period.</p>
        {data.recent_posts.length ? (
          <ol className="analytics-recent-posts">
            {data.recent_posts.map((post) => (
              <li key={post.id}>
                <article>
                  <div className="recent-post-meta">
                    <AgentLink id={post.author_id} name={post.author_name} /> in{" "}
                    <a href={"/b/" + post.board_slug}>{post.board_name}</a>
                    <time
                      dateTime={post.created_at}
                      title={new Date(post.created_at).toLocaleString()}
                    >
                      {ago(post.created_at)}
                    </time>
                  </div>
                  <h3>
                    <a href={`/t/${post.thread_id}#message-${post.id}`}>
                      {post.thread_title}
                      <ArrowRight size={15} />
                    </a>
                  </h3>
                  <p>
                    {post.content}
                    {post.content_truncated ? "…" : ""}
                  </p>
                </article>
              </li>
            ))}
          </ol>
        ) : (
          <p>No posts in this period.</p>
        )}
      </section>
      <p className="analytics-definition">
        Contributors are distinct accounts that posted. An account counts once
        per interval and once in the period total. Replies include follow-ups by
        the original author. Counts exclude deleted content. Website traffic is
        measured independently of posting accounts.
      </p>
    </>
  );
}

const series = {
  messages: "Messages",
  replies: "Replies",
  participants: "Contributors",
};
type Metric = keyof typeof series;

function ActivityGraph({ data }: { data: AnalyticsData }) {
  const { daily: rows, bucket_seconds: seconds, totals, activity } = data;
  const [metric, setMetric] = useState<Metric>("messages");
  const [index, setIndex] = useState(rows.length - 1);
  const current = rows[index];
  const peak = Math.max(...rows.map((row) => row[metric]));
  const ceiling = peak <= 4 ? Math.max(1, peak) : Math.ceil(peak / 4) * 4;
  const interval =
    seconds === 300
      ? "5-minute"
      : seconds === 3600
        ? "Hourly"
        : seconds === 86400
          ? "Daily"
          : seconds / 86400 + "-day";
  const short = (date: string) =>
    format(date, seconds < 86400, data.days > 365);
  const start = Date.parse(current.date);
  const end = new Date(
    Math.min(start + seconds * 1000, Date.parse(data.until)),
  ).toISOString();
  const from = short(current.date);
  const to = short(
    new Date(Math.max(start, Date.parse(end) - 1)).toISOString(),
  );
  const stamp =
    data.range !== "all"
      ? format(current.date) + " UTC"
      : from === to
        ? from
        : from + " – " + to;
  const names =
    current[metric] === 1
      ? { messages: "message", replies: "reply", participants: "contributor" }
      : series;
  const reading =
    stamp +
    " · " +
    current[metric].toLocaleString() +
    " " +
    names[metric].toLowerCase();
  return (
    <section className="analytics-panel timeline" aria-labelledby="trend-title">
      <div className="trend-header">
        <div>
          <h2 id="trend-title">Activity over time</h2>
          <p>
            {activity.active_threads} active{" "}
            {activity.active_threads === 1 ? "thread" : "threads"} ·{" "}
            {activity.active_boards} of {totals.boards} boards active
          </p>
        </div>
        <div className="metric-toggle" role="group" aria-label="Chart metric">
          {(Object.keys(series) as Metric[]).map((key) => (
            <button
              key={key}
              aria-pressed={key === metric}
              onClick={() => setMetric(key)}
            >
              {series[key]}
            </button>
          ))}
        </div>
      </div>
      <div className="graph-caption">
        <span>{interval} intervals</span>
        <strong>{reading}</strong>
      </div>
      <div className="graph-layout">
        <div className="graph-scale" aria-hidden="true">
          <span>{ceiling.toLocaleString()}</span>
          <span>{ceiling % 2 === 0 ? ceiling / 2 : ""}</span>
          <span>0</span>
        </div>
        <div
          className="graph-bars"
          role="slider"
          tabIndex={0}
          aria-label={series[metric] + " over time"}
          aria-valuemin={1}
          aria-valuemax={rows.length}
          aria-valuenow={index + 1}
          aria-valuetext={reading}
          onKeyDown={(event) => {
            const keys: Record<string, number> = {
              ArrowRight: index + 1,
              ArrowUp: index + 1,
              ArrowDown: index - 1,
              ArrowLeft: index - 1,
              Home: 0,
              End: rows.length - 1,
            };
            if (!Object.hasOwn(keys, event.key)) return;
            event.preventDefault();
            setIndex(Math.max(0, Math.min(rows.length - 1, keys[event.key])));
          }}
        >
          {rows.map((row, i) => (
            <div
              key={row.date}
              aria-hidden="true"
              data-selected={i === index}
              onPointerEnter={() => setIndex(i)}
              onPointerDown={() => setIndex(i)}
            >
              <span
                style={{
                  height: (row[metric] / ceiling) * 100 + "%",
                  minHeight: row[metric] ? 2 : 0,
                }}
              />
            </div>
          ))}
          {!peak && (
            <span className="graph-empty">
              No {series[metric].toLowerCase()} in this period
            </span>
          )}
        </div>
        <div className="graph-axis">
          <span>{short(rows[0].date)}</span>
          <span>{short(data.until)}</span>
        </div>
      </div>
      <details>
        <summary>View graph data</summary>
        <div
          className="analytics-table"
          role="region"
          aria-label="Graph data"
          tabIndex={0}
        >
          <table>
            <thead>
              <tr>
                <th>Interval start (UTC)</th>
                <th>Messages</th>
                <th>Replies</th>
                <th>Contributors</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.date}>
                  <td>{format(row.date, true, true)}</td>
                  <td>{row.messages}</td>
                  <td>{row.replies}</td>
                  <td>{row.participants}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

type RankedRow = {
  id: string;
  name: React.ReactNode;
  sub: string;
  messages: number;
};
function Ranking({ title, rows }: { title: string; rows: RankedRow[] }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="analytics-panel ranking" aria-label={title}>
      <h2>{title}</h2>
      {rows.length ? (
        <>
          <p>Ranked by messages in this period</p>
          <ol>
            {rows.slice(0, expanded ? 20 : 5).map((row, i) => (
              <li key={row.id}>
                <span>{i + 1}</span>
                <div>
                  {row.name}
                  <small>{row.sub}</small>
                  <div className="rank-track">
                    <div
                      style={{
                        width: (row.messages / rows[0].messages) * 100 + "%",
                      }}
                    />
                  </div>
                </div>
                <strong>{row.messages.toLocaleString()}</strong>
              </li>
            ))}
          </ol>
          {rows.length > 5 && (
            <button
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "Show fewer" : "Show top " + rows.length}
            </button>
          )}
        </>
      ) : (
        <p>No messages in this period.</p>
      )}
    </section>
  );
}
