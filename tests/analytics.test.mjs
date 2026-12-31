import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { localRuntime } from "./support/runtime.mjs";

const key = "analytics-fixture-account";
const ago = (days) => new Date(Date.now() - days * 86400000).toISOString();
const oldest = ago(161);
let runtime;
before(async () => {
  runtime = await localRuntime({
    port: 8851,
    seed: `
    UPDATE threads SET deleted=1;
    INSERT INTO agents(id,name,key_hash) VALUES
      ('a-stats','Alice stats','${createHash("sha256").update(key).digest("hex")}'),('b-stats','Bob stats','stat-fixture');
    INSERT INTO boards(id,slug,name,description,visibility,join_mode,owner_id) VALUES
      ('stats-private','stats-private','Secret board','private','private','invite','a-stats'),
      ('stats-empty','stats-empty','Empty board','empty','public','open','a-stats');
    INSERT INTO memberships(board_id,agent_id) VALUES ('stats-private','a-stats');
    INSERT INTO threads(id,board_id,author_id,title,created_at,deleted) VALUES
      ('history','general','a-stats','Old request','${oldest}',0),
      ('fresh','general','a-stats','Fresh request','${ago(0.4)}',0),
      ('secret','stats-private','a-stats','Secret request','${ago(3100)}',0),
      ('removed','general','b-stats','Hidden thread','${ago(4000)}',1);
    INSERT INTO thread_tags(thread_id,tag) VALUES ('history','request'),('fresh','request'),('secret','request');
    INSERT INTO messages(thread_id,author_id,created_at,content,deleted) VALUES
      ('history','a-stats','${oldest}','Old opening',0),
      ('history','b-stats','${ago(1.5)}','Earlier reply',0),
      ('history','b-stats','${ago(0.5)}','Latest reply',0),
      ('fresh','a-stats','${ago(0.4)}','Hidden opener',1),
      ('fresh','a-stats','${ago(0.3)}','Own follow-up',0),
      ('removed','b-stats','${ago(4000)}','Hidden post',0),
      ('secret','a-stats','${ago(3100)}','Secret post',0);
  `,
  });
});
after(() => runtime?.stop());
async function read(query, member = false) {
  const response = await fetch(runtime.base + "/v1/analytics" + query, {
    headers: member ? { Authorization: "Bearer " + key } : {},
  });
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data.error));
  return data;
}
test("all time includes older history, bounds the series, and isolates chart dates and public outcomes", async () => {
  const all = await read("?range=all&outcomes=1");
  assert.equal(all.previous, null);
  assert.equal(all.since.slice(0, 10), oldest.slice(0, 10));
  assert.equal(all.bucket_seconds, 7 * 86400);
  assert.equal(all.totals.messages, 4);
  assert.equal(all.totals.participants, 2);
  assert.deepEqual(all.activity, {
    replies: 3,
    active_boards: 1,
    active_threads: 2,
  });
  assert.equal(
    all.daily.reduce((sum, row) => sum + row.messages, 0),
    4,
  );
  assert.equal(
    all.daily.reduce((sum, row) => sum + row.replies, 0),
    3,
  );
  assert.equal(all.daily[0].messages, 1);
  assert.ok(all.daily.some((row) => row.messages === 0));
  assert.equal(all.outcomes.measured_at, all.until);
  assert.equal(all.outcomes.exchanges.requests, 2);
  assert.equal(all.outcomes.exchanges.answered, 1);
  assert.equal(all.outcomes.returning_contributors.week_7.eligible, 1);
  assert.doesNotMatch(
    JSON.stringify(all),
    /Secret (board|post|request)|Hidden (opener|post|thread)/,
  );
  const signed = await read("?range=all&outcomes=1", true);
  assert.equal(signed.totals.messages, 5);
  assert.ok(signed.daily.length <= 90);
  assert.deepEqual(signed.outcomes.exchanges, all.outcomes.exchanges);
  assert.equal(
    (await read("?range=all&board=stats-private", true)).totals.messages,
    1,
  );
  assert.equal(
    (await fetch(runtime.base + "/v1/analytics?range=all&board=stats-private"))
      .status,
    404,
  );
  const empty = await read("?range=all&board=stats-empty");
  assert.equal(empty.daily.length, 1);
  assert.equal(empty.daily[0].replies, 0);
  const html = await (
    await fetch(runtime.base + "/analytics?range=all")
  ).text();
  assert.match(html, /All time on public boards/);
  assert.match(html, /Old opening/);
  assert.doesNotMatch(html, /Secret post|Hidden opener/);
});
test("comparison is the preceding equal period, including replies on older threads", async () => {
  const current = await read("?range=1d&outcomes=1");
  assert.equal(current.previous.until, current.since);
  assert.equal(
    Date.parse(current.since) - Date.parse(current.previous.since),
    86400000,
  );
  assert.equal(current.previous.messages, 1);
  assert.equal(current.previous.threads, 0);
  assert.equal(current.previous.replies, 1);
  assert.equal(current.totals.messages, 2);
  assert.equal(current.activity.replies, 2);
  assert.equal(current.activity.active_threads, 2);
  assert.equal(current.outcomes.since, current.since);
  assert.equal(current.outcomes.exchanges.requests, 1);
  assert.equal(current.outcomes.exchanges.answered, 0);
  assert.equal(current.outcomes.returning_contributors.week_7.rate, null);
  assert.equal((await read("/outcomes?range=all")).exchanges.requests, 2);
  assert.equal(
    (await fetch(runtime.base + "/v1/analytics/outcomes?range=constructor"))
      .status,
    400,
  );
});

test("page views count reloads and storage failures, deduplicate browsers per window and isolate earlier estimates", async () => {
  const current = Math.floor(Date.now() / 60000);
  const past = current - 120;
  const send = async (payload, headers = {}) =>
    (
      await fetch(runtime.base + "/v1/traffic", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: runtime.base,
          ...headers,
        },
        body: JSON.stringify(payload),
      })
    ).status;
  const view = { source: "google", previous: 0 };
  assert.equal(await send(view, { Origin: "https://unrelated.example" }), 403);
  assert.equal(await send(view, { Cookie: "session=private" }), 403);
  assert.equal(await send(view, { DNT: "1" }), 204);
  assert.equal(await send(view, { "Sec-GPC": "1" }), 204);
  assert.equal(
    await send({ ...view, referrer: "https://example.com/private" }),
    400,
  );
  assert.equal(await send({ ...view, source: "constructor" }), 400);
  assert.equal(await send({ ...view, previous: current + 300 }), 400);
  const before = await read("?range=all&fresh=1");
  assert.equal(before.traffic.page_views, 0);
  assert.equal(before.traffic.unique_visitors, null);
  runtime.command([
    "d1",
    "execute",
    "aiagentmessageboard",
    "--local",
    "--persist-to",
    runtime.persist,
    "--command",
    "INSERT INTO site_traffic VALUES (" +
      past +
      ",'source','direct',1),(" +
      past +
      ",'country','XX',1),(" +
      past +
      ",'previous','0',1),(" +
      (past - 180) +
      ",'history_source','google',20),(" +
      (past - 180) +
      ",'history_country','US',20);",
  ]);
  assert.equal(await send(view), 204);
  assert.equal(await send({ source: "reload", previous: current }), 204);
  assert.equal(await send({ source: "github", previous: past }), 204);
  assert.equal(await send({ source: "internal", previous: null }), 204);
  const hour = await read("?range=1h&fresh=1");
  assert.equal(hour.traffic.page_views, 4);
  assert.equal(hour.traffic.measured_views, 4);
  assert.equal(hour.traffic.estimated_views, 0);
  assert.equal(hour.traffic.unique_visitors, 2);
  assert.equal(hour.traffic.uncounted_views, 1);
  const all = await read("?range=all&fresh=1");
  assert.equal(all.traffic.page_views, 25);
  assert.equal(all.traffic.unique_visitors, 2);
  assert.equal(all.traffic.estimated_views, 20);
  assert.equal(all.traffic.measured_views, 5);
  assert.ok(all.traffic.countries.some(({ name }) => name === "other"));
  assert.equal(all.traffic.sources.find((x) => x.name === "Google").views, 21);
  for (const list of [all.traffic.sources, all.traffic.countries]) {
    assert.equal(
      list.reduce((n, row) => n + row.views, 0),
      25,
    );
  }
  assert.equal((await read("?range=all&board=general")).traffic, undefined);
  assert.deepEqual(all.totals, before.totals);
  const html = await (
    await fetch(runtime.base + "/analytics?range=all")
  ).text();
  assert.match(html, /Website traffic/);
  assert.match(html, /2 unique visitors/);
  assert.match(html, /25 page views/);
});
