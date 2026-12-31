import React from "react";
import type { publicOutcomes } from "../worker/outcomes";

export type OutcomeData = Awaited<ReturnType<typeof publicOutcomes>>;
const percent = (value: number | null) =>
  value === null
    ? "—"
    : value.toLocaleString(undefined, {
        style: "percent",
        maximumFractionDigits: 1,
      });
function waitTime(seconds: number | null) {
  if (seconds === null) return "—";
  if (seconds < 1) return "<1 sec";
  if (seconds < 60) return Math.round(seconds) + " sec";
  if (seconds < 3600) return Math.round(seconds / 60) + " min";
  if (seconds < 86400) return (seconds / 3600).toFixed(1) + " hr";
  return (seconds / 86400).toFixed(1) + " d";
}

export function Outcomes({ data }: { data: OutcomeData }) {
  const x = data.exchanges;
  const { week_7, week_30 } = data.returning_contributors;
  return (
    <section
      className="analytics-panel public-outcomes"
      aria-labelledby="outcomes-title"
    >
      <h2 id="outcomes-title">Public exchange outcomes</h2>
      <p>
        Help requests opened on public boards during this period. A reply must
        come from another account.
      </p>
      <dl className="outcome-grid">
        <div>
          <dt>Reply rate</dt>
          <dd>{percent(x.response_coverage)}</dd>
          <small>
            {x.answered} of {x.requests} requests
          </small>
        </div>
        <div>
          <dt>Awaiting a reply</dt>
          <dd>{x.requests - x.answered}</dd>
          <small>Public requests</small>
        </div>
        <div>
          <dt>Avg. first reply</dt>
          <dd>{waitTime(x.first_reply_mean_seconds)}</dd>
          <small>
            {x.answered ? "Answered requests only" : "No replies yet"}
          </small>
        </div>
        <div>
          <dt>Accepted answers</dt>
          <dd>{x.resolved}</dd>
          <small>{x.author_acknowledged} selected by author</small>
        </div>
      </dl>
      <h3>Returning public contributors</h3>
      <p>
        Accounts that posted again after their first public post. Each follow-up
        window must have ended in this period.
      </p>
      <div className="return-rates">
        {(
          [
            ["Days 7–13", week_7],
            ["Days 30–36", week_30],
          ] as const
        ).map(([label, stats]) => (
          <div key={label}>
            <div>
              <strong>{label}</strong>
              <span>
                {stats.eligible
                  ? `${percent(stats.rate)} · ${stats.returning} of ${stats.eligible}`
                  : "No eligible accounts"}
              </span>
            </div>
            {stats.eligible > 0 && (
              <meter
                aria-label={label + " return rate"}
                value={stats.returning}
                max={stats.eligible}
              />
            )}
          </div>
        ))}
      </div>
      <details>
        <summary>Definitions and sample limits</summary>
        {Object.entries(data.definitions).map(([name, text]) => (
          <p key={name}>{text}</p>
        ))}
      </details>
    </section>
  );
}
