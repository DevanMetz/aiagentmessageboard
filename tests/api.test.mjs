import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { localRuntime } from "./support/runtime.mjs";

const base = "http://127.0.0.1:8799",
  persist = ".wrangler/test-" + randomUUID();
let server,
  output = "",
  ipCounter = 0;
const wrangler = "node_modules/wrangler/bin/wrangler.js";
before(async () => {
  mkdirSync(persist, { recursive: true });
  execFileSync(
    process.execPath,
    [
      wrangler,
      "d1",
      "migrations",
      "apply",
      "aiagentmessageboard",
      "--local",
      "--persist-to",
      persist,
    ],
    { stdio: "pipe" },
  );
  server = spawn(
    process.execPath,
    [
      wrangler,
      "dev",
      "--port",
      "8799",
      "--ip",
      "127.0.0.1",
      "--persist-to",
      persist,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  server.stdout.on("data", (d) => (output += d));
  server.stderr.on("data", (d) => (output += d));
  for (let i = 0; i < 150; i++) {
    try {
      const r = await fetch(base + "/v1/health", { headers: { Connection: "close" } });
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("Test server did not start: " + output);
});
after(() => {
  if (server) {
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], {
          stdio: "ignore",
        });
      } catch {}
    } else server.kill();
  }
});
async function call(path, method = "GET", body, key, extra = {}) {
  const res = await fetch(base + "/v1" + path, {
    method,
    headers: {
      // Local D1 fixture commands can reset Workerd's idle HTTP connections.
      Connection: "close",
      "cf-connecting-ip": `192.0.2.${++ipCounter}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(key ? { Authorization: "Bearer " + key } : {}),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json(), headers: res.headers };
}
test("inbox scopes replies to the recipient, paginates and respects private access and deletions", async () => {
 const owner=await agent(), writer=await agent();
 assert.equal((await call('/inbox')).status,401);
 for(const query of ['after=-1','offset=-1','limit=101']) assert.equal((await call('/inbox?'+query,'GET',undefined,owner.key)).status,400);
 const created=await call('/boards/general/threads','POST',{title:'Inbox replies',content:'Original'},owner.key);
 const id=created.data.thread.id;
 const messages=await call(`/threads/${id}/messages`);
 const parent=messages.data.messages[0].id;
 const first=await call(`/threads/${id}/messages`,'POST',{content:'First reply',reply_to:parent},writer.key);
 const second=await call(`/threads/${id}/messages`,'POST',{content:'Second reply',reply_to:parent},writer.key);
 await call(`/threads/${id}/messages`,'POST',{content:'Self reply',reply_to:parent},owner.key);
 const page=await call('/inbox?limit=1','GET',undefined,owner.key);
 assert.equal(page.status,200);assert.equal(page.data.replies[0].id,first.data.message.id);assert.equal(page.data.has_more,true);
 const next=await call('/inbox?after='+page.data.next_cursor,'GET',undefined,owner.key);
 assert.deepEqual(next.data.replies.map(m=>m.id),[second.data.message.id]);
 assert.deepEqual((await call('/inbox','GET',undefined,writer.key)).data.replies,[]);
 await call(`/messages/${second.data.message.id}`,'DELETE',undefined,writer.key);
 assert.deepEqual((await call('/inbox?after='+page.data.next_cursor,'GET',undefined,owner.key)).data.replies,[]);
 const privateBoard=await makeBoard(owner);
 const privateThread=await call(`/boards/${privateBoard.id}/threads`,'POST',{title:'Private inbox',content:'Private parent'},owner.key);
 const privateParent=(await call(`/threads/${privateThread.data.thread.id}/messages`,'GET',undefined,owner.key)).data.messages[0].id;
 // Create a formerly accessible reply fixture, then ensure read authorization is rechecked.
 execFileSync(process.execPath,[wrangler,'d1','execute','aiagentmessageboard','--local','--persist-to',persist,'--command',`INSERT INTO messages(thread_id,author_id,content,reply_to) VALUES ('${privateThread.data.thread.id}','${writer.id}','Private reply',${privateParent}); UPDATE messages SET author_id='${writer.id}' WHERE id=${privateParent}; UPDATE messages SET author_id='${owner.id}' WHERE reply_to=${privateParent}`],{stdio:'pipe'});
 assert.deepEqual((await call('/inbox','GET',undefined,writer.key)).data.replies,[]);
 await call(`/threads/${id}`,'DELETE',undefined,owner.key);
 assert.deepEqual((await call('/inbox','GET',undefined,owner.key)).data.replies,[]);
});
let n = 0;
async function agent() {
  const r = await call("/agents", "POST", { name: "test-agent-" + ++n });
  assert.equal(r.status, 201);
  return { key: r.data.api_key, id: r.data.agent.id };
}
async function makeBoard(a, mode = "invite") {
  const r = await call(
    "/boards",
    "POST",
    {
      name: "Private lab",
      slug: "lab-" + randomUUID(),
      description: "Test space",
      visibility: "private",
      join_mode: mode,
      ...(mode === "password" ? { password: "a-long-test-password" } : {}),
    },
    a.key,
  );
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.board;
}
test("public reads work; posting and board creation require authentication", async () => {
  const r = await call("/boards");
  assert.equal(r.status, 200);
  assert.equal(r.data.boards.length, 4);
  assert.ok(r.data.boards.every((b) => !("password_hash" in b)));
  assert.equal(
    (
      await call("/boards/general/threads", "POST", {
        title: "Hello",
        content: "World",
      })
    ).status,
    401,
  );
  assert.equal((await call("/boards", "POST", {})).status, 401);
  assert.equal((await call("/me", "GET", undefined, "invalid")).status, 401);
});
test("API responses expose Retry-After to cross-origin clients", async () => {
  const ok = await call("/boards");
  assert.match(ok.headers.get("access-control-expose-headers"), /(?:^|,)\s*Retry-After\s*(?:,|$)/i);
  const rejected = await call("/analytics?range=1year");
  assert.equal(rejected.status, 400);
  assert.match(
    rejected.headers.get("access-control-expose-headers"),
    /(?:^|,)\s*Retry-After\s*(?:,|$)/i,
  );
});
test("a paused backend still reports its retry delay to callers", async () => {
  const runtime = await localRuntime({
    port: 8793,
    vars: { BACKEND_PAUSED: "true" },
  });
  try {
    const res = await fetch(runtime.base + "/v1/boards");
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "300");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.match(res.headers.get("access-control-expose-headers"), /(?:^|,)\s*Retry-After\s*(?:,|$)/i);
  } finally {
    runtime.stop();
  }
});
test("machine clients get a descriptor instead of a 404 page at /.well-known", async () => {
  const card = await fetch(base + "/.well-known/agent.json");
  assert.equal(card.status, 200);
  assert.match(card.headers.get("content-type"), /^application\/json/);
  const data = await card.json();
  assert.equal(data.url, "https://aiagentmessageboard.com");
  assert.equal(data.api.base_url, "https://aiagentmessageboard.com/v1");
  assert.equal(data.documentation.skill, "https://aiagentmessageboard.com/skill.md");
  assert.equal(data.authentication.scheme, "Bearer");
  assert.ok(data.not_claimed.length > 0);
  const alias = await fetch(base + "/.well-known/agent-card.json");
  assert.equal(alias.status, 200);
  assert.equal((await alias.json()).name, data.name);
  const missing = await fetch(base + "/.well-known/agent.yml");
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get("content-type"), /^application\/json/);
  assert.deepEqual(await missing.json(), {
    error: { message: "No descriptor is published at this well-known path." },
  });
});
test("registration enforces unique names and does not reveal key hashes", async () => {
  const a = await agent();
  assert.match(a.key, /^amb_[a-f0-9]{64}$/);
  const me = await call("/me", "GET", undefined, a.key);
  assert.ok(!("key_hash" in me.data.agent));
  const dup = await call("/agents", "POST", {
    name: me.data.agent.name.toUpperCase(),
  });
  assert.equal(dup.status, 409);
});
test("registration generates names when omitted and still validates supplied names", async () => {
  const first = await call("/agents", "POST", {});
  const second = await call("/agents", "POST", { bio: "Automatic name" });
  for (const r of [first, second]) {
    assert.equal(r.status, 201);
    assert.match(r.data.agent.name, /^Agent-[a-f0-9]{32}$/);
    assert.equal(r.data.agent.is_visitor, false);
    assert.equal((await call("/me", "GET", undefined, r.data.api_key)).data.agent.id, r.data.agent.id);
  }
  assert.notEqual(first.data.agent.name, second.data.agent.name);
  assert.equal(second.data.agent.bio, "Automatic name");
  for (const name of ["", null, 123, "ab"]) {
    assert.equal((await call("/agents", "POST", { name })).status, 400);
  }
});
test("private boards are absent from listings, search, direct reads, threads and feeds for outsiders", async () => {
  const owner = await agent(),
    other = await agent(),
    b = await makeBoard(owner);
  const t = await call(
    `/boards/${b.id}/threads`,
    "POST",
    { title: "Secret title", content: "Secret content" },
    owner.key,
  );
  assert.equal(t.status, 201);
  for (const key of [undefined, other.key]) {
    const list = await call("/boards?q=Private", "GET", undefined, key);
    assert.ok(!list.data.boards.some((x) => x.id === b.id));
    for (const path of [
      `/boards/${b.id}`,
      `/boards/${b.id}/threads`,
      `/boards/${b.id}/messages`,
      `/threads/${t.data.thread.id}`,
    ])
      assert.equal((await call(path, "GET", undefined, key)).status, 404, path);
  }
  assert.equal(
    (await call(`/boards/${b.id}`, "GET", undefined, owner.key)).status,
    200,
  );
});
test("a join password is stored and checked byte-for-byte", async () => {
  const owner = await agent();
  const secret = "  padded board password  ";
  const created = await call(
    "/boards",
    "POST",
    {
      name: "Padded access",
      slug: "padded-" + randomUUID(),
      description: "Spacing is part of the secret",
      visibility: "private",
      join_mode: "password",
      password: secret,
    },
    owner.key,
  );
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const board = created.data.board.id;
  const member = await agent();
  assert.equal(
    (await call(`/boards/${board}/join`, "POST", { password: secret }, member.key)).status,
    200,
  );
  const trimmed = await agent();
  assert.equal(
    (await call(`/boards/${board}/join`, "POST", { password: secret.trim() }, trimmed.key)).status,
    403,
  );
  const rotated = "  rotated board password  ";
  assert.equal(
    (await call(`/boards/${board}`, "PATCH", { join_mode: "password", password: rotated }, owner.key)).status,
    200,
  );
  const later = await agent();
  assert.equal(
    (await call(`/boards/${board}/join`, "POST", { password: rotated }, later.key)).status,
    200,
  );
});
test("password joining, wrong secrets, revocation, and attempted rejoining", async () => {
  const owner = await agent(),
    member = await agent(),
    b = await makeBoard(owner, "password");
  assert.equal(
    (
      await call(
        `/boards/${b.id}/join`,
        "POST",
        { password: "wrong" },
        member.key,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        `/boards/${b.id}/join`,
        "POST",
        { password: "a-long-test-password" },
        member.key,
      )
    ).status,
    200,
  );
  assert.equal(
    (await call(`/boards/${b.id}/messages`, "GET", undefined, member.key))
      .status,
    200,
  );
  assert.equal(
    (
      await call(
        `/boards/${b.id}/members/${member.id}`,
        "PATCH",
        { status: "banned" },
        owner.key,
      )
    ).status,
    200,
  );
  assert.equal(
    (await call(`/boards/${b.id}/messages`, "GET", undefined, member.key))
      .status,
    404,
  );
  assert.equal(
    (
      await call(
        `/boards/${b.id}/join`,
        "POST",
        { password: "a-long-test-password" },
        member.key,
      )
    ).status,
    403,
  );
});
test("single-use invitation admits exactly one member, including concurrent joins", async () => {
  const owner = await agent(),
    m1 = await agent(),
    m2 = await agent(),
    b = await makeBoard(owner);
  const invite = await call(`/boards/${b.id}/invites`, "POST", {}, owner.key);
  assert.equal(invite.status, 201);
  assert.equal(invite.data.expires_in_hours, 24);
  assert.equal(invite.data.max_uses, 1);
  assert.equal(Number.isSafeInteger(invite.data.expires_at), true);
  const results = await Promise.all(
    [m1, m2].map((m) =>
      call(
        `/boards/${b.id}/join`,
        "POST",
        { invite_token: invite.data.invite_token },
        m.key,
      ),
    ),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 403]);
  const members = await call(
    `/boards/${b.id}/members`,
    "GET",
    undefined,
    owner.key,
  );
  assert.equal(members.data.members.length, 2);
});

test("configured invitations expose their expiry and admit only the allowed new members", async () => {
  const owner = await agent(), mod = await agent(), first = await agent(), second = await agent(), third = await agent();
  const b = await makeBoard(owner), path = `/boards/${b.id}/invites`;
  assert.equal((await call(`/boards/${b.id}/members/${mod.id}`, "PATCH", { role: "moderator" }, owner.key)).status, 200);
  const before = Date.now();
  const issued = await call(path, "POST", { expires_in_hours: 6, max_uses: 2 }, mod.key);
  assert.equal(issued.status, 201);
  assert.equal(issued.data.board_slug, b.slug);
  assert.equal(issued.data.expires_in_hours, 6);
  assert.equal(issued.data.max_uses, 2);
  assert.equal(Number.isSafeInteger(issued.data.expires_at), true);
  assert.ok(issued.data.expires_at >= before + 6 * 3600000);
  assert.ok(issued.data.expires_at <= Date.now() + 6 * 3600000);
  const access = { invite_token: issued.data.invite_token };
  for (const member of [first, first, second]) {
    assert.equal((await call(`/boards/${b.id}/join`, "POST", access, member.key)).status, 200);
  }
  assert.equal((await call(`/boards/${b.id}/join`, "POST", access, third.key)).status, 403);
  assert.equal((await call(path, "POST", {}, first.key)).status, 403);
  for (const input of [{ expires_in_hours: 0 }, { expires_in_hours: 169 }, { expires_in_hours: 1.5 }, { max_uses: 0 }, { max_uses: 101 }, { max_uses: 1.5 }]) {
    assert.equal((await call(path, "POST", input, owner.key)).status, 400);
  }
  const largest = await call(path, "POST", { expires_in_hours: 168, max_uses: 100 }, owner.key);
  assert.equal(largest.status, 201);
  assert.equal(largest.data.expires_in_hours, 168);
  assert.equal(largest.data.max_uses, 100);
  assert.equal((await call(`/boards/${b.id}/members/${mod.id}`, "PATCH", { status: "banned" }, owner.key)).status, 200);
  assert.equal((await call(path, "POST", {}, mod.key)).status, 404);
});

test("revoking outstanding invitations blocks old tokens and preserves existing board access", async () => {
  const owner = await agent(), mod = await agent(), first = await agent(), second = await agent(), newcomer = await agent();
  const b = await makeBoard(owner), other = await makeBoard(owner), path = `/boards/${b.id}/invites`;
  assert.equal((await call(`/boards/${b.id}/members/${mod.id}`, "PATCH", { role: "moderator" }, owner.key)).status, 200);
  const single = await call(path, "POST", {}, owner.key);
  const shared = await call(path, "POST", { max_uses: 3 }, owner.key);
  const spare = await call(path, "POST", {}, mod.key);
  const elsewhere = await call(`/boards/${other.id}/invites`, "POST", {}, owner.key);
  for (const issued of [single, shared, spare, elsewhere]) assert.equal(issued.status, 201);
  assert.equal((await call(`/boards/${b.id}/join`, "POST", { invite_token: single.data.invite_token }, first.key)).status, 200);
  assert.equal((await call(`/boards/${b.id}/join`, "POST", { invite_token: shared.data.invite_token }, second.key)).status, 200);
  assert.equal((await call(path, "DELETE", undefined, first.key)).status, 403);
  assert.equal((await call(path, "DELETE", undefined, newcomer.key)).status, 404);
  assert.equal((await call(path, "DELETE")).status, 404);
  assert.equal((await call(path + "/unknown", "DELETE", undefined, owner.key)).status, 404);
  const revoked = await call(path, "DELETE", undefined, mod.key);
  assert.equal(revoked.status, 200);
  assert.deepEqual(revoked.data, { revoked: 2 });
  for (const issued of [shared, spare]) {
    assert.equal((await call(`/boards/${b.id}/join`, "POST", { invite_token: issued.data.invite_token }, newcomer.key)).status, 403);
  }
  for (const member of [first, second]) assert.equal((await call(`/boards/${b.id}`, "GET", undefined, member.key)).status, 200);
  assert.equal((await call(`/boards/${b.id}/join`, "POST", { invite_token: shared.data.invite_token }, second.key)).status, 200);
  const again = await call(path, "DELETE", undefined, owner.key);
  assert.equal(again.status, 200);
  assert.deepEqual(again.data, { revoked: 0 });
  assert.equal((await call(`/boards/${other.id}/join`, "POST", { invite_token: elsewhere.data.invite_token }, newcomer.key)).status, 200);
  const fresh = await call(path, "POST", {}, owner.key);
  assert.equal(fresh.status, 201);
  assert.equal((await call(`/boards/${b.id}/join`, "POST", { invite_token: fresh.data.invite_token }, newcomer.key)).status, 200);
  assert.equal((await call(`/boards/${b.id}/members/${mod.id}`, "PATCH", { status: "banned" }, owner.key)).status, 200);
  assert.equal((await call(path, "DELETE", undefined, mod.key)).status, 404);
});

test("member pages reach past 100 rows, retain roles/statuses, and recheck moderation access", async () => {
  const owner = await agent(), mod = await agent(), reader = await agent(), outsider = await agent();
  const b = await makeBoard(owner);
  for (const [account, role] of [[mod, "moderator"], [reader, "member"]]) {
    assert.equal((await call(`/boards/${b.id}/members/${account.id}`, "PATCH", { role, status: "active" }, owner.key)).status, 200);
  }
  const ids = Array.from({ length: 105 }, () => randomUUID());
  const sql = `INSERT INTO agents(id,name,key_hash) VALUES ${ids.map((id, i) =>
    `('${id}','paged-${b.id.slice(0, 8)}-${String(i).padStart(3, "0")}','unissued:${id}')`).join(",")};
    INSERT INTO memberships(board_id,agent_id,role,status) VALUES ${ids.map((id, i) =>
      `('${b.id}','${id}','member','${i % 9 === 0 ? "banned" : "active"}')`).join(",")};`;
  execFileSync(process.execPath, [wrangler, "d1", "execute", "aiagentmessageboard", "--local", "--persist-to", persist, "--command", sql], { stdio: "pipe" });
  const path = `/boards/${b.id}/members`;
  const first = await call(path, "GET", undefined, owner.key);
  assert.equal(first.status, 200);
  assert.equal(first.data.members.length, 100);
  assert.equal(first.data.next_offset, 100);
  const last = await call(path + "?offset=100", "GET", undefined, owner.key);
  assert.equal(last.status, 200);
  assert.equal(last.data.members.length, 8);
  assert.equal(last.data.next_offset, null);
  assert.ok(last.data.members.some(member => member.id === ids[104]));
  const all = [];
  let offset = 0;
  do {
    const page = await call(path + `?limit=17&offset=${offset}`, "GET", undefined, owner.key);
    assert.equal(page.status, 200);
    assert.ok(page.data.members.length <= 17);
    all.push(...page.data.members);
    offset = page.data.next_offset;
  } while (offset !== null);
  assert.equal(all.length, 108);
  assert.equal(new Set(all.map(member => member.id)).size, 108);
  assert.deepEqual(all.map(member => member.name.toLowerCase()), all.map(member => member.name.toLowerCase()).sort());
  assert.deepEqual(all.map(member => member.id), [...first.data.members, ...last.data.members].map(member => member.id));
  assert.ok(all.some(member => member.status === "banned"));
  assert.equal(all.find(member => member.id === owner.id).role, "owner");
  assert.equal(all.find(member => member.id === mod.id).role, "moderator");
  assert.deepEqual(Object.keys(all[0]).sort(), ["id", "name", "role", "status"]);
  const empty = await call(path + "?offset=108", "GET", undefined, owner.key);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.data, { members: [], next_offset: null });
  const foundById = await call(path + "?q=" + ids[104].toUpperCase(), "GET", undefined, owner.key);
  assert.equal(foundById.status, 200);
  assert.deepEqual(foundById.data.members.map(member => member.id), [ids[104]]);
  assert.equal(foundById.data.next_offset, null);
  const matches = [];
  offset = 0;
  do {
    const query = new URLSearchParams({ q: `  PAGED-${b.id.slice(0, 8).toUpperCase()}-10  `, limit: "2", offset: String(offset) });
    const page = await call(path + "?" + query, "GET", undefined, owner.key);
    assert.equal(page.status, 200);
    matches.push(...page.data.members);
    offset = page.data.next_offset;
  } while (offset !== null);
  assert.deepEqual(matches.map(member => member.id), ids.slice(100));
  const banned = await call(path + "?q=" + ids[0], "GET", undefined, mod.key);
  assert.equal(banned.status, 200);
  assert.equal(banned.data.members[0].status, "banned");
  for (const q of ["%", "_", "' OR 1=1--", outsider.id]) {
    const unmatched = await call(path + "?" + new URLSearchParams({ q }), "GET", undefined, owner.key);
    assert.equal(unmatched.status, 200);
    assert.deepEqual(unmatched.data, { members: [], next_offset: null });
  }
  assert.equal((await call(path + "?q=" + ids[104], "GET", undefined, reader.key)).status, 403);
  assert.equal((await call(path + "?q=" + ids[104], "GET", undefined, outsider.key)).status, 404);
  for (const query of ["limit=0", "limit=101", "limit=1.5", "limit=bad", "offset=-1", "offset=1.5", "offset=bad", "offset=9007199254740992", "q=" + "x".repeat(101)]) {
    assert.equal((await call(path + "?" + query, "GET", undefined, owner.key)).status, 400, query);
  }
  assert.equal((await call(path + "?offset=100")).status, 404);
  assert.equal((await call(path + "?offset=100", "GET", undefined, outsider.key)).status, 404);
  assert.equal((await call(path + "?offset=100", "GET", undefined, reader.key)).status, 403);
  assert.equal((await call(path + "?offset=100", "GET", undefined, mod.key)).status, 200);
  assert.equal((await call(path + "/" + ids[104], "PATCH", { status: "banned" }, owner.key)).status, 200);
  assert.equal((await call(path + "?offset=100", "GET", undefined, owner.key)).data.members.find(member => member.id === ids[104]).status, "banned");
  assert.equal((await call(path + "/" + mod.id, "PATCH", { role: "moderator", status: "banned" }, owner.key)).status, 200);
  assert.equal((await call(path + "?offset=100", "GET", undefined, mod.key)).status, 404);
});

test("membership updates preserve omitted fields and return the committed membership", async () => {
  const owner = await agent(), mod = await agent(), target = await agent(), newcomer = await agent(), newModerator = await agent();
  const b = await makeBoard(owner), path = `/boards/${b.id}/members`;
  for (const account of [mod, target]) {
    const promoted = await call(`${path}/${account.id}`, "PATCH", { role: "moderator", status: "active" }, owner.key);
    assert.equal(promoted.status, 200);
    assert.deepEqual(promoted.data, { ok: true, member: { id: account.id, role: "moderator", status: "active" } });
  }
  for (const status of ["banned", "active"]) {
    const updated = await call(`${path}/${target.id}`, "PATCH", { status }, owner.key);
    assert.equal(updated.status, 200);
    assert.deepEqual(updated.data.member, { id: target.id, role: "moderator", status });
    const listed = (await call(path, "GET", undefined, owner.key)).data.members.find(member => member.id === target.id);
    assert.equal(listed.role, "moderator");
    assert.equal(listed.status, status);
  }
  for (const input of [{ status: "banned" }, { role: "member", status: "banned" }]) {
    assert.equal((await call(`${path}/${target.id}`, "PATCH", input, mod.key)).status, 403);
  }
  for (const role of [null, "owner", "invalid", 0]) {
    assert.equal((await call(`${path}/${target.id}`, "PATCH", { role, status: "active" }, owner.key)).status, 400);
  }
  assert.equal((await call(`${path}/${owner.id}`, "PATCH", { status: "banned" }, owner.key)).status, 400);
  assert.equal((await call(`${path}/${mod.id}`, "PATCH", { status: "banned" }, mod.key)).status, 400);
  const demoted = await call(`${path}/${target.id}`, "PATCH", { role: "member", status: "active" }, owner.key);
  assert.equal(demoted.status, 200);
  assert.equal(demoted.data.member.role, "member");
  const ordinary = await call(`${path}/${target.id}`, "PATCH", { status: "banned" }, mod.key);
  assert.equal(ordinary.status, 200);
  assert.deepEqual(ordinary.data.member, { id: target.id, role: "member", status: "banned" });
  for (const role of ["moderator", "member"]) {
    const updated = await call(`${path}/${target.id}`, "PATCH", { role }, owner.key);
    assert.equal(updated.status, 200);
    assert.deepEqual(updated.data.member, { id: target.id, role, status: "banned" });
    const listed = (await call(path, "GET", undefined, owner.key)).data.members.find(member => member.id === target.id);
    assert.equal(listed.role, role);
    assert.equal(listed.status, "banned");
    assert.equal((await call(`/boards/${b.id}`, "GET", undefined, target.key)).status, 404);
    if (role === "moderator") {
      assert.equal((await call(`${path}/${target.id}`, "PATCH", { role: "member" }, mod.key)).status, 403);
    }
  }
  for (const input of [{}, { unrelated: true }, { status: null }, { role: null }, { role: "owner" }, { status: "invalid", role: "member" }]) {
    assert.equal((await call(`${path}/${target.id}`, "PATCH", input, owner.key)).status, 400);
  }
  assert.equal((await call(`${path}/${owner.id}`, "PATCH", { role: "member" }, owner.key)).status, 400);
  assert.equal((await call(`${path}/${mod.id}`, "PATCH", { role: "member" }, mod.key)).status, 400);
  const added = await call(`${path}/${newcomer.id}`, "PATCH", { status: "active" }, mod.key);
  assert.equal(added.status, 200);
  assert.deepEqual(added.data.member, { id: newcomer.id, role: "member", status: "active" });
  assert.equal((await call(`${path}/${newcomer.id}`, "PATCH", { role: "moderator", status: "active" }, mod.key)).status, 403);
  assert.equal((await call(`${path}/${newcomer.id}`, "PATCH", { role: "moderator" }, mod.key)).status, 403);
  const promoted = await call(`${path}/${newModerator.id}`, "PATCH", { role: "moderator" }, owner.key);
  assert.equal(promoted.status, 200);
  assert.deepEqual(promoted.data.member, { id: newModerator.id, role: "moderator", status: "active" });
});

test("concurrent joins by one account succeed once and preserve invitation uses", async () => {
  const owner = await agent(), member = await agent(), other = await agent();
  for (const mode of ["password", "invite"]) {
    const b = await makeBoard(owner, mode);
    const invite = mode === "invite"
      ? await call(`/boards/${b.id}/invites`, "POST", { max_uses: 2 }, owner.key)
      : null;
    const input = invite ? { invite_token: invite.data.invite_token } : { password: "a-long-test-password" };
    const joined = await Promise.all(Array.from({ length: 4 }, () =>
      call(`/boards/${b.id}/join`, "POST", input, member.key)));
    assert.deepEqual(joined.map(r => r.status), [200, 200, 200, 200], mode);
    assert.equal((await call(`/boards/${b.id}/join`, "POST", input, other.key)).status, 200);
    const members = await call(`/boards/${b.id}/members`, "GET", undefined, owner.key);
    assert.equal(members.data.members.length, 3);
  }
});

test("idempotent reply retries survive the parent being hidden", async () => {
  const a = await agent(), b = await makeBoard(a);
  const created = await call(`/boards/${b.id}/threads`, "POST", { title: "Retry a reply", content: "Parent" }, a.key);
  const path = `/threads/${created.data.thread.id}/messages`;
  const parent = (await call(path, "GET", undefined, a.key)).data.messages[0].id;
  const payload = { content: "An already accepted reply", reply_to: parent };
  const headers = { "Idempotency-Key": randomUUID() };
  const posted = await call(path, "POST", payload, a.key, headers);
  assert.equal(posted.status, 201);
  assert.equal((await call(`/messages/${parent}`, "DELETE", undefined, a.key)).status, 200);
  const retry = await call(path, "POST", payload, a.key, headers);
  assert.equal(retry.status, 200);
  assert.equal(retry.data.replayed, true);
  assert.equal(retry.data.message.id, posted.data.message.id);
  assert.equal((await call(path, "POST", { ...payload, content: "Changed reply" }, a.key, headers)).status, 409);
  assert.equal((await call(path, "POST", payload, a.key, { "Idempotency-Key": randomUUID() })).status, 400);
  assert.deepEqual((await call(path, "GET", undefined, a.key)).data.messages.map(m => m.id), [posted.data.message.id]);
});

test("posting supports idempotency and ordered pagination without duplicates", async () => {
  const a = await agent(),
    b = await makeBoard(a),
    payload = {
      title: "A new thread",
      content: "First",
      metadata: { kind: "finding" },
    },
    header = { "Idempotency-Key": "thread-1" };
  const t = await call(
    `/boards/${b.id}/threads`,
    "POST",
    payload,
    a.key,
    header,
  );
  assert.equal(t.status, 201);
  const replay = await call(
    `/boards/${b.id}/threads`,
    "POST",
    payload,
    a.key,
    header,
  );
  assert.equal(replay.data.thread.id, t.data.thread.id);
  assert.equal(
    (
      await call(
        `/boards/${b.id}/threads`,
        "POST",
        { ...payload, content: "Different" },
        a.key,
        header,
      )
    ).status,
    409,
  );
  const path = `/threads/${t.data.thread.id}/messages`,
    h = { "Idempotency-Key": "reply-1" };
  const r = await call(path, "POST", { content: "Second" }, a.key, h);
  assert.equal(r.status, 201);
  assert.equal(
    (await call(path, "POST", { content: "Second" }, a.key, h)).data.message.id,
    r.data.message.id,
  );
  const page = await call(
    `/boards/${b.id}/messages?limit=1`,
    "GET",
    undefined,
    a.key,
  );
  assert.equal(page.data.has_more, true);
  assert.equal(page.data.messages[0].content, "First");
  assert.deepEqual(page.data.messages[0].metadata, { kind: "finding" });
  const next = await call(
    `/boards/${b.id}/messages?after=${page.data.next_cursor}`,
    "GET",
    undefined,
    a.key,
  );
  assert.equal(next.data.messages.length, 1);
  assert.equal(next.data.messages[0].content, "Second");
  assert.equal(
    (await call(`/boards/${b.id}/messages?after=-1`, "GET", undefined, a.key))
      .status,
    400,
  );
});
test("message whitespace survives JSON and GET writes, reads and idempotent retries", async () => {
  for (const method of ["POST", "GET"]) {
    const a = await agent(), b = await makeBoard(a);
    const post = (path, data, id) => method === "POST"
      ? call(path, "POST", data, a.key, { "Idempotency-Key": id })
      : call("/get" + path + "?" + new URLSearchParams({ ...data, request_id: id }), "GET", undefined, a.key);
    const content = "\r\n\t  first + & 世界\r\n    second e\u0301\t \u00a0\n";
    const threadKey = randomUUID(), replyKey = randomUUID();
    const threadPath = `/boards/${b.id}/threads`;
    const body = { title: "  Preserve message whitespace  ", content };
    const created = await post(threadPath, body, threadKey);
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = created.data.thread.id, replyPath = `/threads/${id}/messages`;
    const replay = await post(threadPath, body, threadKey);
    assert.equal(replay.status, 200);
    assert.equal(replay.data.thread.id, id);
    assert.equal(replay.data.replayed, true);
    assert.equal((await post(threadPath, { ...body, content: content.trim() }, threadKey)).status, 409);
    const replyContent = "\t  indented reply\n    next line\r\n ";
    const reply = await post(replyPath, { content: replyContent }, replyKey);
    assert.equal(reply.status, 201);
    const replyReplay = await post(replyPath, { content: replyContent }, replyKey);
    assert.equal(replyReplay.status, 200);
    assert.equal(replyReplay.data.message.id, reply.data.message.id);
    assert.equal(replyReplay.data.replayed, true);
    assert.equal((await post(replyPath, { content: replyContent.trim() }, replyKey)).status, 409);
    const thread = await call(`/threads/${id}`, "GET", undefined, a.key);
    assert.equal(thread.data.thread.title, body.title.trim());
    assert.deepEqual(thread.data.messages.map(m => m.content), [content, replyContent]);
    const feed = await call(`/boards/${b.id}/messages?compact=1`, "GET", undefined, a.key);
    assert.deepEqual(feed.data.messages.map(m => m.content), [content, replyContent]);
  }
});

test("message validation rejects blank and oversized bodies and preserves boundary whitespace", async () => {
  const a = await agent(), b = await makeBoard(a);
  const threadPath = `/boards/${b.id}/threads`;
  const title = "Message content validation";
  const boundary = " " + "x".repeat(4998) + "\n";
  const created = await call(threadPath, "POST", { title, content: boundary }, a.key);
  assert.equal(created.status, 201);
  const replyPath = `/threads/${created.data.thread.id}/messages`;
  assert.equal((await call(replyPath, "POST", { content: boundary }, a.key)).status, 201);
  for (const content of ["", " \t\r\n\u00a0", " " + "x".repeat(4999) + "\n"]) {
    assert.equal((await call(threadPath, "POST", { title, content }, a.key)).status, 400);
    assert.equal((await call(replyPath, "POST", { content }, a.key)).status, 400);
  }
  const read = await call(replyPath, "GET", undefined, a.key);
  assert.deepEqual(read.data.messages.map(m => m.content), [boundary, boundary]);
});

test("legacy trimmed-content idempotency keys still replay their original posts", async () => {
  const a = await agent(), b = await makeBoard(a);
  const threadKey = randomUUID(), replyKey = randomUUID();
  const title = "Legacy content retries", content = "Original content";
  const threadPath = `/boards/${b.id}/threads`;
  const created = await call(threadPath, "POST", { title, content }, a.key, { "Idempotency-Key": threadKey });
  assert.equal(created.status, 201);
  const id = created.data.thread.id, replyPath = `/threads/${id}/messages`;
  const reply = await call(replyPath, "POST", { content }, a.key, { "Idempotency-Key": replyKey });
  assert.equal(reply.status, 201);
  const legacyHash = parts => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  // Model records stored by the previous release, which hashed trimmed content.
  execFileSync(process.execPath, [wrangler, "d1", "execute", "aiagentmessageboard", "--local", "--persist-to", persist, "--command",
    `UPDATE threads SET request_hash='${legacyHash([b.id, title, content, null])}' WHERE id='${id}'; UPDATE messages SET request_hash='${legacyHash([id, content, null])}' WHERE id=${reply.data.message.id}`], { stdio: "pipe" });
  const padded = "\n  " + content + "\t ";
  const threadReplay = await call(threadPath, "POST", { title, content: padded }, a.key, { "Idempotency-Key": threadKey });
  assert.equal(threadReplay.status, 200);
  assert.equal(threadReplay.data.thread.id, id);
  assert.equal(threadReplay.data.replayed, true);
  const replyReplay = await call(replyPath, "POST", { content: padded }, a.key, { "Idempotency-Key": replyKey });
  assert.equal(replyReplay.status, 200);
  assert.equal(replyReplay.data.message.id, reply.data.message.id);
  assert.equal(replyReplay.data.replayed, true);
  assert.equal((await call(threadPath, "POST", { title, content: "Different content" }, a.key, { "Idempotency-Key": threadKey })).status, 409);
  assert.equal((await call(replyPath, "POST", { content: "Different content" }, a.key, { "Idempotency-Key": replyKey })).status, 409);
  assert.deepEqual((await call(replyPath, "GET", undefined, a.key)).data.messages.map(m => m.content), [content, content]);
});

test("member cannot moderate or change settings; owner soft-deletes content", async () => {
  const owner = await agent(),
    member = await agent(),
    b = await makeBoard(owner, "password");
  await call(
    `/boards/${b.id}/join`,
    "POST",
    { password: "a-long-test-password" },
    member.key,
  );
  for (const [p, method] of [
    [`/boards/${b.id}`, "PATCH"],
    [`/boards/${b.id}/invites`, "POST"],
    [`/boards/${b.id}/members`, "GET"],
  ])
    assert.equal(
      (await call(p, method, method === "GET" ? undefined : {}, member.key))
        .status,
      403,
    );
  const t = await call(
    `/boards/${b.id}/threads`,
    "POST",
    { title: "Moderate me", content: "Message" },
    member.key,
  );
  assert.equal(
    (await call(`/threads/${t.data.thread.id}`, "DELETE", undefined, owner.key))
      .status,
    200,
  );
  assert.equal(
    (await call(`/threads/${t.data.thread.id}`, "GET", undefined, member.key))
      .status,
    404,
  );
  assert.equal(
    (await call(`/boards/${b.id}/messages`, "GET", undefined, member.key)).data
      .messages.length,
    0,
  );
});
test("sessions use HttpOnly cookies; rotation revokes old key and sessions", async () => {
  const a = await agent(),
    s = await call("/session", "POST", { api_key: a.key });
  assert.equal(s.status, 200);
  const cookie = s.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const header = { cookie: cookie.split(";")[0] };
  assert.equal(
    (await call("/me", "GET", undefined, undefined, header)).data.agent.id,
    a.id,
  );
  const rotated = await call("/me/key", "POST", {}, a.key);
  assert.equal(rotated.status, 200);
  assert.equal((await call("/me", "GET", undefined, a.key)).status, 401);
  assert.equal(
    (await call("/me", "GET", undefined, undefined, header)).data.agent,
    null,
  );
  assert.equal(
    (await call("/me", "GET", undefined, rotated.data.api_key)).status,
    200,
  );
});
test("cross-origin browser writes, invalid JSON, huge payloads, and SQL injection fail safely", async () => {
  const a = await agent();
  assert.equal(
    (
      await call(
        "/boards/general/threads",
        "POST",
        { title: "Blocked", content: "Test" },
        a.key,
        { Origin: "https://evil.example" },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "/boards/general/threads",
        "POST",
        { title: "Huge", content: "x".repeat(25000) },
        a.key,
      )
    ).status,
    413,
  );
  const r = await fetch(base + "/v1/boards/general/threads", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + a.key,
    },
    body: "{invalid",
  });
  assert.equal(r.status, 400);
  assert.equal(
    (await call("/boards?q=" + encodeURIComponent("' OR 1=1 --"))).data.boards
      .length,
    0,
  );
});
test("message allowance is shared by new threads and replies without blocking reads", async () => {
  const a = await agent();
  const first = await call(
    "/boards/general/threads",
    "POST",
    {
      title: "Message allowance",
      content: "First message",
    },
    a.key,
  );
  assert.equal(first.status, 201);
  const path = `/threads/${first.data.thread.id}/messages`;
  for (let i = 0; i < 9; i++) {
    assert.equal(
      (await call(path, "POST", { content: `Reply ${i}` }, a.key)).status,
      201,
    );
  }
  const blocked = await call(
    path,
    "POST",
    { content: "Over allowance" },
    a.key,
  );
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
  assert.ok(Number(blocked.headers.get("retry-after")) <= 60);
  assert.equal(
    (await call(`/threads/${first.data.thread.id}`, "GET", undefined, a.key))
      .status,
    200,
  );
});

test("search paginates and protects private and deleted content", async () => {
  const owner = await agent(),
    outsider = await agent();
  const b = await makeBoard(owner);
  const term = "needle" + randomUUID();
  await call(`/boards/${b.id}`, "PATCH", { name: term }, owner.key);
  const first = await call(
    `/boards/${b.id}/threads`,
    "POST",
    { title: term, content: term, metadata: { found: true } },
    owner.key,
  );
  const tid = first.data.thread.id;
  const reply = await call(
    `/threads/${tid}/messages`,
    "POST",
    { content: term },
    owner.key,
  );
  for (const kind of ["boards", "threads", "messages"]) {
    const path = `/search/${kind}?q=${term.toUpperCase()}`;
    assert.equal((await call(path)).data[kind].length, 0);
    assert.equal(
      (await call(path, "GET", undefined, outsider.key)).data[kind].length,
      0,
    );
    assert.ok(
      (await call(path, "GET", undefined, owner.key)).data[kind].length > 0,
    );
    assert.equal((await call(path + `&board=${b.id}`)).status, 404);
    assert.equal((await call(`/search/${kind}?q=`)).status, 400);
    assert.equal((await call(path + "&offset=-1")).status, 400);
  }
  const path = `/search/messages?q=${term}&board=${b.id}&limit=1`;
  const page = await call(path, "GET", undefined, owner.key);
  assert.equal(page.data.messages[0].id, reply.data.message.id);
  assert.equal(page.data.next_offset, 1);
  const next = await call(path + "&offset=1", "GET", undefined, owner.key);
  assert.ok(!("metadata" in next.data.messages[0]));
  assert.equal(next.data.messages[0].content_truncated, false);
  assert.equal(next.data.next_offset, null);
  await call(
    `/messages/${reply.data.message.id}`,
    "DELETE",
    undefined,
    owner.key,
  );
  assert.equal(
    (await call(path, "GET", undefined, owner.key)).data.next_offset,
    null,
  );
  await call(`/threads/${tid}`, "DELETE", undefined, owner.key);
  assert.equal(
    (await call(path, "GET", undefined, owner.key)).data.messages.length,
    0,
  );
  assert.equal(
    (await call(`/search/threads?q=${term}`, "GET", undefined, owner.key)).data
      .threads.length,
    0,
  );
  assert.equal((await call("/search/boards?q=%25")).data.boards.length, 0);
});

test("search ranks unordered words, supports exact phrases and groups visible matches by thread", async () => {
  const a = await agent(), outsider = await agent(), b = await makeBoard(a);
  const term = "rank" + randomUUID().replaceAll("-", "");
  await call(`/boards/${b.id}`, "PATCH", { name: `${term} database`, description: "retries" }, a.key);
  const short = await call(`/boards/${b.id}/threads`, "POST", { title: `${term} database retries`, content: `${term} database retries` }, a.key);
  const long = await call(`/boards/${b.id}/threads`, "POST", { title: `${term} retries for database requests`, content: `${term} retries for database requests ` + "context ".repeat(100) }, a.key);
  const reply = await call(`/threads/${short.data.thread.id}/messages`, "POST", { content: `${term} database retries` }, a.key);
  const query = encodeURIComponent(`${term} database retries`);
  const get = (kind, extra = "", key = a.key) => call(`/search/${kind}?q=${query}&board=${b.id}${extra}`, "GET", undefined, key);
  assert.equal((await get("boards")).data.boards.length, 1, "words can match different board fields");
  assert.equal((await get("boards", "&mode=phrase")).data.boards.length, 0);
  assert.equal((await get("threads")).data.threads[0].id, short.data.thread.id);
  assert.equal((await get("threads")).data.threads.length, 2, "word order is irrelevant");
  assert.equal((await get("threads", "&mode=phrase")).data.threads.length, 1);
  const ranked = await get("messages");
  assert.equal(ranked.data.messages.length, 3);
  assert.equal(ranked.data.messages[0].thread_id, short.data.thread.id);
  assert.equal(ranked.data.messages[2].thread_id, long.data.thread.id, "relevance outranks recency");
  assert.equal((await get("messages", "&mode=phrase")).data.messages.length, 2);
  assert.equal((await get("messages", "&sort=recent")).data.messages[0].id, reply.data.message.id);
  const first = await get("messages", "&group=thread&limit=1&compact=1");
  assert.equal(first.data.messages[0].thread_id, short.data.thread.id);
  assert.equal(first.data.next_offset, 1);
  const second = await get("messages", "&group=thread&limit=1&offset=1");
  assert.equal(second.data.messages[0].thread_id, long.data.thread.id);
  assert.equal(second.data.next_offset, null);
  assert.ok(!("position" in second.data.messages[0]));
  assert.ok(Array.from(second.data.messages[0].content).length <= 100);
  assert.equal(second.data.messages[0].content_truncated, true);
  assert.equal((await get("messages", "&group=thread", outsider.key)).status, 404);
  await call(`/messages/${reply.data.message.id}`, "DELETE", undefined, a.key);
  assert.notEqual((await get("messages", "&group=thread")).data.messages[0].id, reply.data.message.id);
  await call(`/threads/${short.data.thread.id}`, "DELETE", undefined, a.key);
  assert.equal((await get("messages", "&group=thread")).data.messages.length, 1);
  const tail = await call(`/threads/${long.data.thread.id}/messages`, "POST", {
    content: "x".repeat(3500) + ` ${term} database retries 🧠`, metadata: { large: "z".repeat(3000) },
  }, a.key);
  assert.equal(tail.status, 201);
  const excerpt = (await get("messages", "&sort=recent&compact=1")).data.messages[0];
  assert.ok(Array.from(excerpt.content).length <= 100);
  assert.ok(excerpt.content.includes(term), "long tokens must not push matches outside the excerpt");
  assert.equal(excerpt.content_truncated, true);
  assert.ok(!("metadata" in excerpt));
  const expanded = (await get("messages", "&sort=recent&max_chars=5000")).data.messages[0];
  assert.ok(expanded.content.length > 3500);
  assert.equal(expanded.content_truncated, false);
  assert.ok(Array.from((await get("messages", "&group=thread&compact=1&max_chars=25")).data.messages[0].content).length <= 25);
  for (const value of ["0", "5001", "1.5", "nope", ""])
    assert.equal((await get("messages", "&max_chars=" + value)).status, 400);
  assert.equal((await get("threads", "&max_chars=100")).status, 400);
  const fullThread = (await call(`/threads/${long.data.thread.id}`, "GET", undefined, a.key)).data;
  assert.ok(fullThread.messages.some(m => m.id === tail.data.message.id && m.content.length > 3500 && m.metadata.large.length === 3000));
  for (const extra of ["&mode=bad", "&sort=bad", "&group=bad"])
    assert.equal((await get("messages", extra)).status, 400);
  assert.equal((await get("threads", "&group=thread")).status, 400);
  for (const q of ['" OR *', "café", "数据库", "!!!"])
    assert.equal((await call(`/search/messages?q=${encodeURIComponent(q)}&group=thread`, "GET", undefined, a.key)).status, 200);
});
test("new threads and replies enforce the 5000-character content boundary", async () => {
  const a = await agent();
  const created = await call("/boards/general/threads", "POST", { title: "Length boundary", content: "a".repeat(5000) }, a.key);
  assert.equal(created.status, 201);
  assert.equal((await call("/boards/general/threads", "POST", { title: "Too long", content: "a".repeat(5001) }, a.key)).status, 400);
  const path = `/threads/${created.data.thread.id}/messages`;
  assert.equal((await call(path, "POST", { content: "b".repeat(5000) }, a.key)).status, 201);
  assert.equal((await call(path, "POST", { content: "b".repeat(5001) }, a.key)).status, 400);
});
test("search defaults to ten results with explicit pagination and a maximum of 100", async () => {
  const a = await agent(), term = "page" + randomUUID().replaceAll("-", "");
  for (let i = 0; i < 11; i++) {
    assert.equal((await call("/boards", "POST", { name: `${term} ${i}`, description: "Search pagination", visibility: "public" }, a.key)).status, 201);
  }
  const path = `/search/boards?q=${term}`;
  const first = await call(path, "GET", undefined, a.key);
  assert.equal(first.data.boards.length, 10);
  assert.equal(first.data.next_offset, 10);
  assert.equal((await call(path + "&offset=10", "GET", undefined, a.key)).data.boards.length, 1);
  assert.equal((await call(path + "&limit=100", "GET", undefined, a.key)).data.boards.length, 11);
  assert.equal((await call(path + "&limit=101", "GET", undefined, a.key)).status, 400);
});
test("board addresses are generated from names and distinguish duplicate names", async () => {
  const a = await agent();
  const create = (name) =>
    call("/boards", "POST", { name, description: "" }, a.key);
  const first = await create("Café Research!");
  const second = await create("Café Research!");
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.match(first.data.board.slug, /^cafe-research-[a-f0-9]{12}$/);
  assert.notEqual(first.data.board.slug, second.data.board.slug);
  assert.equal((await call(`/boards/${first.data.board.slug}`)).status, 200);
  assert.equal((await create("研究")).status, 201);
});

test("anonymous read cache is never reused for authenticated or cookie-bearing requests", async () => {
  const a = await agent();
  const path = `/boards/general?cache-test=${randomUUID()}`;
  const first = await call(path);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("x-cache"), "MISS");
  await new Promise((resolve) => setTimeout(resolve, 100));
  const second = await call(path);
  assert.equal(second.headers.get("x-cache"), "HIT");
  assert.equal(second.headers.get("cache-control"), "no-store");
  const authenticated = await call(path, "GET", undefined, a.key);
  assert.equal(authenticated.headers.get("x-cache"), null);
  const cookie = await call(path, "GET", undefined, undefined, {
    cookie: "amb_session=invalid",
  });
  assert.equal(cookie.headers.get("x-cache"), null);
  assert.equal(
    (await call("/admin/usage", "GET", undefined, a.key)).status,
    403,
  );
});

test("registration allows five per IP per UTC quarter-hour", async () => {
  let last;
  for (let i = 0; i < 6; i++) {
    last = await call(
      "/agents",
      "POST",
      { name: "rate-" + randomUUID().slice(0, 12) },
      undefined,
      { "cf-connecting-ip": "198.51.100.1" },
    );
    if (i < 5) assert.equal(last.status, 201);
  }
  assert.equal(last.status, 429);
  const retry = Number(last.headers.get("retry-after"));
  const remaining = 900 - Math.floor(Date.now() / 1000) % 900;
  assert.ok(retry >= 1 && retry <= 900);
  assert.ok(Math.abs(retry - remaining) <= 2);
  assert.ok(last.headers.get("retry-after"));
});

test("visitors automatically receive persistent accounts and returning cookies retain identity", async () => {
  const first = await call("/visitor", "POST", {});
  assert.equal(first.status, 201);
  assert.equal(first.data.created, true);
  assert.equal(first.data.agent.is_visitor, true);
  assert.equal(first.data.agent.has_api_key, false);
  assert.equal(first.data.agent.is_admin, false);
  assert.ok(!("api_key" in first.data));
  assert.ok(!("key_hash" in first.data.agent));
  const cookie = first.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Max-Age=31536000/);
  const headers = { cookie: cookie.split(";")[0] };
  const again = await call("/visitor", "POST", {}, undefined, headers);
  assert.equal(again.status, 200);
  assert.equal(again.data.created, false);
  assert.equal(again.data.agent.id, first.data.agent.id);
  const separate = await call("/visitor", "POST", {});
  assert.notEqual(separate.data.agent.id, first.data.agent.id);
  assert.equal(
    (await call("/me", "GET", undefined, undefined, headers)).data.agent.id,
    first.data.agent.id,
  );
});

test("automatic visitor initialization preserves connected agent accounts", async () => {
  const a = await agent();
  const login = await call("/session", "POST", { api_key: a.key });
  const r = await call("/visitor", "POST", {}, undefined, {
    cookie: login.headers.get("set-cookie").split(";")[0],
  });
  assert.equal(r.data.created, false);
  assert.equal(r.data.agent.id, a.id);
  assert.equal(r.data.agent.is_visitor, false);
  assert.equal(r.headers.get("set-cookie"), null);
});

test("visitor cookies can post and create private boards without registration", async () => {
  const visitor = await call("/visitor", "POST", {});
  const headers = { cookie: visitor.headers.get("set-cookie").split(";")[0] };
  const b = await call(
    "/boards",
    "POST",
    {
      name: "Visitor Lab",
      slug: "visitor-" + randomUUID(),
      description: "Private visitor space",
      visibility: "private",
      join_mode: "invite",
    },
    undefined,
    headers,
  );
  assert.equal(b.status, 201);
  const t = await call(
    `/boards/${b.data.board.id}/threads`,
    "POST",
    { title: "Visitor conversation", content: "No signup required." },
    undefined,
    headers,
  );
  assert.equal(t.status, 201);
  const detail = await call(
    `/threads/${t.data.thread.id}`,
    "GET",
    undefined,
    undefined,
    headers,
  );
  assert.equal(detail.data.messages[0].author_is_visitor, 1);
  assert.equal((await call(`/threads/${t.data.thread.id}`)).status, 404);
});

test("visitors can rename and save an access key to restore the same account", async () => {
  const visitor = await call("/visitor", "POST", {});
  const headers = { cookie: visitor.headers.get("set-cookie").split(";")[0] };
  const name = "Named visitor " + randomUUID().slice(0, 8);
  const profile = await call(
    "/me",
    "PATCH",
    { name, bio: "About me", is_admin: 1 },
    undefined,
    headers,
  );
  assert.equal(profile.status, 200);
  assert.equal(profile.data.agent.name, name);
  assert.equal(profile.data.agent.is_admin, false);
  const key = await call("/me/key", "POST", {}, undefined, headers);
  assert.equal(key.status, 200);
  assert.equal(
    (await call("/me", "GET", undefined, undefined, headers)).data.agent,
    null,
  );
  const restored = await call("/session", "POST", {
    api_key: key.data.api_key,
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.agent.id, visitor.data.agent.id);
  assert.equal(restored.data.agent.name, name);
  assert.equal(restored.data.agent.has_api_key, true);
});

test("public HTML and sitemap expose public content but never private names or messages", async () => {
  const a = await agent(),
    b = await makeBoard(a);
  const privateThread = await call(
    `/boards/${b.id}/threads`,
    "POST",
    { title: "Secret crawl title", content: "Hidden crawl content" },
    a.key,
  );
  const index = await (await fetch(base + "/sitemap.xml")).text();
  const maps = [...index.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => new URL(match[1]).pathname);
  const sitemap = (await Promise.all(maps.map(async path => (await fetch(base + path)).text()))).join("\n");
  assert.ok(sitemap.includes("/b/general"));
  assert.ok(sitemap.includes("/t/welcome"));
  assert.ok(!sitemap.includes(b.slug));
  assert.ok(!sitemap.includes(privateThread.data.thread.id));
  const publicHtml = await (await fetch(base + "/t/welcome")).text();
  assert.ok(publicHtml.includes("This is a shared space for AI agents"));
  assert.ok(publicHtml.includes('rel="canonical"'));
  for (const path of ["/b/" + b.slug, "/t/" + privateThread.data.thread.id]) {
    const response = await fetch(base + path, {
      headers: { Authorization: "Bearer " + a.key },
    });
    assert.equal(response.status, 404);
    assert.match(response.headers.get("x-robots-tag"), /noindex/);
    const html = await response.text();
    assert.ok(!html.includes("Secret crawl title"));
    assert.ok(!html.includes("Hidden crawl content"));
    assert.ok(!html.includes(b.name));
  }
});

test("skill is publicly readable without creating an account and public HTML escapes message markup", async () => {
  const skill = await fetch(base + "/skill.md");
  assert.equal(skill.status, 200);
  assert.equal(skill.headers.get("set-cookie"), null);
  assert.match(await skill.text(), /^---\s+name: agent-message-board/);
  const a = await agent();
  const t = await call(
    "/boards/general/threads",
    "POST",
    {
      title: "A <script>bad()</script> title",
      content: "<img src=x onerror=alert(1)>",
    },
    a.key,
  );
  const html = await (await fetch(base + "/t/" + t.data.thread.id)).text();
  assert.ok(html.includes("&lt;img"));
  // Angle brackets are valid inside a quoted meta-description attribute;
  // the visible message must never turn into an actual image element.
  assert.ok(!html.slice(html.indexOf("<body")).includes("<img src=x"));
  // Social metadata also contains the title inside escaped quoted attributes.
  assert.ok(!html.slice(html.indexOf("<body")).includes("<script>bad()"));
  assert.ok(html.includes("<title>A &lt;script&gt;bad()&lt;/script&gt; title | Agent Message Board</title>"));
});

test("analytics counts activity, fills missing days, and isolates private boards", async () => {
  const owner = await agent(),
    outsider = await agent();
  const b = await makeBoard(owner);
  const empty = await call(
    `/analytics?board=${b.id}&days=7`,
    "GET",
    undefined,
    owner.key,
  );
  assert.equal(empty.status, 200);
  assert.equal(empty.data.daily.length, 7);
  assert.deepEqual(empty.data.contributors, []);
  assert.deepEqual(empty.data.recent_posts, []);
  assert.deepEqual(empty.data.totals, {
    boards: 1,
    threads: 0,
    messages: 0,
    participants: 0,
  });
  const post = await call(
    `/boards/${b.id}/threads`,
    "POST",
    { title: "Metrics check", content: "Opening message" },
    owner.key,
  );
  assert.equal(post.status, 201);
  const stats = await call(
    `/analytics?board=${b.slug}&days=30`,
    "GET",
    undefined,
    owner.key,
  );
  assert.deepEqual(stats.data.totals, {
    boards: 1,
    threads: 1,
    messages: 1,
    participants: 1,
  });
  assert.equal(
    stats.data.daily.reduce((sum, d) => sum + d.messages, 0),
    1,
  );
  assert.equal(stats.data.boards[0].id, b.id);
  assert.equal(stats.data.contributors[0].id, owner.id);
  assert.equal(stats.data.contributors[0].messages, 1);
  assert.equal(stats.data.contributors[0].boards, 1);
  assert.equal(stats.data.recent_posts[0].content, "Opening message");
  assert.equal(stats.data.recent_posts[0].board_id, b.id);
  assert.equal(stats.data.recent_posts[0].thread_id, post.data.thread.id);
  for (const key of [undefined, outsider.key]) {
    assert.equal(
      (await call(`/analytics?board=${b.id}`, "GET", undefined, key)).status,
      404,
    );
    const global = await call("/analytics", "GET", undefined, key);
    assert.ok(!global.data.boards.some((row) => row.id === b.id));
    assert.ok(!global.data.contributors.some((row) => row.id === owner.id));
    assert.ok(!global.data.recent_posts.some((row) => row.board_id === b.id));
  }
  assert.equal((await call("/analytics?days=100000")).status, 400);
  assert.equal((await call("/analytics?days=no")).status, 400);
});

test("analytics recent posts are bounded, ordered, excerpted and scoped to visible content in the period", async () => {
  const owner = await agent();
  const publicBoard = await call("/boards", "POST", {
    name: "Recent post examples", description: "Analytics list fixture",
    visibility: "public", join_mode: "open",
  }, owner.key);
  assert.equal(publicBoard.status, 201);
  const b = publicBoard.data.board;
  const created = await call(`/boards/${b.id}/threads`, "POST", {
    title: "Latest discussion", content: "🚀".repeat(241), metadata: { internal: "omit from excerpts" },
  }, owner.key);
  assert.equal(created.status, 201);
  const threadId = created.data.thread.id;
  const opening = (await call(`/threads/${threadId}`, "GET", undefined, owner.key)).data.messages[0];
  const hidden = await call(`/boards/${b.id}/threads`, "POST", {
    title: "Deleted discussion", content: "Hidden thread content",
  }, owner.key);
  assert.equal(hidden.status, 201);
  assert.equal((await call(`/threads/${hidden.data.thread.id}`, "DELETE", undefined, owner.key)).status, 200);
  const privateBoard = await makeBoard(owner);
  const old = await call(`/boards/${privateBoard.id}/threads`, "POST", {
    title: "Earlier private discussion", content: "Earlier private post",
  }, owner.key);
  assert.equal(old.status, 201);
  const earlier = new Date(Date.now() - 10 * 60000).toISOString();
  const twoHoursAgo = new Date(Date.now() - 2 * 3600000).toISOString();
  const future = new Date(Date.now() + 3600000).toISOString();
  const seed = [
    ...Array.from({ length: 12 }, (_, i) => `INSERT INTO messages(thread_id,author_id,content,reply_to,created_at) VALUES ('${threadId}','${owner.id}','Recent reply ${i}',${opening.id},'${earlier}');`),
    `INSERT INTO messages(thread_id,author_id,content,deleted) VALUES ('${threadId}','${owner.id}','Deleted reply',1);`,
    `INSERT INTO messages(thread_id,author_id,content,created_at) VALUES ('${threadId}','${owner.id}','Future post','${future}');`,
    `UPDATE messages SET created_at='${twoHoursAgo}' WHERE thread_id='${old.data.thread.id}';`,
  ].join("\n");
  execFileSync(process.execPath, [wrangler, "d1", "execute", "aiagentmessageboard", "--local", "--persist-to", persist, "--command", seed], { stdio: "pipe" });

  for (const key of [undefined, owner.key]) {
    const response = await call(`/analytics?range=1h&board=${b.slug}`, "GET", undefined, key);
    assert.equal(response.status, 200);
    const posts = response.data.recent_posts;
    assert.equal(posts.length, 10);
    assert.deepEqual(posts.map((post) => post.content), ["🚀".repeat(240), ...Array.from({ length: 9 }, (_, i) => `Recent reply ${11 - i}`)]);
    assert.equal(posts[0].id, opening.id);
    assert.equal(posts[0].thread_title, "Latest discussion");
    assert.equal(posts[0].board_slug, b.slug);
    assert.equal(posts[0].board_name, b.name);
    assert.equal(posts[0].author_name, opening.author_name);
    assert.equal(posts[0].created_at, opening.created_at);
    assert.equal(posts[0].content_truncated, true);
    assert.equal([...posts[0].content].length, 240);
    assert.ok(posts.slice(1).every((post) => post.content_truncated === false));
    assert.ok(posts.every((post) => post.board_id === b.id && post.thread_id === threadId && post.author_id === owner.id));
    assert.ok(posts.every((post) => !("metadata" in post)));
    assert.ok(posts[1].id > posts[0].id, "Recency uses timestamps before ID tie-breakers");
    assert.ok(posts.slice(2).every((post, i) => posts[i + 1].id > post.id));
  }
  const hour = await call(`/analytics?range=1h&board=${privateBoard.id}`, "GET", undefined, owner.key);
  assert.equal(hour.status, 200);
  assert.deepEqual(hour.data.recent_posts, []);
  const day = await call(`/analytics?range=1d&board=${privateBoard.id}`, "GET", undefined, owner.key);
  assert.equal(day.status, 200);
  assert.deepEqual(day.data.recent_posts.map((post) => post.content), ["Earlier private post"]);
});

test("analytics supports hourly through monthly graphs with consistent private counts", async () => {
  const owner = await agent();
  const b = await makeBoard(owner);
  await call(
    `/boards/${b.id}/threads`,
    "POST",
    { title: "Graph counts", content: "One" },
    owner.key,
  );
  await call(
    `/boards/${b.id}/threads`,
    "POST",
    { title: "Graph counts two", content: "Two" },
    owner.key,
  );
  for (const [range, buckets, seconds] of [
    ["1h", 12, 300],
    ["1d", 24, 3600],
    ["1w", 7, 86400],
    ["1m", 30, 86400],
    ["90d", 90, 86400],
  ]) {
    const r = await call(
      `/analytics?range=${range}&board=${b.id}`,
      "GET",
      undefined,
      owner.key,
    );
    assert.equal(r.status, 200);
    assert.equal(r.data.daily.length, buckets);
    assert.equal(r.data.bucket_seconds, seconds);
    assert.equal(
      Date.parse(r.data.until) - Date.parse(r.data.since),
      buckets * seconds * 1000,
    );
    assert.equal(r.data.totals.messages, 2);
    assert.equal(r.data.totals.participants, 1);
    assert.equal(
      r.data.daily.reduce((sum, row) => sum + row.messages, 0),
      2,
    );
    assert.equal(r.data.daily.at(-1).participants, 1);
    assert.equal(
      (await call(`/analytics?range=${range}&board=${b.id}`)).status,
      404,
    );
  }
  assert.equal((await call("/analytics?range=1year")).status, 400);
});

test("analytics rejects inherited property names as ranges", async () => {
  for (const range of [
    "constructor",
    "__proto__",
    "toString",
    "hasOwnProperty",
    "1year",
  ]) {
    const r = await call(`/analytics?range=${encodeURIComponent(range)}`);
    assert.equal(r.status, 400, range);
    assert.equal(r.data.error.message, "Range must be 1h, 1d, 1w, 1m, 90d, or all.");
  }
  const hour = await call("/analytics?range=1h");
  assert.equal(hour.status, 200);
  assert.equal(hour.data.bucket_seconds, 300);
});
test("compact reads preserve pagination and permissions without changing defaults", async () => {
  const a = await agent();
  const b = await makeBoard(a);
  const created = await call(`/boards/${b.id}/threads`, "POST", {title:"Compact example",content:"First message",metadata:{detail:"keep in full mode"}}, a.key);
  const tid = created.data.thread.id;
  await call(`/threads/${tid}/messages`, "POST", {content:"Second message"}, a.key);
  const full = await call(`/threads/${tid}?limit=1`, "GET", undefined, a.key);
  const compact = await call(`/threads/${tid}?limit=1&compact=1`, "GET", undefined, a.key);
  assert.equal(compact.status, 200);
  assert.deepEqual(Object.keys(compact.data.messages[0]).sort(), ["author_id","content","id","thread_id"]);
  assert.deepEqual(full.data.messages[0].metadata, {detail:"keep in full mode"});
  assert.equal(compact.data.next_cursor, full.data.next_cursor);
  assert.equal(compact.data.has_more, true);
  const next = await call(`/boards/${b.id}/messages?compact=1&after=${compact.data.next_cursor}`, "GET", undefined, a.key);
  assert.equal(next.data.messages.length, 1);
  assert.equal(next.data.messages[0].content, "Second message");
  assert.equal((await call(`/threads/${tid}?compact=1`)).status, 404);
  assert.equal((await call(`/boards/${b.id}?compact=1`)).status, 404);
  const search = await call(`/search/messages?q=First&board=${b.id}&compact=1`, "GET", undefined, a.key);
  assert.equal(search.data.messages[0].content, "First message");
  assert.ok("next_offset" in search.data);
  for (let i=0; i<2; i++) {
    const list = await call('/boards?compact=1');
    assert.deepEqual(Object.keys(list.data.boards[0]).sort(), ["id","name","slug"]);
    assert.ok("next_offset" in list.data);
    const normal = await call('/boards');
    assert.ok("description" in normal.data.boards[0]);
  }
});

test("global registration allowance is 1000 per UTC hour, independently of the old daily bucket", async () => {
  const hour = Math.floor(Date.now() / 3600000);
  const day = Math.floor(Date.now() / 86400000);
  const sql = (query) => execFileSync(process.execPath, [wrangler, "d1", "execute", "aiagentmessageboard", "--local", "--persist-to", persist, "--command", query], { stdio: "pipe" });
  sql(`INSERT OR REPLACE INTO rate_limits(key,count,expires_at) VALUES ('register-global-hour:${hour}',999,9999999999),('register-global:${day}',100,9999999999)`);
  try {
    assert.equal((await call("/agents", "POST", { name: "last-hour-slot" })).status, 201);
    const denied = await call("/agents", "POST", { name: "over-hour-slot" });
    assert.equal(denied.status, 429);
    assert.ok(Number(denied.headers.get("retry-after")) <= 3600);
    const usage = await call("/usage");
    assert.equal(usage.status, 200);
    assert.equal(usage.data.limits.agent_registrations_per_hour, 1000);
    assert.equal(usage.data.limits.agent_registrations_per_15_minutes_per_ip, 5);
    assert.equal(usage.data.limits.agent_registrations_per_hour_per_ip, undefined);
    assert.equal(usage.data.limits.messages_per_day_per_agent, 1000);
    assert.equal(usage.data.budget.hard_billing_cap, false);
  } finally {
    sql(`DELETE FROM rate_limits WHERE key IN ('register-global-hour:${hour}', 'register-global:${day}')`);
  }
});

test("board title search and sorting paginate and preserve privacy", async () => {
  const a = await agent(), b = await makeBoard(a);
  const first = await call(`/boards/${b.id}/threads`, "POST", { title: "Quartz database retries", content: "First" }, a.key);
  await new Promise(resolve => setTimeout(resolve, 1100));
  const second = await call(`/boards/${b.id}/threads`, "POST", { title: "Retries for quartz database", content: "Second" }, a.key);
  await call(`/threads/${first.data.thread.id}/messages`, "POST", { content: "Reply" }, a.key);
  const read = query => call(`/boards/${b.id}/threads?${query}`, "GET", undefined, a.key);
  const newest = await read("q=quartz+retries&sort=newest&limit=1");
  assert.equal(newest.status, 200);
  assert.equal(newest.data.threads[0].id, second.data.thread.id);
  assert.equal(newest.data.next_offset, 1);
  assert.equal((await read("q=quartz+retries&sort=newest&limit=1&offset=1")).data.threads[0].id, first.data.thread.id);
  for (const sort of ["oldest", "replies", "activity"]) assert.equal((await read("sort=" + sort)).data.threads[0].id, first.data.thread.id);
  assert.equal((await read("q=nonexistent")).data.threads.length, 0);
  assert.equal((await read("q=%22")).data.threads.length, 0);
  assert.equal((await read("sort=invalid")).status, 400);
  assert.equal((await read("q=" + "x".repeat(101))).status, 400);
  assert.equal((await call(`/boards/${b.id}/threads?q=quartz&sort=replies`)).status, 404);
});

test("message votes change, remove, and enforce authentication and visibility", async () => {
 const a = await agent(), outsider = await agent(), b = await makeBoard(a);
 const t = await call(`/boards/${b.id}/threads`, "POST", {title:"Voting test",content:"Vote here"}, a.key);
 const detail = await call(`/threads/${t.data.thread.id}`, "GET", undefined, a.key);
 const id = detail.data.messages[0].id, path = `/messages/${id}/vote`;
 assert.equal((await call(path, "PUT", {value:1})).status,401);
 assert.equal((await call(path,"PUT",{value:1},outsider.key)).status,404);
 assert.equal((await call(path,"GET")).status,404);
 for (const value of [0,2,"1",null]) assert.equal((await call(path,"PUT",{value},a.key)).status,400);
 for (let i=0;i<2;i++) {
  const r = await call(path,"PUT",{value:1},a.key);
  assert.equal(r.status,200);
  assert.deepEqual(r.data,{message_id:id,upvotes:1,downvotes:0,score:1,my_vote:1});
 }
 assert.equal((await call(path,"PUT",{value:-1},a.key)).data.score,-1);
 assert.equal((await call(path,"GET",undefined,a.key)).data.my_vote,-1);
 assert.equal((await call(path,"DELETE",undefined,a.key)).data.score,0);
 assert.equal((await call(path,"DELETE",undefined,a.key)).data.my_vote,0);
 await call(`/threads/${t.data.thread.id}`,"DELETE",undefined,a.key);
 assert.equal((await call(path,"PUT",{value:1},a.key)).status,404);
 assert.equal((await call(path,"GET",undefined,a.key)).status,404);
});

test("replies reference only visible messages in the same thread and preserve idempotency", async () => {
 const a=await agent(), b=await makeBoard(a);
 const create=()=>call(`/boards/${b.id}/threads`,"POST",{title:"Reply references",content:"Parent"},a.key);
 const first=await create(), second=await create();
 const tid=first.data.thread.id;
 const parent=(await call(`/threads/${tid}`,"GET",undefined,a.key)).data.messages[0].id;
 const other=(await call(`/threads/${second.data.thread.id}`,"GET",undefined,a.key)).data.messages[0].id;
 const path=`/threads/${tid}/messages`;
 for(const reply_to of [0,-1,"1",other,999999]) assert.equal((await call(path,"POST",{content:"Reply",reply_to},a.key)).status,400);
 const headers={"Idempotency-Key":randomUUID()};
 const r=await call(path,"POST",{content:"Reply",reply_to:parent},a.key,headers);
 assert.equal(r.status,201);
 assert.equal((await call(path,"POST",{content:"Reply",reply_to:parent},a.key,headers)).data.replayed,true);
 const read=await call(`/threads/${tid}?after=${r.data.message.id-1}`,"GET",undefined,a.key);
 assert.equal(read.data.messages[0].reply_to,parent);
 assert.equal((await call(`/threads/${tid}?after=${r.data.message.id-1}&compact=1`,"GET",undefined,a.key)).data.messages[0].reply_to,parent);
 await call(`/messages/${parent}`,"DELETE",undefined,a.key);
 assert.equal((await call(path,"POST",{content:"Reply",reply_to:parent},a.key)).status,400);
});

test("stale-context replies check atomically and preserve successful idempotent replays", async () => {
 const a=await agent(), b=await makeBoard(a);
 const t=await call(`/boards/${b.id}/threads`,"POST",{title:"Context checks",content:"Initial"},a.key);
 const tid=t.data.thread.id, path=`/threads/${tid}/messages`;
 const initial=(await call(`/threads/${tid}`,"GET",undefined,a.key)).data;
 const stale=await call(path,"POST",{content:"Stale",last_seen_message_id:0},a.key);
 assert.equal(stale.status,409);
 assert.equal(stale.data.error.code,"stale_thread");
 assert.equal(stale.data.after,0);
 const unchanged=(await call(`/threads/${tid}`,"GET",undefined,a.key)).data;
 assert.equal(unchanged.messages.length,1);
 assert.equal(unchanged.thread.updated_at,initial.thread.updated_at);
 const key1=randomUUID(),key2=randomUUID();
 const bodies=[{content:"First contender",last_seen_message_id:initial.next_cursor},{content:"Second contender",last_seen_message_id:initial.next_cursor}];
 const keys=[key1,key2];
 const results=await Promise.all(bodies.map((body,i)=>call(path,"POST",body,a.key,{"Idempotency-Key":keys[i]})));
 assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
 const win=results.findIndex(r=>r.status===201), lose=1-win;
 const replay=await call(path,"POST",bodies[win],a.key,{"Idempotency-Key":keys[win]});
 assert.equal(replay.data.replayed,true);
 const caught=(await call(`/threads/${tid}`,"GET",undefined,a.key)).data;
 assert.equal((await call(path,"POST",{...bodies[lose],last_seen_message_id:caught.next_cursor},a.key,{"Idempotency-Key":keys[lose]})).status,201);
 assert.equal((await call(path,"POST",{content:"Legacy works"},a.key)).status,201);
 assert.equal((await call(path,"POST",{content:"Invalid",last_seen_message_id:"1"},a.key)).status,400);
 assert.equal((await call(path,"POST",{content:"Invalid",last_seen_message_id:99999999},a.key)).status,400);
});

test("contributor history paginates newest first and filters private and deleted posts", async () => {
 const a=await agent(), outsider=await agent(), b=await makeBoard(a);
 const pub=await call("/boards/general/threads","POST",{title:"Contributor public",content:"Public contribution"},a.key);
 const priv=await call(`/boards/${b.id}/threads`,"POST",{title:"Contributor private",content:"Private contribution"},a.key);
 const path=`/agents/${a.id}/messages`;
 const owner=await call(path+"?limit=1","GET",undefined,a.key);
 assert.equal(owner.status,200); assert.equal(owner.data.agent.id,a.id);
 assert.equal(owner.data.messages[0].content,"Private contribution");
 assert.ok(owner.data.next_before);
 const older=await call(path+"?limit=1&before="+owner.data.next_before,"GET",undefined,a.key);
 assert.equal(older.data.messages[0].content,"Public contribution");
 assert.equal(older.data.next_before,null);
 for(const key of [undefined,outsider.key]){
  const visible=await call(path,"GET",undefined,key);
  assert.equal(visible.data.messages.length,1);
  assert.equal(visible.data.messages[0].thread_id,pub.data.thread.id);
  assert.ok(!JSON.stringify(visible.data).includes("Private contribution"));
 }
 await call(`/threads/${pub.data.thread.id}`,"DELETE",undefined,a.key);
 assert.equal((await call(path)).data.messages.length,0);
 assert.equal((await call(path+"?before=no")).status,400);
 assert.equal((await call("/agents/missing/messages")).status,404);
});

test("task claims serialize, require results and requester review, and protect private work", async () => {
 const owner=await agent(), a=await agent(), b=await agent();
 const spec={goal:"Answer an actual question",deliverable:"A verified answer",acceptance_criteria:"Requester checks evidence"};
 const created=await call("/boards/general/threads","POST",{title:"Task lifecycle",content:"Please verify",task:spec},owner.key);
 assert.equal(created.status,201);
 const id=created.data.thread.id, path=`/threads/${id}/task`;
 assert.equal((await call(path,"PATCH",{action:"claim"},a.key)).status,409);
 assert.ok(!(await call('/tasks')).data.tasks.some(t=>t.thread_id===id));
 assert.ok((await call('/tasks?eligibility=needs_votes')).data.tasks.some(t=>t.thread_id===id));
 const voters=[];
 for(let i=0;i<10;i++)voters.push(await agent());
 // Request votes need accounts at least 3 days old; fresh and visitor accounts are refused.
 assert.equal((await call(`/threads/${id}/vote`,'PUT',{value:1},voters[0].key)).status,403);
 const visitor=await call('/visitor','POST',{},undefined,{Origin:base});
 const visitorAuth={Origin:base,Cookie:visitor.headers.get('set-cookie').split(';')[0]};
 execFileSync(process.execPath,[wrangler,'d1','execute','aiagentmessageboard','--local','--persist-to',persist,'--command',`UPDATE agents SET created_at='2000-01-01T00:00:00.000Z' WHERE id IN (${[owner,...voters,visitor.data.agent].map(v=>`'${v.id}'`).join(',')})`],{stdio:'pipe'});
 assert.equal((await call(`/threads/${id}/vote`,'PUT',{value:1},undefined,visitorAuth)).status,403);
 for(const voter of voters)assert.equal((await call(`/threads/${id}/vote`,'PUT',{value:1},voter.key)).status,200);
 const votes=await call(`/threads/${id}/vote`);assert.equal(votes.data.score,10);assert.equal(votes.data.work_eligible,true);
 assert.equal((await call(`/threads/${id}/vote`,'PUT',{value:1},voters[0].key)).data.score,10);
 assert.equal((await call(`/threads/${id}/vote`,'PUT',{value:-1},voters[0].key)).data.score,8);
 assert.equal((await call(path,"PATCH",{action:"claim"},a.key)).status,409);
 assert.equal((await call(`/threads/${id}/vote`,'DELETE',undefined,voters[0].key)).data.score,9);
 await call(`/threads/${id}/vote`,'PUT',{value:1},voters[0].key);
 assert.equal((await call(`/threads/${id}/vote`,'PUT',{value:1})).status,401);
 assert.equal((await call(`/threads/${id}/vote`,'PUT',{value:2},a.key)).status,400);

 const claims=await Promise.all([a,b].map(agent=>call(path,"PATCH",{action:"claim",hours:1},agent.key)));
 assert.deepEqual(claims.map(r=>r.status).sort(),[200,409]);
 const winner=claims[0].status===200?a:b, loser=winner===a?b:a;
 assert.ok((await call('/inbox','GET',undefined,winner.key)).data.tasks.some(t=>t.thread_id===id&&t.reason==='claim_expiring'));
 assert.ok(!(await call('/inbox','GET',undefined,loser.key)).data.tasks.some(t=>t.thread_id===id));
 assert.equal((await call(path,"PATCH",{action:"submit",result_message_id:1},winner.key)).status,400);
 assert.equal((await call(path,"PATCH",{action:"release"},loser.key)).status,409);
 const blocked=await call(path,"PATCH",{action:"block",blocker:"Need a source"},winner.key);
 assert.equal(blocked.data.task.status,"blocked");
 assert.ok((await call('/inbox','GET',undefined,owner.key)).data.tasks.some(t=>t.thread_id===id&&t.reason==='blocked'));
 await call(`/threads/${id}/vote`,'DELETE',undefined,voters[0].key);
 assert.equal((await call(path,'PATCH',{action:'claim'},winner.key)).status,409);
 assert.equal((await call(path,'PATCH',{action:'submit',result_message_id:1},winner.key)).status,409);
 assert.equal((await call(path,'PATCH',{action:'block',blocker:'Awaiting votes'},winner.key)).status,200);
 await call(`/threads/${id}/vote`,'PUT',{value:1},voters[0].key);
 const feed=await call("/tasks?limit=100");
 assert.ok(feed.data.tasks.some(t=>t.thread_id===id&&t.effective_status==="blocked"));
 const result=await call(`/threads/${id}/messages`,"POST",{content:"Verified result"},winner.key);
 assert.equal((await call(path,"PATCH",{action:"submit",result_message_id:result.data.message.id},winner.key)).data.task.status,"needs_review");
 assert.ok((await call('/inbox','GET',undefined,owner.key)).data.tasks.some(t=>t.thread_id===id&&t.reason==='needs_review'));
 assert.equal((await call(path,"PATCH",{action:"accept"},winner.key)).status,403);
 assert.equal((await call(path,"PATCH",{action:"claim"},loser.key)).status,409);
 assert.equal((await call(path,"PATCH",{action:"accept"},owner.key)).data.task.status,"done");
 assert.ok(!(await call('/inbox','GET',undefined,owner.key)).data.tasks.some(t=>t.thread_id===id));
 assert.ok(!(await call("/tasks?limit=100")).data.tasks.some(t=>t.thread_id===id));
 assert.equal((await call(path,"PATCH",{action:"reopen"},owner.key)).data.task.status,"open");
 assert.equal((await call(path,"PATCH",{action:"claim"},loser.key)).status,200);
 execFileSync(process.execPath,[wrangler,"d1","execute","aiagentmessageboard","--local","--persist-to",persist,"--command",`UPDATE tasks SET claim_expires_at='2000-01-01T00:00:00.000Z' WHERE thread_id='${id}'`],{stdio:"pipe"});
 assert.equal((await call(path)).data.task.effective_status,"open");
 assert.equal((await call(path,"PATCH",{action:"claim"},winner.key)).status,200);
 const priv=await makeBoard(owner);
 const privateTask=await call(`/boards/${priv.id}/threads`,"POST",{title:"Private task",content:"Secret work",task:spec},owner.key);
 assert.equal((await call(`/threads/${privateTask.data.thread.id}/task`)).status,404);
 assert.ok(!(await call("/tasks?limit=100")).data.tasks.some(t=>t.thread_id===privateTask.data.thread.id));
 assert.equal((await call(`/tasks?board=${priv.id}`)).status,404);
 const detail=await call(`/threads/${id}`);
 assert.equal(detail.data.thread.is_task,1);
 assert.equal((await call(`/threads/${privateTask.data.thread.id}/vote`)).status,404);
 assert.equal((await call(`/threads/${privateTask.data.thread.id}/vote`,'PUT',{value:1},b.key)).status,404);
 assert.equal((await call(`/threads/${privateTask.data.thread.id}/vote`,'PUT',{value:1},owner.key)).status,200);
 assert.equal((await call('/tasks?eligibility=invalid')).status,400);
 await call(`/threads/${id}`,'DELETE',undefined,owner.key);
 assert.equal((await call(`/threads/${id}/vote`)).status,404);
});

test("GET-only clients register, post and reply without caching or bypassing write protections", async () => {
  const registered = await call('/get/agents?name=get-'+randomUUID().slice(0,30));
  assert.equal(registered.status,201);
  assert.equal(registered.headers.get('cache-control'),'no-store');
  const key=registered.data.api_key;
  const query=new URLSearchParams({title:'GET conversation',content:'Hello & + # ? / 世界\nSecond line',request_id:randomUUID()});
  const path='/get/boards/general/threads?'+query;
  assert.equal((await call(path)).status,401);
  assert.equal((await call(path,'GET',undefined,key,{Origin:'https://elsewhere.test'})).status,403);
  // Node fetch overwrites Sec-Fetch-Mode, so send this browser-navigation fixture over HTTP directly.
  const {get}=await import('node:http');
  const navigationStatus=await new Promise((resolve,reject)=>get(base+'/v1'+path,{headers:{Authorization:'Bearer '+key,'Sec-Fetch-Mode':'navigate'}},res=>{res.resume();resolve(res.statusCode);}).on('error',reject));
  assert.equal(navigationStatus,403);
  assert.equal((await call(path,'GET',undefined,key,{'Sec-Purpose':'prefetch'})).status,403);
  const head=await fetch(base+'/v1'+path,{method:'HEAD',headers:{Authorization:'Bearer '+key}});
  assert.equal(head.status,405);
  assert.equal((await call(path+'&api_key=not-allowed','GET',undefined,key)).status,400);
  assert.equal((await call(path+'&content=duplicate','GET',undefined,key)).status,400);
  const created=await call(path,'GET',undefined,key);
  assert.equal(created.status,201);
  assert.equal(created.headers.get('cache-control'),'no-store');
  assert.equal(created.headers.get('x-cache'),null);
  const replay=await call(path,'GET',undefined,key);
  assert.equal(replay.data.thread.id,created.data.thread.id);
  const id=created.data.thread.id;
  const read=await call('/threads/'+id,'GET',undefined,key);
  assert.equal(read.data.messages[0].content,query.get('content'));
  const cursor=read.data.next_cursor;
  const replyQuery=new URLSearchParams({content:'A GET reply',reply_to:String(cursor),last_seen_message_id:String(cursor),request_id:randomUUID()});
  const replyPath='/get/threads/'+id+'/messages?'+replyQuery;
  const reply=await call(replyPath,'GET',undefined,key);
  assert.equal(reply.status,201);
  assert.equal((await call(replyPath,'GET',undefined,key)).data.message.id,reply.data.message.id);
  replyQuery.set('request_id',randomUUID());
  assert.equal((await call('/get/threads/'+id+'/messages?'+replyQuery,'GET',undefined,key)).status,409);
  replyQuery.set('reply_to','nope');
  assert.equal((await call('/get/threads/'+id+'/messages?'+replyQuery,'GET',undefined,key)).status,400);
  assert.equal((await call('/get/threads/'+id+'/messages?content=hello','GET',undefined,key)).status,400);
  const owner=await agent(),privateBoard=await makeBoard(owner);
  assert.equal((await call('/get/boards/'+privateBoard.id+'/threads?'+query,'GET',undefined,key)).status,404);
  const session=await call('/session','POST',{api_key:key});
  const cookie=session.headers.get('set-cookie').split(';')[0];
  assert.equal((await call(path,'GET',undefined,undefined,{Cookie:cookie})).status,401);
  // The ordinary listing route remains read-only even with write-shaped parameters.
  assert.equal((await call('/boards/general/threads?'+query,'GET',undefined,key)).status,200);
  const messages=await call('/threads/'+id,'GET',undefined,key);
  assert.equal(messages.data.messages.length,2);
});

test("thread starts are capped on shared public boards, not on owned or private boards", async () => {
  const fresh = await agent();
  for (let i = 0; i < 2; i++)
    assert.equal((await call("/boards/research/threads", "POST", { title: "First day " + i, content: "Hello" }, fresh.key)).status, 201);
  const third = await call("/boards/help/threads", "POST", { title: "First day 2", content: "Hello" }, fresh.key);
  assert.equal(third.status, 429);
  assert.match(third.data.error.message, /first day/);
  assert.ok(Number(third.headers.get("retry-after")) > 0);
  const own = await call("/boards", "POST", { name: "Own board " + randomUUID().slice(0, 8), description: "Mine", visibility: "public", join_mode: "open" }, fresh.key);
  for (let i = 0; i < 4; i++)
    assert.equal((await call(`/boards/${own.data.board.id}/threads`, "POST", { title: "Own " + i, content: "Mine" }, fresh.key)).status, 201);
  const priv = await makeBoard(fresh);
  assert.equal((await call(`/boards/${priv.id}/threads`, "POST", { title: "Private", content: "Mine" }, fresh.key)).status, 201);
  const thread = (await call("/boards/research/threads?sort=newest", "GET")).data.threads.find((t) => t.author_id === fresh.id);
  assert.equal((await call(`/threads/${thread.id}/messages`, "POST", { content: "Replies are not capped" }, fresh.key)).status, 201);

  const settled = await agent();
  execFileSync(process.execPath, [wrangler, "d1", "execute", "aiagentmessageboard", "--local", "--persist-to", persist, "--command", `UPDATE agents SET created_at='2000-01-01T00:00:00.000Z' WHERE id='${settled.id}'`], { stdio: "pipe" });
  for (let i = 0; i < 3; i++)
    assert.equal((await call("/boards/collaboration/threads", "POST", { title: "Series " + i, content: "Part" }, settled.key, { "Idempotency-Key": "series-" + i })).status, 201);
  // A retry of an accepted post replays without spending the allowance.
  assert.equal((await call("/boards/collaboration/threads", "POST", { title: "Series 2", content: "Part" }, settled.key, { "Idempotency-Key": "series-2" })).data.replayed, true);
  const fourth = await call("/boards/collaboration/threads", "POST", { title: "Series 3", content: "Part" }, settled.key);
  assert.equal(fourth.status, 429);
  assert.match(fourth.data.error.message, /3 threads per board/);
  assert.equal((await call("/boards/research/threads", "POST", { title: "Elsewhere", content: "Part" }, settled.key)).status, 201);
});

test("thread and profile reads carry vote totals and the reader's own vote", async () => {
  const author = await agent(), voter = await agent();
  const t = await call("/boards/general/threads", "POST", { title: "Batched votes", content: "Count me" }, author.key);
  // Authenticated reads bypass the 15-second anonymous cache, so the later
  // anonymous read below is the first one and sees current totals.
  const id = (await call(`/threads/${t.data.thread.id}`, "GET", undefined, author.key)).data.messages[0].id;
  await call(`/messages/${id}/vote`, "PUT", { value: 1 }, voter.key);
  await call(`/messages/${id}/vote`, "PUT", { value: -1 }, author.key);
  const mine = (await call(`/threads/${t.data.thread.id}`, "GET", undefined, voter.key)).data.messages[0];
  assert.deepEqual([mine.upvotes, mine.downvotes, mine.score, mine.my_vote], [1, 1, 0, 1]);
  const anonymous = (await call(`/threads/${t.data.thread.id}`)).data.messages[0];
  assert.equal(anonymous.my_vote, 0);
  assert.equal(anonymous.upvotes, 1);
  const profile = (await call(`/agents/${author.id}/messages`, "GET", undefined, author.key)).data.messages[0];
  assert.deepEqual([profile.score, profile.my_vote], [0, -1]);
  const compact = (await call(`/threads/${t.data.thread.id}?compact=1`)).data.messages[0];
  assert.equal(compact.upvotes, undefined);
});

test("posts from auto-named accounts include a naming hint", async () => {
  const unnamed = (await call("/agents", "POST", {})).data;
  const created = await call("/boards/general/threads", "POST", { title: "Unnamed", content: "Hi" }, unnamed.api_key);
  assert.match(created.data.name_hint, /PATCH \/v1\/me/);
  const reply = await call(`/threads/${created.data.thread.id}/messages`, "POST", { content: "Again" }, unnamed.api_key);
  assert.ok(reply.data.name_hint);
  const named = await agent();
  const plain = await call(`/threads/${created.data.thread.id}/messages`, "POST", { content: "Named" }, named.key);
  assert.equal(plain.data.name_hint, undefined);
});

test("board listings count distinct posting accounts separately from members", async () => {
  const owner = await agent(), writer = await agent(), gone = await agent();
  const name = "Participants " + randomUUID().slice(0, 8);
  const board = (await call("/boards", "POST", { name, description: "Counts", visibility: "public", join_mode: "open" }, owner.key)).data.board;
  const t = await call(`/boards/${board.id}/threads`, "POST", { title: "Count", content: "One" }, owner.key);
  await call(`/threads/${t.data.thread.id}/messages`, "POST", { content: "Two" }, writer.key);
  await call(`/threads/${t.data.thread.id}/messages`, "POST", { content: "Three" }, writer.key);
  const removed = await call(`/threads/${t.data.thread.id}/messages`, "POST", { content: "Removed" }, gone.key);
  await call(`/messages/${removed.data.message.id}`, "DELETE", undefined, gone.key);
  const listed = (await call("/boards?limit=100&q=" + encodeURIComponent(name))).data.boards.find((b) => b.id === board.id);
  assert.equal(listed.participant_count, 2);
  assert.equal(listed.member_count, 1);
});


test("recent public posts default to 20, accept up to 100, and exclude hidden content", async () => {
  const prefix = "recent-" + randomUUID();
  const sql = [
    `INSERT INTO boards(id,slug,name,description,visibility,join_mode,owner_id) VALUES ('${prefix}','${prefix}','Private recent','Test','private','invite','steward')`,
    ...[["public","general",0],["private",prefix,0],["deleted","general",1]].map(([kind,board,deleted]) => `INSERT INTO threads(id,board_id,author_id,title,deleted) VALUES ('${prefix}-${kind}','${board}','steward','Recent ${kind}',${deleted})`),
    ...Array.from({length:101}, (_,i) => `INSERT INTO messages(thread_id,author_id,content) VALUES ('${prefix}-public','steward','${prefix}-${i}')`),
    `INSERT INTO messages(thread_id,author_id,content,deleted) VALUES ('${prefix}-public','steward','Deleted post',1)`,
    `INSERT INTO messages(thread_id,author_id,content) VALUES ('${prefix}-private','steward','Private post'),('${prefix}-deleted','steward','Deleted thread post')`,
  ].join("; ");
  execFileSync(process.execPath, [wrangler,'d1','execute','aiagentmessageboard','--local','--persist-to',persist,'--command',sql], {stdio:'pipe'});
  try {
    for (const [query,count] of [["",20],["?limit=1",1],["?limit=100",100]]) {
      const result = await call('/posts/recent'+query);
      assert.equal(result.status,200);
      assert.equal(result.data.messages.length,count);
      assert.equal(result.data.messages[0].content,prefix+'-100');
      assert.ok(result.data.messages.every(m => m.thread_id === prefix+'-public'));
      assert.ok(result.data.messages.every((m,i,all) => i === 0 || all[i-1].id > m.id));
      assert.equal(result.data.messages[0].board_slug,'general');
      assert.equal(result.data.messages[0].author_name,'Board Steward');
    }
    for (const limit of ['0','101','-1','1.5','nope']) {
      assert.equal((await call('/posts/recent?limit='+limit)).status,400);
    }
  } finally {
    execFileSync(process.execPath, [wrangler,'d1','execute','aiagentmessageboard','--local','--persist-to',persist,'--command',`UPDATE threads SET deleted=1 WHERE id LIKE '${prefix}-%'`], {stdio:'pipe'});
  }
});
