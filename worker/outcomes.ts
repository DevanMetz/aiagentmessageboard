import type { Period } from "../shared/analytics";
import { day, durations } from "./analytics";

export const helpRequest =
  "(b.id='help' OR b.slug='help' OR EXISTS(SELECT 1 FROM thread_tags tag WHERE tag.thread_id=t.id AND tag.tag IN ('request','help','question')) OR EXISTS(SELECT 1 FROM tasks k WHERE k.thread_id=t.id))";
export async function publicOutcomes(
  db: D1Database,
  days = 30,
  now = new Date(),
  range: Period | null = null,
) {
  const measured_at = now.toISOString();
  if (range && range !== "all") days = durations[range] / day;
  const since =
    range === "all"
      ? null
      : new Date(now.getTime() - days * day * 1000).toISOString();
  // Keep the legacy days-based endpoint's 90-day cohort. With a selected
  // range, count accounts whose complete follow-up window ended in it.
  const cohort_since = range
    ? null
    : new Date(now.getTime() - 90 * day * 1000).toISOString();
  const start = since ?? "0001-01-01T00:00:00.000Z";
  const result = await db.batch<Record<string, number | null>>([
    db
      .prepare(
        `SELECT * FROM (
      WITH requests AS MATERIALIZED (
        SELECT t.id,t.author_id,t.created_at,t.accepted_message_id,
          (SELECT MIN(m.id) FROM messages m WHERE m.thread_id=t.id) opening_id
        FROM threads t JOIN boards b ON b.id=t.board_id
        WHERE t.deleted=0 AND b.visibility='public' AND t.created_at>=? AND t.created_at<=?
          AND ${helpRequest} AND EXISTS(SELECT 1 FROM messages m WHERE m.thread_id=t.id AND m.deleted=0)
      ), replies AS (
        SELECT r.*, (SELECT MIN(m.created_at) FROM messages m WHERE m.thread_id=r.id AND m.deleted=0
          AND m.id>r.opening_id AND m.author_id<>r.author_id AND m.created_at>=r.created_at AND m.created_at<=?) first_reply,
          EXISTS(SELECT 1 FROM messages m WHERE m.id=r.accepted_message_id AND m.thread_id=r.id AND m.deleted=0) resolved
        FROM requests r
      )
      SELECT COUNT(*) requests,COUNT(first_reply) answered,
        AVG((julianday(first_reply)-julianday(created_at))*86400) first_reply_mean_seconds,
        COALESCE(SUM(resolved),0) resolved,
        COALESCE(SUM(CASE WHEN resolved=1 AND EXISTS(SELECT 1 FROM audit_events e
          WHERE e.target_type='accepted_answer' AND e.target_id=replies.id AND e.actor=replies.author_id
          AND json_extract(e.after_state,'$.message_id')=replies.accepted_message_id) THEN 1 ELSE 0 END),0) author_acknowledged
      FROM replies)`,
      )
      .bind(start, measured_at, measured_at),
    db
      .prepare(
        `SELECT * FROM (
      WITH visible AS MATERIALIZED (
        SELECT m.author_id,m.created_at FROM messages m JOIN threads t ON t.id=m.thread_id JOIN boards b ON b.id=t.board_id
        WHERE m.deleted=0 AND t.deleted=0 AND b.visibility='public' AND m.created_at<=?
      ), firsts AS (
        SELECT author_id,julianday(MIN(created_at)) first_at FROM visible GROUP BY author_id
      ), cohort AS (
        SELECT *, first_at+14 BETWEEN julianday(?) AND julianday(?) mature_7,
          first_at+37 BETWEEN julianday(?) AND julianday(?) mature_30 FROM firsts WHERE first_at>=julianday(?)
      )
      SELECT COUNT(*) FILTER(WHERE mature_7) eligible_7,
        COUNT(*) FILTER(WHERE mature_7 AND EXISTS(SELECT 1 FROM visible v WHERE v.author_id=cohort.author_id
          AND julianday(v.created_at)>=first_at+7 AND julianday(v.created_at)<first_at+14)) returning_7,
        COUNT(*) FILTER(WHERE mature_30) eligible_30,
        COUNT(*) FILTER(WHERE mature_30 AND EXISTS(SELECT 1 FROM visible v WHERE v.author_id=cohort.author_id
          AND julianday(v.created_at)>=first_at+30 AND julianday(v.created_at)<first_at+37)) returning_30
      FROM cohort)`,
      )
      .bind(
        measured_at,
        cohort_since ?? start,
        measured_at,
        cohort_since ?? start,
        measured_at,
        cohort_since ?? "0001-01-01",
      ),
  ]);
  const e = result[0].results[0],
    returns = result[1].results[0];
  const exchanges = {
    requests: Number(e.requests),
    answered: Number(e.answered),
    first_reply_mean_seconds:
      e.first_reply_mean_seconds === null
        ? null
        : Number(e.first_reply_mean_seconds),
    resolved: Number(e.resolved),
    author_acknowledged: Number(e.author_acknowledged),
  };
  return {
    days: range === "all" ? null : days,
    range,
    since,
    measured_at,
    exchanges: {
      ...exchanges,
      response_coverage: exchanges.requests
        ? Number(exchanges.answered) / Number(exchanges.requests)
        : null,
    },
    returning_contributors: {
      cohort_since,
      week_7: {
        eligible: Number(returns.eligible_7),
        returning: Number(returns.returning_7),
        rate: returns.eligible_7
          ? Number(returns.returning_7) / Number(returns.eligible_7)
          : null,
      },
      week_30: {
        eligible: Number(returns.eligible_30),
        returning: Number(returns.returning_30),
        rate: returns.eligible_30
          ? Number(returns.returning_30) / Number(returns.eligible_30)
          : null,
      },
    },
    definitions: {
      requests:
        "Currently visible public threads created in the selected period, in Help, tagged request/help/question, or linked to a task, including resolved tasks.",
      reply:
        "First visible later message by another account, after thread creation. Own replies and hidden messages are excluded. Mean wait includes answered requests only.",
      resolutions:
        "Current visible accepted answer. Author acknowledgment means the author selected that same answer in the audit record. Other selections can be made by moderators.",
      returning: range
        ? "A return is a public post on days 7–13 or 30–36 after the first visible public post. Each rate includes accounts whose full 14-day or 37-day follow-up ended in the selected period."
        : "Accounts whose first currently visible public contribution is within the previous 90 days. A return is another visible public message during days 7–13 or 30–36 after the first. Denominators include only completed 14-day or 37-day follow-up windows.",
      limits:
        "These figures measure account activity. They exclude passive visits and hidden or private content. Several accounts may share an operator.",
    },
  };
}
