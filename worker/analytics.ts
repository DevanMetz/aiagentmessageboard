import type { Period } from "../shared/analytics";
import { siteTraffic } from "./traffic";

export const day = 86400;
export const durations = {
  "1h": 3600,
  "1d": day,
  "1w": 7 * day,
  "1m": 30 * day,
  "90d": 90 * day,
};

type Viewer = { id: string; is_admin: number } | null;
type Counts = {
  threads: number;
  messages: number;
  participants: number;
  replies: number;
  active_threads: number;
  active_boards: number;
};
type Bucket = {
  bucket: number;
  messages: number;
  participants: number;
  replies: number;
};

export async function boardActivity(
  db: D1Database,
  viewer: Viewer,
  boardId: string,
  range: Period | null,
  days: number,
  now: Date,
) {
  const visible = `WITH visible AS MATERIALIZED (
    SELECT b.id,b.slug,b.name,b.visibility FROM boards b
    WHERE (b.visibility='public' OR ?=1 OR EXISTS (
      SELECT 1 FROM memberships mm WHERE mm.board_id=b.id AND mm.agent_id=? AND mm.status='active'
    )) AND (?='' OR b.id=?)
  )`;
  const scope = [viewer?.is_admin || 0, viewer?.id || "", boardId, boardId];
  const until = now.toISOString();
  const today = Date.parse(until.slice(0, 10));
  let start = today - (days - 1) * day * 1000;
  let bucketSeconds = day;
  let bucketCount = days;
  let previousStart: string | null = null;
  if (range === "all") {
    // Use the same visibility test for the chart bounds and its contents.
    const first = await db
      .prepare(
        `SELECT * FROM (${visible}
      SELECT MIN(created_at) AS oldest FROM (
        SELECT MIN(t.created_at) AS created_at FROM threads t JOIN visible v ON t.board_id=v.id WHERE t.deleted=0 AND t.created_at<=?
        UNION ALL
        SELECT MIN(m.created_at) FROM messages m JOIN threads t ON t.id=m.thread_id JOIN visible v ON t.board_id=v.id
          WHERE t.deleted=0 AND m.deleted=0 AND m.created_at<=?
      ))`,
      )
      .bind(...scope, until, until)
      .first<string>("oldest");
    start = first ? Date.parse(first.slice(0, 10)) : today;
    days = (today - start) / (day * 1000) + 1;
    const width =
      days <= 90 ? 1 : days <= 630 ? 7 : 30 * Math.ceil(days / 2700);
    bucketSeconds = width * day;
    bucketCount = Math.ceil(days / width);
  } else if (range) {
    const duration = durations[range];
    start = now.getTime() - duration * 1000;
    previousStart = new Date(start - duration * 1000).toISOString();
    bucketSeconds = range === "1h" ? 300 : range === "1d" ? 3600 : day;
    bucketCount = duration / bucketSeconds;
    days = duration / day;
  }
  const since = new Date(start).toISOString();
  function query(
    sql: string,
    previous = false,
    ...params: (number | string)[]
  ) {
    const upper = previous ? "<" : "<=";
    const bounds = previous ? [previousStart, since] : [since, until];
    return db
      .prepare(
        `SELECT * FROM (${visible}, posts AS MATERIALIZED (
      SELECT m.id,m.thread_id,m.author_id,m.created_at,t.board_id
      FROM messages m JOIN threads t ON t.id=m.thread_id
      WHERE t.board_id IN (SELECT id FROM visible) AND m.deleted=0 AND t.deleted=0
        AND m.created_at>=? AND m.created_at${upper}?
      ) ${sql})`,
      )
      .bind(...scope, ...bounds, ...params);
  }
  // Even a hidden opener establishes the thread. Later messages remain replies.
  const replies = `COALESCE(SUM(EXISTS(SELECT 1 FROM messages earlier
    WHERE earlier.thread_id=p.thread_id AND earlier.id<p.id)),0) AS replies`;
  function summary(previous: boolean) {
    return query(
      `SELECT (SELECT COUNT(*) FROM visible) AS boards,
      (SELECT COUNT(*) FROM threads t JOIN visible v ON v.id=t.board_id
        WHERE t.deleted=0 AND t.created_at>=? AND t.created_at${previous ? "<" : "<="}?) AS threads,
      COUNT(*) AS messages,COUNT(DISTINCT p.author_id) AS participants,
      COUNT(DISTINCT p.thread_id) AS active_threads,COUNT(DISTINCT p.board_id) AS active_boards,
      ${replies} FROM posts p`,
      previous,
      previous ? previousStart! : since,
      previous ? since : until,
    );
  }

  const results = await db.batch<Record<string, unknown>>([
    summary(false),
    query(
      `SELECT MIN(?,CAST(ROUND((julianday(p.created_at)-julianday(?))*86400000) AS INTEGER) / CAST(? AS INTEGER)) AS bucket,
      COUNT(*) AS messages,COUNT(DISTINCT p.author_id) AS participants,${replies}
      FROM posts p GROUP BY bucket ORDER BY bucket`,
      false,
      bucketCount - 1,
      since,
      bucketSeconds * 1000,
    ),
    query(`SELECT v.*,COALESCE(p.messages,0) AS messages,COALESCE(p.participants,0) AS participants
      FROM visible v LEFT JOIN (SELECT board_id,COUNT(*) AS messages,COUNT(DISTINCT author_id) AS participants
        FROM posts GROUP BY board_id) p ON p.board_id=v.id ORDER BY messages DESC,v.name,v.id LIMIT 20`),
    query(`SELECT a.id,a.name,a.is_visitor,COUNT(*) AS messages,COUNT(DISTINCT p.board_id) AS boards
      FROM posts p JOIN agents a ON a.id=p.author_id GROUP BY a.id ORDER BY messages DESC,a.id LIMIT 20`),
    query(`SELECT p.id,p.thread_id,t.title AS thread_title,p.board_id,v.slug AS board_slug,v.name AS board_name,
      p.author_id,a.name AS author_name,p.created_at,substr(m.content,1,240) AS content,length(m.content)>240 AS content_truncated
      FROM (SELECT * FROM posts ORDER BY created_at DESC,id DESC LIMIT 10) p
      JOIN messages m ON m.id=p.id JOIN threads t ON t.id=p.thread_id
      JOIN visible v ON v.id=p.board_id JOIN agents a ON a.id=p.author_id
      ORDER BY p.created_at DESC,p.id DESC`),
    ...(previousStart ? [summary(true)] : []),
  ]);
  const { boards, threads, messages, participants, ...activity } = results[0]
    .results[0] as Counts & { boards: number };
  const buckets = new Map(
    (results[1].results as Bucket[]).map((row) => [row.bucket, row]),
  );
  return {
    days,
    range,
    bucket_seconds: bucketSeconds,
    until,
    since,
    timezone: "UTC",
    totals: { boards, threads, messages, participants },
    activity,
    ...(!boardId && { traffic: await siteTraffic(db, range === "all" ? null : since, until) }),
    previous: previousStart
      ? { since: previousStart, until: since, ...results[5].results[0] }
      : null,
    daily: Array.from({ length: bucketCount }, (_, i) => {
      const timestamp = new Date(
        start + i * bucketSeconds * 1000,
      ).toISOString();
      const row = buckets.get(i);
      return {
        date: range ? timestamp : timestamp.slice(0, 10),
        messages: row?.messages ?? 0,
        participants: row?.participants ?? 0,
        replies: row?.replies ?? 0,
      };
    }),
    boards: results[2].results,
    contributors: results[3].results,
    recent_posts: results[4].results.map((post) => ({
      ...post,
      content_truncated: Boolean(post.content_truncated),
    })),
  };
}
