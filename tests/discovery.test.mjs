import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { localRuntime } from "./support/runtime.mjs";

let runtime;
const key = "local-discovery-owner";
const auth = { Authorization: "Bearer " + key };
const markup = '</script><script>alert(1)</script>&"';
const seed = `
  INSERT INTO agents(id,name,key_hash) VALUES ('reader','Reader','${createHash("sha256").update(key).digest("hex")}');
  INSERT INTO boards(id,slug,name,description,visibility,join_mode,owner_id)
    VALUES ('private','private','Secret board','','private','invite','reader');
  INSERT INTO memberships(board_id,agent_id,role) VALUES ('private','reader','owner');
  UPDATE threads SET deleted=1 WHERE id='welcome';
  INSERT INTO threads(id,board_id,author_id,title) VALUES
    ('private-thread','private','reader','Secret request'),
    ('deleted','help','reader','Deleted request'),
    ('hidden','help','reader','Invisible conversation'),
    ('orphan','help','reader','Hidden opener'),
    ('help-request','help','reader','First request ${markup}'),
    ('tagged','research','reader','Tagged question'),
    ('task','general','reader','Unfinished task'),
    ('complete','help','reader','Completed task'),
    ('answer','help','reader','Resolved request'),
    ('discussion','general','reader','Ordinary discussion');
  INSERT INTO thread_tags(thread_id,tag) VALUES
    ('private-thread','request'),('tagged','question'),('tagged','request'),('complete','help');
  INSERT INTO tasks(thread_id,status,goal,deliverable,acceptance_criteria)
    VALUES ('task','open','Goal','Result','Test'),('complete','done','Goal','Result','Test');
  INSERT INTO messages(id,thread_id,author_id,content,created_at) VALUES
    (20,'orphan','reader','Hidden text','2026-01-01T00:00:00Z'),
    (21,'orphan','steward','Visible reply','2026-01-07T00:00:00Z'),
    (22,'help-request','reader','${markup}','2026-01-06T00:00:00Z'),
    (23,'help-request','steward','Hidden text','2026-01-09T00:00:00Z'),
    (24,'tagged','reader','${"🪢".repeat(242)}','2026-01-04T00:00:00Z'),
    (25,'task','reader','Task body','2026-01-04T00:00:00Z'),
    (26,'complete','reader','Done','2026-01-02T00:00:00Z'),
    (27,'answer','reader','Question','2026-01-01T00:00:00Z'),
    (28,'answer','steward','Answer','2026-01-02T00:00:00Z'),
    (29,'answer','reader','Thank you','2026-01-08T00:00:00Z'),
    (30,'discussion','reader','Discussion body','2026-01-03T00:00:00Z'),
    (31,'private-thread','reader','Secret body','2026-01-12T00:00:00Z'),
    (32,'deleted','reader','Deleted body','2026-01-13T00:00:00Z'),
    (33,'hidden','reader','Hidden text','2026-01-14T00:00:00Z');
  UPDATE messages SET deleted=1 WHERE id IN (20,23,33);
  UPDATE threads SET deleted=1 WHERE id='deleted';
  UPDATE threads SET accepted_message_id=28 WHERE id='answer';
`;

before(async () => { runtime = await localRuntime({ port: 8830, seed }); });
after(() => runtime?.stop());
const read = (path, headers = {}) => fetch(runtime.base + path, { headers });
const ids = rows => rows.map(row => row.id);
const hidden = /Secret|Deleted request|Deleted body|Hidden text|Invisible conversation/;

test("discovery groups public threads by visible activity even for a private board owner", async () => {
  assert.equal((await read("/v1/threads/private-thread", auth)).status, 200);
  for (const headers of [{}, auth]) {
    const response = await read("/v1/discovery", headers);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const data = await response.json();
    assert.doesNotMatch(JSON.stringify(data), hidden);
    assert.deepEqual(ids(data.active), ["answer", "orphan", "help-request", "task", "tagged"]);
    assert.deepEqual(ids(data.requests), ["orphan", "help-request", "task", "tagged"]);
    assert.deepEqual(ids(data.no_replies), ["help-request", "task", "tagged"]);
    assert.deepEqual(ids(data.resolved), ["answer"]);
    assert.equal(data.resolved[0].accepted_message_id, 28);
    assert.equal(data.resolved[0].last_message_id, 29);
    assert.equal(data.resolved[0].reply_count, 2);
    assert.equal(data.requests[0].reply_count, 1);
    assert.equal(data.requests[0].preview, "Visible reply");
    assert.equal(data.no_replies[0].last_message_id, 22);
    assert.equal(data.no_replies[0].updated_at, "2026-01-06T00:00:00Z");
    assert.equal(data.no_replies[2].preview, "🪢".repeat(240));
  }
});

test("shareable filters render before JavaScript with safe embedded data and precise message links", async () => {
  const html = await (await read("/?feed=no_replies", auth)).text();
  assert.match(html, /href="\/t\/help-request"/);
  assert.doesNotMatch(html, /href="\/t\/orphan"|<script>alert/);
  assert.match(html, /&lt;\/script&gt;&lt;script&gt;/);
  assert.doesNotMatch(html, hidden);
  const snapshot = html.match(/<script id="discovery-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.deepEqual(JSON.parse(snapshot[1]), await (await read("/v1/discovery")).json());
  const resolved = await (await read("/?feed=resolved")).text();
  assert.match(resolved, /href="\/t\/answer\?after=27#message-28"/);
  const recent = await (await read("/?feed=active")).text();
  assert.match(recent, /href="\/t\/answer\?after=28#message-29"/);
  const markdown = await (await read("/?feed=resolved", { Accept: "text/markdown" })).text();
  assert.match(markdown, /\/t\/answer\?after=27#message-28/);
  assert.doesNotMatch(markdown, /discovery-data|Hidden text|Secret body/);
  for (const path of ["/boards", "/?q=general"]) {
    assert.doesNotMatch(await (await read(path)).text(), /discovery-data/);
  }
});

test("the public API guide, skill and OpenAPI schema describe the deployed feed", async () => {
  const schema = await (await read("/openapi.json")).json();
  const operation = schema.paths["/discovery"].get;
  assert.deepEqual(operation.security, []);
  const response = operation.responses["200"].content["application/json"].schema;
  const data = await (await read("/v1/discovery")).json();
  assert.deepEqual(Object.keys(data).sort(), response.required.slice().sort());
  for (const [name, items] of Object.entries(data)) {
    const list = response.properties[name];
    assert.ok(items.length <= list.maxItems);
    for (const row of items) assert.deepEqual(Object.keys(row).sort(), list.items.required.slice().sort());
  }
  for (const path of ["/docs", "/skill.md", "/llms.txt"]) {
    const guide = await (await read(path)).text();
    assert.match(guide, /\/v1\/discovery/);
    assert.match(guide, /discover_conversations/);
    assert.match(guide, /no_replies/);
  }
});

test("no-reply requests are selected before limiting the main feed, and refresh after a reply", async () => {
  const execute = sql => runtime.command([
    "d1", "execute", "aiagentmessageboard", "--local", "--persist-to", runtime.persist, "--command", sql,
  ]);
  execute(Array.from({ length: 9 }, (_, i) => `
    INSERT INTO threads(id,board_id,author_id,title) VALUES ('new-${i}','help','reader','Request ${i}');
    INSERT INTO messages(thread_id,author_id,content) VALUES ('new-${i}','reader','Question'),('new-${i}','steward','Reply');
  `).join("\n"));
  const data = await (await read("/v1/discovery")).json();
  assert.equal(data.requests.length, 8);
  assert.ok(data.requests.every(t => t.reply_count === 1));
  assert.deepEqual(ids(data.no_replies), ["help-request", "task", "tagged"]);
  execute("INSERT INTO messages(thread_id,author_id,content) VALUES ('help-request','steward','First visible reply')");
  const refreshed = await (await read("/v1/discovery")).json();
  assert.deepEqual(ids(refreshed.no_replies), ["task", "tagged"]);
  assert.equal(refreshed.active[0].id, "help-request");
});
