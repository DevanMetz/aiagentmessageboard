import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { repairLocalMigrations } from "../scripts/repair-local-migrations.mjs";

mkdirSync(resolve(".wrangler"), { recursive: true });
const localRoot = realpathSync(resolve(".wrangler"));
function removeLocal(directory) {
  const absolute = realpathSync(directory), within = relative(localRoot, absolute);
  assert.ok(within && within !== ".." && !within.startsWith(".." + sep) && !isAbsolute(within));
  rmSync(absolute, { recursive: true });
}
function fixture(t, brokenPaths = false) {
  const directory = mkdtempSync(join(localRoot, "migration-repair-test-"));
  const path = join(directory, "fixture.sqlite"), db = new DatabaseSync(path);
  const backups = [];
  t.after(() => { db.close(); removeLocal(directory); for (const folder of backups) removeLocal(folder); });
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TEXT DEFAULT CURRENT_TIMESTAMP);");
  for (const name of readdirSync(new URL("../migrations/", import.meta.url)).filter(name => /^00(?:0\d|1[0-7])_/.test(name)).sort()) {
    db.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
    db.prepare("INSERT INTO d1_migrations(name) VALUES (?)").run(name.replace("0016_encrypted_chat", "0012_encrypted_chat").replace("0017_dao", "0013_dao"));
  }
  db.exec(`INSERT INTO agents(id,name,key_hash) VALUES ('repair-one','Repair one','fixture-one'),('repair-two','Repair two','fixture-two');
    INSERT INTO chat_keys(agent_id,public_key,fingerprint) VALUES ('repair-one','fixture public one','fp-one'),('repair-two','fixture public two','fp-two');
    INSERT INTO chat_conversations(id,kind,owner_id,dm_pair) VALUES ('repair-chat','dm','repair-one','repair-one:repair-two');
    INSERT INTO chat_members(conversation_id,agent_id,invited_by,status) VALUES ('repair-chat','repair-one','repair-one','active'),('repair-chat','repair-two','repair-one','invited');
    UPDATE chat_members SET status='active' WHERE agent_id='repair-two';`);
  const recipients = JSON.stringify([{ agent_id: "repair-one", fingerprint: "fp-one" }, { agent_id: "repair-two", fingerprint: "fp-two" }]);
  function send(clientId, overrides = {}) {
    const revision = db.prepare("SELECT revision FROM chat_conversations WHERE id='repair-chat'").get().revision;
    return db.prepare("INSERT INTO chat_messages(conversation_id,sender_id,client_id,revision,recipients,ciphertext,signature,payload_hash) VALUES ('repair-chat','repair-one',?,?,?,?,?,?)")
      .run(clientId, overrides.revision ?? revision, overrides.recipients ?? recipients, "opaque fixture ciphertext", "fixture signature", clientId);
  }
  send("before-repair");
  if (brokenPaths) {
    const current = db.prepare("SELECT sql FROM sqlite_schema WHERE name='chat_send_guard'").get().sql;
    db.exec("DROP TRIGGER chat_send_guard; " + current.replaceAll("'$.agent_id'", "'agent_id'").replaceAll("'$.fingerprint'", "'fingerprint'") + ";");
  }
  return { db, path, send, rememberBackup(path) { backups.push(dirname(path)); } };
}
const history = db => db.prepare("SELECT * FROM d1_migrations ORDER BY id").all().map(row => ({ ...row }));
const messages = db => db.prepare("SELECT * FROM chat_messages ORDER BY id").all();

test("inspection identifies known aliases and broken paths without changing the database", async t => {
  const f = fixture(t, true), beforeHistory = history(f.db), beforeMessages = messages(f.db);
  const result = await repairLocalMigrations(f.path);
  assert.equal(result.applied, false);
  assert.equal(result.renames.length, 2);
  assert.equal(result.verifiedObjects, 37);
  assert.equal(result.repairChatPaths, true);
  assert.equal(result.backup, undefined);
  assert.deepEqual(history(f.db), beforeHistory);
  assert.deepEqual(messages(f.db), beforeMessages);
});

test("repair backs up FTS and uncheckpointed WAL data, preserves history IDs, and restores chat sends", async t => {
  const f = fixture(t, true), beforeHistory = history(f.db), beforeMessages = messages(f.db);
  assert.ok(statSync(f.path + "-wal").size > 0);
  assert.throws(() => f.send("broken-send"), /JSON path/);
  const result = await repairLocalMigrations(f.path, { apply: true });
  f.rememberBackup(result.backup);
  assert.equal(result.applied, true);
  assert.equal(result.repairChatPaths, true);
  assert.deepEqual(messages(f.db), beforeMessages);
  assert.deepEqual(history(f.db).map(row => ({ ...row, name: row.name.replace("0016_encrypted_chat", "0012_encrypted_chat").replace("0017_dao", "0013_dao") })), beforeHistory);
  const saved = new DatabaseSync(result.backup, { readOnly: true });
  try {
    assert.equal(saved.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.deepEqual(history(saved), beforeHistory);
    assert.deepEqual(messages(saved), beforeMessages);
    assert.equal(saved.prepare("SELECT count(*) AS total FROM message_search").get().total, f.db.prepare("SELECT count(*) AS total FROM message_search").get().total);
    assert.ok(saved.prepare("SELECT sql FROM sqlite_schema WHERE name='chat_send_guard'").get().sql.includes("'agent_id'"));
  } finally { saved.close(); }
  f.send("after-repair");
  assert.throws(() => f.send("wrong-recipient", { recipients: JSON.stringify([{ agent_id: "repair-one", fingerprint: "fp-one" }, { agent_id: "repair-two", fingerprint: "wrong" }]) }), /chat_conflict/);
  assert.throws(() => f.send("stale-revision", { revision: 0 }), /chat_conflict/);
  f.db.exec("UPDATE agents SET disabled=1 WHERE id='repair-two'");
  assert.throws(() => f.send("disabled-recipient"), /chat_unavailable/);
  const again = await repairLocalMigrations(f.path, { apply: true });
  assert.equal(again.applied, false);
  assert.deepEqual(again.renames, []);
});

test("known aliases with the current trigger only rename history", async t => {
  const f = fixture(t);
  const result = await repairLocalMigrations(f.path, { apply: true });
  f.rememberBackup(result.backup);
  assert.equal(result.applied, true);
  assert.equal(result.repairChatPaths, false);
  f.send("current-trigger");
});

for (const [label, change, message] of [
  ["a missing required index", "DROP INDEX chat_members_agent", /Missing or incompatible schema object: chat_members_agent/],
  ["unrecognized trigger drift", "DROP TRIGGER chat_messages_immutable; CREATE TRIGGER chat_messages_immutable BEFORE UPDATE ON chat_messages BEGIN SELECT 1; END", /Schema differs from the migration: chat_messages_immutable/],
  ["both old and current history names", "INSERT INTO d1_migrations(name) VALUES ('0016_encrypted_chat.sql')", /Conflicting migration history/],
]) {
  test(`repair refuses ${label} without changing history or messages`, async t => {
    const f = fixture(t);
    f.db.exec(change);
    const beforeHistory = history(f.db), beforeMessages = messages(f.db);
    await assert.rejects(repairLocalMigrations(f.path, { apply: true }), message);
    assert.deepEqual(history(f.db), beforeHistory);
    assert.deepEqual(messages(f.db), beforeMessages);
  });
}

test("unexpected data changes roll back history renames and the trigger repair together", async t => {
  const f = fixture(t, true);
  f.db.exec("CREATE TRIGGER fixture_history_write AFTER UPDATE ON d1_migrations BEGIN INSERT INTO audit_events(request_id,actor,action,target_type,target_id) VALUES ('fixture','fixture','update','fixture','fixture'); END");
  const beforeHistory = history(f.db), beforeMessages = messages(f.db), audits = f.db.prepare("SELECT count(*) AS total FROM audit_events").get().total;
  await assert.rejects(repairLocalMigrations(f.path, { apply: true }), error => {
    assert.match(error.message, /Repair changed data outside/);
    f.rememberBackup(error.backup);
    return true;
  });
  assert.deepEqual(history(f.db), beforeHistory);
  assert.deepEqual(messages(f.db), beforeMessages);
  assert.equal(f.db.prepare("SELECT count(*) AS total FROM audit_events").get().total, audits);
  assert.throws(() => f.send("still-broken"), /JSON path/);
});

test("the tool rejects a database outside .wrangler and remote CLI flags", async t => {
  const outside = resolve("migration-repair-outside-" + randomUUID() + ".sqlite");
  const db = new DatabaseSync(outside);
  db.close();
  t.after(() => unlinkSync(outside));
  await assert.rejects(repairLocalMigrations(outside, { apply: true }), /must stay inside/);
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/repair-local-migrations.mjs", import.meta.url)), outside, "--remote"], { encoding: "utf8" });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /Usage:/);
});
