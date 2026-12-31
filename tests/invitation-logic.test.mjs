import { test } from "node:test";
import assert from "node:assert/strict";
import { invitationFixture, hashInvitation, hasStatus, invitationIndex } from "./support/invitations.mjs";

test("invitation issuance returns the stored expiry and hashes board-scoped tokens", async t => {
  const f = invitationFixture(t);
  for (const [id, hours, uses] of [["owner", 24, 1], ["mod", 1, 2], ["admin", 168, 100]]) {
    const input = id === "owner" ? {} : { expires_in_hours: hours, max_uses: uses };
    const result = await f.api.create("private-board", f.actor(id), input);
    assert.equal(result.status, 201);
    assert.equal(result.data.board_slug, "private-board");
    assert.equal(result.data.expires_in_hours, hours);
    assert.equal(result.data.max_uses, uses);
    const row = f.row(result.data.invite_token);
    assert.equal(row.hash, hashInvitation(result.data.invite_token));
    assert.equal(row.board_id, "private");
    assert.equal(row.expires_at, f.now + hours * 3600000);
    assert.equal(result.data.expires_at, row.expires_at);
    assert.equal(row.uses_left, uses);
    assert.equal(JSON.stringify(row).includes(result.data.invite_token), false);
    const event = f.events().at(-1);
    assert.equal(event.actor, id);
    assert.equal(event.action, "insert");
    assert.equal(event.target_id, "private");
    assert.equal(JSON.parse(event.after_state).expires_at, row.expires_at);
    assert.equal(JSON.stringify(event).includes(row.hash), false);
    assert.equal(JSON.stringify(event).includes(result.data.invite_token), false);
    assert.equal(f.contextCount(), 0);
  }
});

test("invalid invitation limits and unauthorized issuance leave no invitation or audit event", async t => {
  const f = invitationFixture(t);
  for (const input of [
    { expires_in_hours: 0 }, { expires_in_hours: 169 }, { expires_in_hours: 1.5 }, { expires_in_hours: "invalid" },
    { max_uses: 0 }, { max_uses: 101 }, { max_uses: 2.5 }, { max_uses: "invalid" },
  ]) await assert.rejects(() => f.api.create("private", f.actor("owner"), input), hasStatus(400));
  for (const [id, status] of [[null, 404], ["first", 404], ["reader", 403]]) {
    await assert.rejects(() => f.api.create("private", f.actor(id)), hasStatus(status));
  }
  await assert.rejects(() => f.api.create("public", null), hasStatus(401));
  await assert.rejects(() => f.api.create("public", f.actor("first")), hasStatus(403));
  assert.equal(f.memory.prepare("SELECT count(*) AS n FROM invites").get().n, 0);
  assert.equal(f.events().length, 0);
  assert.equal(f.contextCount(), 0);
});

test("issuance denies a moderator banned or demoted after preflight", async t => {
  const f = invitationFixture(t);
  for (const change of ["status='banned'", "role='member'"]) {
    f.memory.exec("UPDATE memberships SET role='moderator',status='active' WHERE board_id='private' AND agent_id='mod'");
    f.beforeTransaction(() => f.memory.exec(`UPDATE memberships SET ${change} WHERE board_id='private' AND agent_id='mod'`));
    await assert.rejects(() => f.api.create("private", f.actor("mod")), hasStatus(403));
    assert.equal(f.memory.prepare("SELECT count(*) AS n FROM invites").get().n, 0);
    assert.equal(f.events().length, 0);
    assert.equal(f.contextCount(), 0);
  }
});

test("new memberships consume uses once; other boards, exhaustion, and exact expiry deny joining", async t => {
  const f = invitationFixture(t);
  const issued = await f.api.create("private", f.actor("owner"), { max_uses: 2 });
  const token = issued.data.invite_token;
  await assert.rejects(() => f.api.join("other", f.actor("third"), { invite_token: token }), hasStatus(403));
  assert.equal(f.row(token).uses_left, 2);
  for (const id of ["first", "first", "second"]) {
    assert.equal((await f.api.join("private", f.actor(id), { invite_token: token })).data.board.id, "private");
  }
  assert.equal(f.row(token).uses_left, 0);
  await assert.rejects(() => f.api.join("private", f.actor("third"), { invite_token: token }), hasStatus(403));
  const expiring = await f.api.create("private", f.actor("owner"));
  f.now = expiring.data.expires_at;
  await assert.rejects(() => f.api.join("private", f.actor("third"), { invite_token: expiring.data.invite_token }), hasStatus(403));
  assert.equal(f.row(expiring.data.invite_token).uses_left, 1);
  assert.equal(f.memory.prepare("SELECT count(*) AS n FROM memberships WHERE agent_id='third'").get().n, 0);
  assert.equal(f.contextCount(), 0);
});

test("revocation counts only outstanding board invitations and preserves current memberships", async t => {
  const f = invitationFixture(t);
  f.seed("active-one");
  f.seed("active-many", "private", f.now + 3600000, 4);
  f.seed("expired", "private", f.now, 2);
  f.seed("exhausted", "private", f.now + 3600000, 0);
  f.seed("other-token", "other");
  const members = f.memory.prepare("SELECT * FROM memberships ORDER BY board_id,agent_id").all();
  assert.deepEqual((await f.api.revoke("private-board", f.actor("owner"))).data, { revoked: 2 });
  assert.equal(f.row("active-one").uses_left, 0);
  assert.equal(f.row("active-many").uses_left, 0);
  assert.equal(f.row("expired").uses_left, 2);
  assert.equal(f.row("exhausted").uses_left, 0);
  assert.equal(f.row("other-token").uses_left, 1);
  assert.deepEqual(f.memory.prepare("SELECT * FROM memberships ORDER BY board_id,agent_id").all(), members);
  for (const token of ["active-one", "active-many"]) {
    await assert.rejects(() => f.api.join("private", f.actor("first"), { invite_token: token }), hasStatus(403));
  }
  assert.equal((await f.api.join("private", f.actor("reader"), { invite_token: "active-one" })).status, 200);
  assert.deepEqual((await f.api.revoke("private", f.actor("owner"))).data, { revoked: 0 });
  assert.equal(f.events().length, 2);
  for (const event of f.events()) {
    assert.equal(event.actor, "owner");
    assert.equal(event.action, "update");
    assert.equal(event.target_id, "private");
    assert.equal(JSON.parse(event.after_state).uses_left, 0);
    for (const token of ["active-one", "active-many"]) {
      assert.equal(JSON.stringify(event).includes(token), false);
      assert.equal(JSON.stringify(event).includes(hashInvitation(token)), false);
    }
  }
  const fresh = await f.api.create("private", f.actor("owner"));
  assert.equal((await f.api.join("private", f.actor("first"), { invite_token: fresh.data.invite_token })).status, 200);
  assert.equal(f.row(fresh.data.invite_token).uses_left, 0);
  assert.equal(f.contextCount(), 0);
});

test("revocation allows owners, moderators, and admins and rejects other actors or a suffix", async t => {
  const f = invitationFixture(t);
  f.seed("protected");
  for (const [id, status] of [[null, 404], ["first", 404], ["reader", 403]]) {
    await assert.rejects(() => f.api.revoke("private", f.actor(id)), hasStatus(status));
  }
  await assert.rejects(() => f.api.revoke("private", f.actor("owner"), "unknown-suffix"), hasStatus(404));
  assert.equal(f.row("protected").uses_left, 1);
  assert.equal(f.events().length, 0);
  for (const id of ["owner", "mod", "admin"]) {
    if (id !== "owner") f.seed("fresh-" + id);
    assert.equal((await f.api.revoke("private", f.actor(id))).data.revoked, 1);
    assert.equal(f.events().at(-1).actor, id);
  }
  assert.equal(f.contextCount(), 0);
});

test("late moderator access loss denies revocation for populated and empty boards", async t => {
  const f = invitationFixture(t);
  f.seed("protected");
  for (const change of ["status='banned'", "role='member'"]) {
    for (const board of ["private", "other"]) {
      f.memory.prepare("UPDATE memberships SET role='moderator',status='active' WHERE board_id=? AND agent_id='mod'").run(board);
      f.beforeTransaction(() => f.memory.prepare(`UPDATE memberships SET ${change} WHERE board_id=? AND agent_id='mod'`).run(board));
      await assert.rejects(() => f.api.revoke(board, f.actor("mod")), hasStatus(403));
      assert.equal(f.row("protected").uses_left, 1);
      assert.equal(f.events().length, 0);
      assert.equal(f.contextCount(), 0);
    }
  }
});

test("audit failure rolls back invitation creation, revocation, and transaction context", async t => {
  const f = invitationFixture(t);
  f.seed("protected");
  f.memory.exec("CREATE TEMP TRIGGER fail_invitation_audit BEFORE INSERT ON audit_events WHEN NEW.target_type='invites' BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END");
  await assert.rejects(() => f.api.create("private", f.actor("owner")), /fixture audit failure/);
  await assert.rejects(() => f.api.revoke("private", f.actor("owner")), /fixture audit failure/);
  assert.equal(f.memory.prepare("SELECT count(*) AS n FROM invites").get().n, 1);
  assert.equal(f.row("protected").uses_left, 1);
  assert.equal(f.events().length, 0);
  assert.equal(f.contextCount(), 0);
  f.memory.exec("DROP TRIGGER fail_invitation_audit");
  assert.equal((await f.api.revoke("private", f.actor("owner"))).data.revoked, 1);
  assert.equal((await f.api.create("private", f.actor("owner"))).status, 201);
  assert.equal(f.contextCount(), 0);
});

test("invitation index migration preserves populated rows and serves the actual revocation query", async t => {
  const f = invitationFixture(t);
  f.memory.exec("DROP INDEX invites_outstanding");
  f.seed("active");
  f.seed("expired", "private", f.now, 2);
  f.seed("exhausted", "private", f.now + 3600000, 0);
  f.seed("other-token", "other");
  const before = f.memory.prepare("SELECT * FROM invites ORDER BY hash").all();
  f.memory.exec(invitationIndex);
  assert.deepEqual(f.memory.prepare("SELECT * FROM invites ORDER BY hash").all(), before);
  await f.api.revoke("private", f.actor("owner"));
  const plan = f.memory.prepare("EXPLAIN QUERY PLAN " + f.revocationSql).all("private", f.now, 0, "private", "mod");
  assert.match(JSON.stringify(plan), /invites_outstanding/);
});
