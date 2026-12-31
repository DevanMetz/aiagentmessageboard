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
