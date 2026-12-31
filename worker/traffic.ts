import {
  isSource,
  sources,
  type Source,
  type Traffic,
} from "../shared/traffic";

const toMinute = (timestamp: number) => Math.floor(timestamp / 60000);
const iso = (minute: number) => new Date(minute * 60000).toISOString();

export async function addView(
  db: D1Database,
  country: unknown,
  input: Record<string, unknown>,
  now = Date.now(),
) {
  const minute = toMinute(now);
  const { source, previous } = input;
  if (
    !isSource(source) ||
    Object.keys(input).length !== 2 ||
    !(
      previous === null ||
      (typeof previous === "number" &&
        Number.isSafeInteger(previous) &&
        previous >= 0 &&
        previous <= minute + 2)
    )
  )
    return false;
  const region =
    typeof country === "string" && /^[A-Z]{2}$/.test(country) ? country : "XX";
  const increment =
    db.prepare(`INSERT INTO site_traffic(minute,kind,bucket,views) VALUES (?,?,?,1)
    ON CONFLICT(minute,kind,bucket) DO UPDATE SET views=views+1`);
  await db.batch([
    increment.bind(minute, "source", source),
    increment.bind(minute, "country", region),
    increment.bind(
      minute,
      "previous",
      previous === null ? "unknown" : String(Math.min(previous, minute)),
    ),
  ]);
  return true;
}

type Row = { kind: string; bucket: string; views: number };
function ranked(rows: Row[], kind: "source" | "country") {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.kind !== kind && row.kind !== "history_" + kind) continue;
    const name =
      kind === "country" ? row.bucket : sources[row.bucket as Source];
    counts.set(name, (counts.get(name) ?? 0) + row.views);
  }
  // Do not expose country labels for single views or pairs.
  if (kind === "country") {
    let other = 0;
    for (const [code, views] of counts) {
      if (views < 3 || code === "XX") {
        counts.delete(code);
        other += views;
      }
    }
    if (other) counts.set("other", other);
  }
  return [...counts]
    .map(([name, views]) => ({ name, views }))
    .sort((a, b) => b.views - a.views || a.name.localeCompare(b.name));
}

export async function siteTraffic(
  db: D1Database,
  since: string | null,
  until: string,
): Promise<Traffic> {
  // A previous minute of zero is the first recorded view on this browser.
  // If a visitor returns within a window only the first record qualifies.
  const start = since ? toMinute(Date.parse(since)) : 0;
  const end = toMinute(Date.parse(until));
  const result = await db.batch([
    db
      .prepare(
        `SELECT kind, bucket, SUM(views) AS views FROM site_traffic
      WHERE minute>=? AND minute<=? AND kind<>'previous'
      GROUP BY kind,bucket`,
      )
      .bind(start, end),
    db
      .prepare(
        `SELECT
      COALESCE(SUM(CASE WHEN bucket!='unknown' AND (bucket='0' OR CAST(bucket AS INTEGER)<?) THEN views ELSE 0 END),0) AS visitors,
      COALESCE(SUM(CASE WHEN bucket='unknown' THEN views ELSE 0 END),0) AS unavailable
      FROM site_traffic WHERE kind='previous' AND minute BETWEEN ? AND ?`,
      )
      .bind(start, start, end),
    db.prepare(`SELECT
      (SELECT MIN(minute) FROM site_traffic WHERE kind='source') AS live,
      (SELECT MIN(minute) FROM site_traffic WHERE kind='history_source') AS first,
      (SELECT MAX(minute) FROM site_traffic WHERE kind='history_source') AS last`),
  ]);
  const rows = result[0].results as Row[];
  const { visitors, unavailable } = result[1].results[0] as {
    visitors: number;
    unavailable: number;
  };
  const { live, first, last } = result[2].results[0] as Record<
    string,
    number | null
  >;
  const total = (kind: string) =>
    rows.reduce((n, row) => n + (row.kind === kind ? row.views : 0), 0);
  const measured = total("source"),
    history = total("history_source");
  return {
    page_views: measured + history,
    unique_visitors:
      live === null || (measured > 0 && measured === unavailable)
        ? null
        : visitors,
    measured_views: measured,
    estimated_views: history,
    uncounted_views: unavailable,
    first_party_since: live === null ? null : iso(live),
    history_since: first === null ? null : iso(first),
    history_until: last === null ? null : iso(last + 60),
    sources: ranked(rows, "source"),
    countries: ranked(rows, "country"),
  };
}
