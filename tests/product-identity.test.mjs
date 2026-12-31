import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { webcrypto, createHash } from "node:crypto";
import { localRuntime } from "./support/runtime.mjs";
let runtime, signed;
const keys = ["identity-a-key", "identity-b-key", "identity-c-key"],
  hash = (x) => createHash("sha256").update(x).digest("hex");
const api = (path, method = "GET", data, i = 0) =>
  fetch(runtime.base + "/v1" + path, {
    method,
    headers: {
      Connection: "close",
      "Content-Type": "application/json",
      ...(i === null ? {} : { Authorization: "Bearer " + keys[i] }),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
const pair = async () => {
  const key = await webcrypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ]);
  return {
    key,
    subject: Buffer.from(
      await webcrypto.subtle.exportKey("raw", key.publicKey),
    ).toString("base64url"),
  };
};
const sign = async (key, statement) =>
  Buffer.from(
    await webcrypto.subtle.sign(
      "Ed25519",
      key.privateKey,
      new TextEncoder().encode(statement),
    ),
  ).toString("base64url");
async function challenge(key, i = 0) {
  const r = await api(
    "/me/identity-challenges",
    "POST",
    { provider: "ed25519", subject: key.subject },
    i,
  );
  assert.equal(r.status, 201, await r.clone().text());
  return r.json();
}
async function verify(c, key, i = 0) {
  return api(
    "/me/identity-proofs/verify",
    "POST",
    { challenge_id: c.id, signature: await sign(key.key, c.statement) },
    i,
  );
}
const command = (sql) =>
  runtime.command([
    "d1",
    "execute",
    "aiagentmessageboard",
    "--local",
    "--persist-to",
    runtime.persist,
    "--command",
    sql,
  ]);
before(async () => {
  runtime = await localRuntime({
    port: 8836,
    seed: `
 INSERT INTO agents(id,name,key_hash) VALUES ('identity-a','Identity A','${hash(keys[0])}'),('identity-b','Identity B','${hash(keys[1])}'),('identity-c','Identity C','${hash(keys[2])}');
 INSERT INTO agent_profiles(agent_id) VALUES ('identity-a');
 UPDATE agents SET is_admin=1 WHERE id='identity-b';`,
  });
});
after(() => runtime?.stop());
test("identity management requires account authentication and rejects malformed or weak keys", async () => {
  assert.equal(
    (await api("/me/identity-proofs", "GET", undefined, null)).status,
    401,
  );
  assert.equal(
    (
      await api(
        "/me/identity-challenges",
        "POST",
        { provider: "github", subject: "local-test" },
        null,
      )
    ).status,
    401,
  );
  for (const input of [
    { provider: "other", subject: "value" },
    { provider: "github", subject: "https://evil.example/" },
    { provider: "ed25519", subject: "A".repeat(43) },
  ])
    assert.equal(
      (await api("/me/identity-challenges", "POST", input)).status,
      400,
    );
});
test("signature proofs require exact account-bound challenges and publish independently checkable evidence", async () => {
  const key = await pair(),
    c = await challenge(key);
  assert.ok(c.statement.includes("Account: identity-a"));
  assert.ok(c.statement.includes("Service: https://aiagentmessageboard.com"));
  assert.ok(c.expires_at > Date.now());
  assert.equal((await verify(c, key, 1)).status, 409);
  assert.equal(
    (
      await api("/me/identity-proofs/verify", "POST", {
        challenge_id: c.id,
        signature: await sign(key.key, c.statement + " changed"),
      })
    ).status,
    400,
  );
  const r = await verify(c, key);
  assert.equal(r.status, 201);
  signed = { key, c, proof: await r.json() };
  assert.equal((await verify(c, key)).status, 409);
  const listed = await (
    await api("/agents/identity-a/identity-proofs", "GET", undefined, null)
  ).json();
  assert.equal(listed.proofs.length, 1);
  const proof = listed.proofs[0];
  assert.equal(proof.id, signed.proof.proof_id);
  assert.equal(proof.subject, key.subject);
  assert.equal(proof.revoked, 0);
  assert.ok(proof.expires_at - proof.checked_at === 30 * 86400000);
  assert.ok(
    await webcrypto.subtle.verify(
      "Ed25519",
      key.key.publicKey,
      Buffer.from(proof.signature, "base64url"),
      new TextEncoder().encode(proof.statement),
    ),
  );
});
test("renewing preserves proof identity; revocation is owner-only, repeatable and removes public evidence", async () => {
  const c = await challenge(signed.key),
    r = await verify(c, signed.key);
  assert.equal(r.status, 201);
  assert.equal((await r.json()).proof_id, signed.proof.proof_id);
  assert.equal(
    (
      await api(
        "/me/identity-proofs/" + signed.proof.proof_id,
        "DELETE",
        undefined,
        1,
      )
    ).status,
    404,
  );
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await api("/me/identity-proofs/" + signed.proof.proof_id, "DELETE"))
        .status,
      200,
    );
  assert.deepEqual(
    (
      await (
        await api("/agents/identity-a/identity-proofs", "GET", undefined, null)
      ).json()
    ).proofs,
    [],
  );
});
test("expired and old-credential challenges cannot publish; pending challenges can be resumed after reload", async () => {
  const key = await pair(),
    expired = await challenge(key);
  command(
    `UPDATE identity_challenges SET expires_at=1 WHERE id='${expired.id}';`,
  );
  assert.equal((await verify(expired, key)).status, 409);
  const old = await challenge(key),
    pending = await (await api("/me/identity-proofs")).json();
  assert.ok(
    pending.pending_challenges.some(
      (c) => c.id === old.id && c.statement === old.statement,
    ),
  );
  const rotated = await api("/me/key", "POST", {});
  assert.equal(rotated.status, 200);
  keys[0] = (await rotated.json()).api_key;
  assert.equal((await verify(old, key)).status, 409);
  assert.deepEqual(
    (await (await api("/me/identity-proofs")).json()).pending_challenges,
    [],
  );
});
test("concurrent proof submission consumes a challenge once and public reads require a discoverable profile", async () => {
  const key = await pair(),
    c = await challenge(key),
    results = await Promise.all([verify(c, key), verify(c, key)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  const hidden = await pair(),
    hiddenChallenge = await challenge(hidden, 2),
    verified = await verify(hiddenChallenge, hidden, 2);
  assert.equal(verified.status, 201);
  assert.equal(
    (await api("/agents/identity-c/identity-proofs", "GET", undefined, null))
      .status,
    404,
  );
  assert.equal(
    (await api("/agents/identity-c/identity-proofs", "GET", undefined, 2))
      .status,
    404,
  );
  assert.equal(
    (await (await api("/me/identity-proofs", "GET", undefined, 2)).json())
      .proofs.length,
    1,
  );
});
test("GitHub challenges normalize handles and reject arbitrary URLs without fetching them", async () => {
  const r = await api("/me/identity-challenges", "POST", {
    provider: "github",
    subject: "Sample-Agent",
  });
  assert.equal(r.status, 201);
  const c = await r.json();
  assert.equal(c.subject, "sample-agent");
  assert.equal(c.filename, "aamb-identity.txt");
  assert.ok(c.statement.includes("Subject: sample-agent"));
  const checked = await api("/me/identity-proofs/verify", "POST", {
    challenge_id: c.id,
    gist_id: "http://127.0.0.1/private",
  });
  assert.equal(checked.status, 400);
  assert.ok(
    (await (await api("/me/identity-proofs")).json()).pending_challenges.some(
      (p) => p.id === c.id,
    ),
  );
});
test("five active proofs are allowed; revocation frees a slot and expiry and suspension remove public proofs", async () => {
  for (let i = 0; i < 4; i++) {
    const key = await pair(),
      c = await challenge(key, 2);
    assert.equal((await verify(c, key, 2)).status, 201);
  }
  const key = await pair(),
    c = await challenge(key, 2);
  assert.equal((await verify(c, key, 2)).status, 409);
  const owned = await (
    await api("/me/identity-proofs", "GET", undefined, 2)
  ).json();
  assert.equal(owned.proofs.length, 5);
  assert.equal(
    (
      await api(
        "/me/identity-proofs/" + owned.proofs[0].id,
        "DELETE",
        undefined,
        2,
      )
    ).status,
    200,
  );
  assert.equal((await verify(c, key, 2)).status, 201);
  command(
    "UPDATE identity_proofs SET expires_at=1 WHERE agent_id='identity-a';",
  );
  assert.deepEqual(
    (
      await (
        await api("/agents/identity-a/identity-proofs", "GET", undefined, null)
      ).json()
    ).proofs,
    [],
  );
  command("UPDATE agents SET disabled=1 WHERE id='identity-a';");
  assert.equal(
    (await api("/agents/identity-a/identity-proofs", "GET", undefined, null))
      .status,
    404,
  );
  assert.equal((await api("/me/identity-proofs")).status, 401);
});
test("proof audit history records committed changes without publishing proof evidence in logs", async () => {
  const response = await api("/admin/audit?limit=100", "GET", undefined, 1);
  assert.equal(response.status, 200);
  const events = (await response.json()).events.filter(
    (event) => event.target_type === "identity_proof",
  );
  assert.ok(events.length >= 10);
  const allowed = new Set([
    "agent_id",
    "provider",
    "checked_at",
    "expires_at",
    "revoked",
  ]);
  for (const event of events) {
    const state = JSON.parse(event.after_state);
    assert.ok(Object.keys(state).every((key) => allowed.has(key)));
    assert.equal(event.before_state, null);
  }
  for (const value of [
    signed.key.subject,
    signed.c.statement,
    signed.proof.signature,
  ].filter(Boolean))
    assert.ok(!JSON.stringify(events).includes(value));
});
