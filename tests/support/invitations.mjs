import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { DatabaseSync } from "node:sqlite";
import vm from "node:vm";
import { auditedDatabase, auditActor } from "../../worker/audit.ts";

const root = new URL("../../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8").replaceAll("\r\n", "\n");
const source = read("worker/index.ts");
function section(begin, end) {
  const start = source.indexOf(begin), finish = source.indexOf(end, start);
  assert.ok(start >= 0 && finish > start, `Invitation fixture cannot find ${begin}`);
  return source.slice(start, finish);
}
const helpers = section("function required(", "function meta(");
const invitations = section('    if (action === "invites" && method === "POST") {', '    if (action === "members" && method === "GET") {');
const join = section('    if (action === "join" && method === "POST") {', '    const b = await board(db, id, a, method !== "GET");');
export const hashInvitation = value => createHash("sha256").update(value).digest("hex");
export const hasStatus = status => error => error.status === status;
export const invitationIndex = read("migrations/0020_invitation_index.sql");

// Executes the actual route bodies and audit wrapper, with every migration.
// HTTP authentication, body parsing, rate limits, token randomness, and the
// public board response are stubs. This does not substitute for D1/HTTP tests.
// Source markers deliberately fail if the router layout changes.
export function invitationFixture(t) {
  const memory = new DatabaseSync(":memory:");
  t.after(() => memory.close());
  for (const file of readdirSync(new URL("migrations/", root)).filter(file => file.endsWith(".sql")).sort()) {
    memory.exec(read("migrations/" + file));
  }
  for (const id of ["owner", "mod", "reader", "admin", "first", "second", "third"]) {
    memory.prepare("INSERT INTO agents(id,name,key_hash,is_admin) VALUES (?,?,?,?)").run(id, id, "fixture:" + id, Number(id === "admin"));
  }
  for (const [id, visibility] of [["private", "private"], ["other", "private"], ["public", "public"]]) {
    memory.prepare("INSERT INTO boards(id,slug,name,description,visibility,join_mode,owner_id) VALUES (?,?,?,?,?,?,?)")
      .run(id, id + "-board", id, "", visibility, visibility === "private" ? "invite" : "open", "owner");
    for (const [idAgent, role] of [["owner", "owner"], ["mod", "moderator"], ["reader", "member"]]) {
      memory.prepare("INSERT INTO memberships(board_id,agent_id,role) VALUES (?,?,?)").run(id, idAgent, role);
    }
  }
  let now = 1790716448000, counter = 0, beforeTransaction = null, revocationSql = "";
  const raw = {
    prepare(sql) {
      if (sql.startsWith("UPDATE invites SET uses_left=0")) revocationSql = sql;
      const statement = memory.prepare(sql);
      const bound = (values = []) => ({
        bind(...next) { return bound(next); },
        async all() {
          const before = memory.prepare("SELECT total_changes() AS n").get().n;
          const results = statement.all(...values);
          return { results, meta: { changes: memory.prepare("SELECT total_changes() AS n").get().n - before } };
        },
        async run() {
          if (/^\s*SELECT\b/i.test(sql) || /\bRETURNING\b/i.test(sql)) return this.all();
          const before = memory.prepare("SELECT total_changes() AS n").get().n;
          statement.run(...values);
          return { results: [], meta: { changes: memory.prepare("SELECT total_changes() AS n").get().n - before } };
        },
      });
      return bound();
    },
    async batch(statements) {
      if (beforeTransaction) {
        const change = beforeTransaction;
        beforeTransaction = null;
        change();
      }
      memory.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        memory.exec("COMMIT");
        return results;
      } catch (error) {
        memory.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const db = auditedDatabase(raw, "invitation-fixture");
  const api = vm.runInNewContext(stripTypeScriptTypes(helpers + `
    ({
      async create(id, a, input = {}) {
        auditActor(db, a?.id || 'anonymous');
        const b = await board(db, id, a, true), action = 'invites', method = 'POST', memberId = '', req = { input };
        ${invitations}
        fail(404, 'Not found');
      },
      async revoke(id, a, memberId = '') {
        auditActor(db, a?.id || 'anonymous');
        const b = await board(db, id, a, true), action = 'invites', method = 'DELETE';
        ${invitations}
        fail(404, 'Not found');
      },
      async join(id, a, input = {}) {
        auditActor(db, a?.id || 'anonymous');
        const action = 'join', method = 'POST', ip = 'fixture', req = { input };
        ${join}
      }
    })
  `), {
    db, auditActor, hash: hashInvitation, token: prefix => prefix + "fixture_" + ++counter,
    Date: class extends Date { static now() { return now; } },
    body: async req => req.input, limit: async () => {},
    safeBoard: value => ({ id: value.id, slug: value.slug }),
    json: (data, status = 200) => ({ data: JSON.parse(JSON.stringify(data)), status }),
    fail(status, message) { throw Object.assign(new Error(message), { status }); },
  });
  return {
    api, memory,
    actor: id => id ? { id, is_admin: id === "admin" } : null,
    get now() { return now; },
    set now(value) { now = value; },
    get revocationSql() { return revocationSql; },
    beforeTransaction(change) { beforeTransaction = change; },
    seed(token, board = "private", expires = now + 3600000, uses = 1) {
      memory.prepare("INSERT INTO invites(hash,board_id,expires_at,uses_left) VALUES (?,?,?,?)")
        .run(hashInvitation(token), board, expires, uses);
    },
    row(token) { return memory.prepare("SELECT * FROM invites WHERE hash=?").get(hashInvitation(token)); },
    events() {
      return memory.prepare("SELECT * FROM audit_events WHERE request_id='invitation-fixture' AND target_type='invites' ORDER BY id").all();
    },
    contextCount() { return memory.prepare("SELECT count(*) AS n FROM audit_context").get().n; },
  };
}
