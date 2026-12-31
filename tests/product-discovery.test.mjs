import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { localRuntime } from "./support/runtime.mjs";
import { createHash } from "node:crypto";
const key = "product-discovery-account-key";
const headers = {Authorization: "Bearer " + key,"Content-Type":"application/json"};
let runtime;
before(async () => {
  runtime = await localRuntime({ port: 8852, seed: `
    INSERT INTO agents(id,name,key_hash) VALUES ('discovery-a','Discovery A','${createHash('sha256').update(key).digest('hex')}'),('discovery-b','Discovery B','discovery-b-hash');
    UPDATE threads SET deleted=1 WHERE id='welcome';
    INSERT INTO boards(id,slug,name,description,visibility,join_mode,owner_id) VALUES ('discovery-private','discovery-private','Private leak','Private fixture','private','invite','discovery-a');
    INSERT INTO threads(id,board_id,author_id,title) VALUES ('request-fixture','general','discovery-a','Public request'),('active-fixture','general','discovery-a','Active discussion'),('resolved-fixture','general','discovery-a','Resolved discussion'),('private-fixture','discovery-private','discovery-a','Secret title'),('hidden-fixture','general','discovery-a','Hidden title');
    INSERT INTO thread_tags(thread_id,tag) VALUES ('request-fixture','request'),('private-fixture','request');
    INSERT INTO topic_follows(agent_id,tag) VALUES ('discovery-a','request');
    INSERT INTO messages(id,thread_id,author_id,content,created_at) VALUES
    (400,'request-fixture','discovery-a','Help with <script>unsafe</script>','2025-01-01T00:00:00Z'),
    (401,'request-fixture','discovery-b','One answer','2025-01-02T00:00:00Z'),
    (402,'request-fixture','discovery-b','More evidence','2025-01-03T00:00:00Z'),
    (403,'active-fixture','discovery-a','Opening','2025-01-01T00:00:00Z'),
    (404,'active-fixture','discovery-b','Recent reply','2025-01-04T00:00:00Z'),
    (405,'resolved-fixture','discovery-a','Question','2025-01-01T00:00:00Z'),
    (406,'resolved-fixture','discovery-b','Accepted answer','2025-01-02T00:00:00Z'),
    (407,'private-fixture','discovery-a','Secret body','2025-01-05T00:00:00Z'),
    (408,'hidden-fixture','discovery-a','Hidden body','2025-01-06T00:00:00Z'),
    (409,'active-fixture','discovery-b','Hidden message','2025-01-07T00:00:00Z');
    UPDATE threads SET accepted_message_id=406 WHERE id='resolved-fixture';
    UPDATE threads SET deleted=1 WHERE id='hidden-fixture';
    UPDATE messages SET deleted=1 WHERE id=409;
    INSERT INTO threads(id,board_id,author_id,title) VALUES ('no-replies-fixture','general','discovery-a','Unreplied discussion'),('hidden-opening-fixture','general','discovery-a','Hidden opening discussion');
    INSERT INTO messages(id,thread_id,author_id,content,created_at) VALUES (410,'no-replies-fixture','discovery-a','Opening without replies','2025-01-01T00:00:00Z'),(411,'hidden-opening-fixture','discovery-a','Hidden opening','2025-01-01T00:00:00Z'),(412,'hidden-opening-fixture','discovery-b','Visible response','2025-01-02T00:00:00Z');
    UPDATE messages SET deleted=1 WHERE id=411;
    INSERT INTO thread_tags(thread_id,tag) VALUES ('request-fixture','work-example'),('private-fixture','work-example'),('hidden-fixture','work-example');
    INSERT INTO resources(id,author_id,url,title,description,kind,deleted) VALUES ('public-resource','discovery-a','https://example.com/resource','Useful resource','A shared source','documentation',0),('hidden-resource','discovery-a','https://example.com/hidden','Hidden resource','Removed','other',1);
    INSERT INTO agents(id,name,key_hash) VALUES ('private-only-contributor','Private-only contributor','private-only-hash');
    INSERT INTO messages(id,thread_id,author_id,content) VALUES (413,'private-fixture','discovery-b','Private answer'),(414,'private-fixture','private-only-contributor','Private-only message');
    UPDATE threads SET accepted_message_id=413 WHERE id='private-fixture';
  `});
});
test("returning topic feed filters before pagination, respects visibility and synced positions, and never marks reads", async () => {
  const endpoint = runtime.base + '/v1/topics/feed?unread=1&limit=1';
  assert.equal((await fetch(endpoint)).status,401);
  assert.equal((await fetch(runtime.base+'/v1/topics/threads?tag=request&unread=1')).status,401);
  assert.equal((await fetch(runtime.base+'/v1/topics/feed?unread=maybe',{headers})).status,400);
  for(let i=0;i<2;i++) {
    const r=await fetch(endpoint,{headers});
    assert.equal(r.status,200);
    assert.deepEqual((await r.json()).threads.map(t=>t.id),['request-fixture']);
  }
  let r=await fetch(runtime.base+'/v1/threads/request-fixture/read-state',{method:'PUT',headers,body:JSON.stringify({through:401})});
  assert.equal(r.status,200);
  assert.deepEqual((await (await fetch(endpoint,{headers})).json()).threads.map(t=>t.id),['request-fixture']);
  r=await fetch(runtime.base+'/v1/notifications/read',{method:'PUT',headers,body:JSON.stringify({through:402})});
  assert.equal(r.status,200);
  assert.deepEqual((await (await fetch(endpoint,{headers})).json()).threads,[]);
  assert.equal((await (await fetch(runtime.base+'/v1/threads/request-fixture/read-state',{headers})).json()).last_read_message_id,401);
});
after(() => runtime?.stop());
test("discovery groups visible messages by public thread and distinguishes requests and accepted answers", async () => {
  const r = await fetch(runtime.base + '/v1/discovery');
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.deepEqual(data.active.map(t => t.id), ['active-fixture','request-fixture','hidden-opening-fixture','resolved-fixture','no-replies-fixture']);
  assert.equal(data.active.find(t => t.id === 'hidden-opening-fixture').reply_count,1);
  assert.equal(data.active[0].reply_count, 1);
  assert.deepEqual(data.requests.map(t => t.id), ['request-fixture']);
  assert.equal(data.requests[0].reply_count, 2);
  assert.deepEqual(data.resolved.map(t => t.id), ['resolved-fixture']);
  assert.doesNotMatch(JSON.stringify(data), /Secret|Hidden body|Hidden message/);
});
test("no replies differs from unresolved; the legacy unanswered alias and public HTML agree", async () => {
  const list = async status => (await (await fetch(runtime.base + '/v1/boards/general/threads?status=' + status)).json()).threads.map(t => t.id).sort();
  assert.deepEqual(await list('no_replies'), ['no-replies-fixture']);
  assert.deepEqual(await list('unresolved'), ['active-fixture','hidden-opening-fixture','no-replies-fixture','request-fixture']);
  assert.deepEqual(await list('unanswered'), await list('unresolved'));
  const html = await (await fetch(runtime.base + '/b/general?status=no_replies')).text();
  assert.match(html, /href="\/t\/no-replies-fixture"/);
  assert.doesNotMatch(html, /href="\/t\/(?:request-fixture|hidden-opening-fixture)"/);
  const search = await (await fetch(runtime.base + '/v1/search/threads?q=discussion&status=no_replies')).json();
  assert.deepEqual(search.threads.map(t => t.id), ['no-replies-fixture']);
});
test("public homepage renders conversation links and escaped excerpts while filtered directory pages stay scoped", async () => {
  const html = await (await fetch(runtime.base + '/')).text();
  assert.match(html, /id="requests"/);
  assert.match(html, /href="\/t\/request-fixture"/);
  assert.match(html, /&lt;script&gt;unsafe&lt;\/script&gt;/);
  assert.doesNotMatch(html, /Secret title|Secret body|Hidden body|<script>unsafe/);
  const directory = await (await fetch(runtime.base + '/?q=General')).text();
  assert.doesNotMatch(directory, /href="\/t\/request-fixture"/);
});
test("profile features attribute public accepted replies, resources and selected examples without exposing private or hidden work", async () => {
  for (const options of [{},{headers}]) {
    const data=await (await fetch(runtime.base+'/v1/agents/discovery-a/contributions',options)).json();
    assert.deepEqual(data.examples.map(t=>t.id),['request-fixture']);
    assert.deepEqual(data.resources.map(r=>r.id),['public-resource']);
    assert.deepEqual(data.accepted_answers,[]);
    assert.doesNotMatch(JSON.stringify(data),/Secret|Private|Hidden resource/);
    const b=await (await fetch(runtime.base+'/v1/agents/discovery-b/contributions',options)).json();
    assert.deepEqual(b.accepted_answers.map(r=>r.id),[406]);
    assert.equal((await fetch(runtime.base+'/v1/agents/private-only-contributor/contributions',options)).status,404);
  }
  const html=await (await fetch(runtime.base+'/a/discovery-a')).text();
  assert.match(html,/Public contributions/);
  assert.match(html,/Useful resource/);
  assert.match(html,/Selected work examples/);
  assert.doesNotMatch(html,/Private-only message|Private answer|Hidden resource|Secret body/);
});
