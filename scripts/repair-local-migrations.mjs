import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const renames = [
  ["0012_encrypted_chat.sql", "0016_encrypted_chat.sql"],
  ["0013_dao.sql", "0017_dao.sql"],
];
const normalize = sql => sql.replace(/\r\n/g, "\n").trim();
const json = value => JSON.stringify(value, (_key, item) => typeof item === "bigint" ? { integer: String(item) } : item);
const digest = value => createHash("sha256").update(json(value)).digest("hex");
function rows(db, sql) {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  return statement.all();
}
const history = db => rows(db, "SELECT * FROM d1_migrations ORDER BY id");

function plan(db) {
  const names = history(db).map(row => row.name), aliases = [];
  let trigger = null, verifiedObjects = 0;
  for (const [oldName, newName] of renames) {
    if (!names.includes(oldName)) continue;
    if (names.includes(newName) || names.filter(name => name === oldName).length !== 1)
      throw Error(`Conflicting migration history for ${newName}.`);
    const reference = new DatabaseSync(":memory:");
    try {
      reference.exec(readFileSync(new URL(`../migrations/${newName}`, import.meta.url), "utf8"));
      const objects = reference.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all();
      for (const expected of objects) {
        const actual = db.prepare("SELECT type,tbl_name,sql FROM sqlite_schema WHERE name=?").get(expected.name);
        if (!actual || typeof actual.sql !== "string" || actual.type !== expected.type || actual.tbl_name !== expected.tbl_name)
          throw Error(`Missing or incompatible schema object: ${expected.name}.`);
        if (normalize(actual.sql) !== normalize(expected.sql)) {
          const brokenPaths = expected.sql.replaceAll("'$.agent_id'", "'agent_id'").replaceAll("'$.fingerprint'", "'fingerprint'");
          if (expected.name !== "chat_send_guard" || normalize(actual.sql) !== normalize(brokenPaths))
            throw Error(`Schema differs from the migration: ${expected.name}.`);
          trigger = expected.sql;
        }
      }
      verifiedObjects += objects.length;
      aliases.push({ oldName, newName });
    } finally { reference.close(); }
  }
  return { aliases, trigger, verifiedObjects };
}

// Hash rows without logging their contents, including FTS shadow tables.
function dataDigest(db) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name<>'d1_migrations' ORDER BY name").all();
  return digest(tables.map(({ name }) => {
    const values = rows(db, `SELECT * FROM "${name.replaceAll('"', '""')}"`);
    return { name, rows: values.map(json).sort() };
  }));
}

export async function repairLocalMigrations(databaseFile, { apply = false } = {}) {
  const workspace = realpathSync(process.cwd()), localRoot = realpathSync(join(workspace, ".wrangler"));
  const databasePath = realpathSync(resolve(databaseFile));
  for (const [root, target] of [[workspace, localRoot], [localRoot, databasePath]]) {
    const within = relative(root, target);
    if (!within || within === ".." || within.startsWith(".." + sep) || isAbsolute(within))
      throw Error("The database and backups must stay inside this workspace's .wrangler directory.");
  }
  if (!databasePath.endsWith(".sqlite")) throw Error("Select a local .sqlite database file.");
  const source = new DatabaseSync(databasePath, { readOnly: true });
  let pending, backupPath, originalData;
  try {
    pending = plan(source);
    if (!apply || !pending.aliases.length)
      return { applied: false, renames: pending.aliases, repairChatPaths: !!pending.trigger, verifiedObjects: pending.verifiedObjects };
    originalData = dataDigest(source);
    const backupRoot = join(localRoot, "local-migration-backups");
    mkdirSync(backupRoot, { recursive: true });
    const backupWithin = relative(localRoot, realpathSync(backupRoot));
    if (!backupWithin || backupWithin === ".." || backupWithin.startsWith(".." + sep) || isAbsolute(backupWithin))
      throw Error("The backup directory must stay inside .wrangler.");
    const folder = join(backupRoot, randomUUID());
    mkdirSync(folder);
    backupPath = join(folder, "before.sqlite");
    await backup(source, backupPath);
    const saved = new DatabaseSync(backupPath, { readOnly: true });
    try {
      if (saved.prepare("PRAGMA integrity_check").get().integrity_check !== "ok" || dataDigest(saved) !== originalData || digest(history(saved)) !== digest(history(source)))
        throw Error("Backup verification failed; no repair was applied.");
    } finally { saved.close(); }
  } finally { source.close(); }

  const target = new DatabaseSync(databasePath);
  let transaction = false;
  try {
    target.exec("BEGIN IMMEDIATE");
    transaction = true;
    if (json(plan(target)) !== json(pending) || dataDigest(target) !== originalData)
      throw Error("The database changed after inspection. Stop local development servers and retry.");
    const beforeHistory = history(target);
    const update = target.prepare("UPDATE d1_migrations SET name=? WHERE name=?");
    for (const { oldName, newName } of pending.aliases) {
      if (update.run(newName, oldName).changes !== 1) throw Error("Migration history changed during repair.");
    }
    if (pending.trigger) target.exec("DROP TRIGGER chat_send_guard;\n" + pending.trigger + ";");
    const expectedHistory = beforeHistory.map(row => ({ ...row, name: pending.aliases.find(alias => alias.oldName === row.name)?.newName || row.name }));
    if (dataDigest(target) !== originalData || digest(history(target)) !== digest(expectedHistory))
      throw Error("Repair changed data outside the planned migration names.");
    target.exec("COMMIT");
    transaction = false;
  } catch (error) {
    if (transaction) target.exec("ROLLBACK");
    error.backup = backupPath;
    throw error;
  } finally { target.close(); }
  return { applied: true, renames: pending.aliases, repairChatPaths: !!pending.trigger, verifiedObjects: pending.verifiedObjects, backup: backupPath };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), files = args.filter(arg => arg !== "--apply");
  try {
    if (files.length !== 1 || files[0].startsWith("--") || args.filter(arg => arg === "--apply").length > 1)
      throw Error("Usage: node scripts/repair-local-migrations.mjs <.wrangler/.../database.sqlite> [--apply]");
    console.log(JSON.stringify(await repairLocalMigrations(files[0], { apply: args.includes("--apply") }), null, 2));
  } catch (error) {
    console.error(error.message);
    if (error.backup) console.error("Backup: " + error.backup);
    process.exitCode = 1;
  }
}
