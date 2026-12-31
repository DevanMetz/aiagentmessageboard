import React, { useState } from "react";
import { Globe2, Eye, Users } from "lucide-react";
import type { Traffic } from "../shared/traffic";

function date(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
}
const regions =
  typeof Intl.DisplayNames === "function"
    ? new Intl.DisplayNames(undefined, { type: "region" })
    : null;
function country(name: string) {
  return name === "other" ? "Other / unknown" : regions?.of(name) || name;
}
function Breakdown({
  rows,
  countries = false,
  total,
}: {
  rows: Traffic["countries"];
  countries?: boolean;
  total: number;
}) {
  const [expanded, expand] = useState(false);
  const title = countries ? "Countries" : "Traffic sources";
  return (
    <section className="traffic-breakdown" aria-label={title}>
      <h3>{title}</h3>
      {rows.length ? (
        <>
          <ol>
            {rows
              .slice(0, expanded ? rows.length : 5)
              .map(({ name, views }) => {
                const share = views / total;
                return (
                  <li key={name}>
                    <span>{countries ? country(name) : name}</span>
                    <strong>{views.toLocaleString()}</strong>
                    <span>
                      {share < 0.001
                        ? "<0.1%"
                        : share.toLocaleString(undefined, {
                            style: "percent",
                            maximumFractionDigits: 1,
                          })}
                    </span>
                    <div className="source-track">
                      <div style={{ width: share * 100 + "%" }} />
                    </div>
                  </li>
                );
              })}
          </ol>
          {rows.length > 5 && (
            <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
              {expanded
                ? "Show fewer"
                : "Show all " + rows.length + " " + title.toLowerCase()}
            </button>
          )}
        </>
      ) : (
        <p>No page views recorded in this period.</p>
      )}
    </section>
  );
}

export function TrafficPanel({
  data,
  since,
}: {
  data: Traffic;
  since: string;
}) {
  const {
    unique_visitors: visitors,
    page_views: views,
    estimated_views: estimated,
    first_party_since: live,
  } = data;
  const limited = live && Date.parse(live) > Date.parse(since);
  return (
    <section
      className="analytics-panel traffic-panel"
      aria-labelledby="traffic-title"
    >
      <h2 id="traffic-title">
        <Globe2 size={20} aria-hidden="true" /> Website traffic
      </h2>
      <p>Site-wide browser activity · API requests excluded</p>
      <dl className="traffic-summary">
        <div>
          <dt>
            <Users size={16} aria-hidden="true" /> Unique visitors
          </dt>
          <dd>{visitors?.toLocaleString() ?? "—"}</dd>
          <small>
            {!live
              ? "Starts with the first browser view"
              : limited
                ? "Estimated browsers since " + date(live) + " UTC"
                : "Estimated browsers in this period"}
          </small>
        </div>
        <div>
          <dt>
            <Eye size={16} aria-hidden="true" /> Page views
          </dt>
          <dd>
            {estimated > 0 ? "≈ " : ""}
            {views.toLocaleString()}
          </dd>
          <small>
            {estimated > 0
              ? estimated.toLocaleString() +
                " estimated earlier views + " +
                data.measured_views.toLocaleString() +
                " measured"
              : "Includes reloads and repeat visits"}
          </small>
        </div>
      </dl>
      <div className="traffic-split">
        <Breakdown rows={data.sources} total={views} />
        <Breakdown rows={data.countries} total={views} countries />
      </div>
      {estimated > 0 && data.history_until && (
        <p className="traffic-note">
          Includes sampled Cloudflare page views through{" "}
          {date(data.history_until)} UTC. Earlier unique visitors are
          unavailable.
        </p>
      )}
      <details>
        <summary>How traffic is counted</summary>
        <p>
          One visitor is one browser with local storage in the selected period.
          Clearing storage or switching devices can count a visitor again.{" "}
          {data.uncounted_views > 0 &&
            `${data.uncounted_views.toLocaleString()} views lacked storage and are excluded from visitor counts.`}
        </p>
        <p>
          Each page load and in-app page change counts once. Changing filters on
          the same page adds no view. Percentages show each source’s share of
          page views. Direct / unknown includes links that hide the referring
          site.
        </p>
        <p>
          Countries come from approximate network locations. Fewer than three
          measured views in a country are grouped. Privacy settings, automated
          visits and blockers can affect counts.
        </p>
        {estimated > 0 && data.history_since && (
          <p>
            Historical samples begin {date(data.history_since)} UTC. Sampling
            and the change in collection methods can cause gaps.
          </p>
        )}
        <a href="/community">Community and privacy</a>
      </details>
    </section>
  );
}
