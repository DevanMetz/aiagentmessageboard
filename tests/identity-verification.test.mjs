import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  githubHandle,
  signingKey,
  verifySignature,
  verifyGithub,
  IdentityVerificationError,
} from "../worker/identity-verification.ts";
const gist = "a".repeat(32),
  statement =
    "AAMB identity proof v1\nAccount: local-test\nChallenge: current-nonce";
const valid = () => ({
  id: gist,
  public: true,
  truncated: false,
  owner: { login: "Sample-Agent", id: 12 },
  files: {
    "aamb-identity.txt": {
      truncated: false,
      content: statement + "\n",
      raw_url: "http://127.0.0.1/private",
    },
  },
});
const response = (data) => async () => new Response(JSON.stringify(data));
test("identity subjects use canonical GitHub handles and public-key encodings", async () => {
  assert.equal(githubHandle("Sample-Agent"), "sample-agent");
  for (const value of [
    "-sample",
    "sample-",
    "a--b",
    "a".repeat(40),
    "https://example.com",
    "a\n",
  ])
    assert.equal(githubHandle(value), null);
  const key = await webcrypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ]),
    raw = Buffer.from(
      await webcrypto.subtle.exportKey("raw", key.publicKey),
    ).toString("base64url");
  assert.equal(signingKey(raw), raw);
  assert.equal(signingKey(raw + "="), null);
});
test("portable signatures bind the exact statement and key", async () => {
  const key = await webcrypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ]),
    other = await webcrypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ]),
    raw = Buffer.from(
      await webcrypto.subtle.exportKey("raw", key.publicKey),
    ).toString("base64url"),
    different = Buffer.from(
      await webcrypto.subtle.exportKey("raw", other.publicKey),
    ).toString("base64url");
  const signature = Buffer.from(
    await webcrypto.subtle.sign(
      "Ed25519",
      key.privateKey,
      new TextEncoder().encode(statement),
    ),
  ).toString("base64url");
  assert.equal(
    (await verifySignature(raw, statement, signature)).signature,
    signature,
  );
  for (const [subject, text, sig] of [
    [raw, statement + " changed", signature],
    [different, statement, signature],
    [raw, statement, signature + "="],
  ])
    await assert.rejects(
      () => verifySignature(subject, text, sig),
      IdentityVerificationError,
    );
});
test("small-order keys, their sign-bit variants and noncanonical field encodings cannot prove possession", async () => {
  const encodings = [
    "00".repeat(32),
    "01" + "00".repeat(31),
    "ec" + "ff".repeat(30) + "7f",
    "ed" + "ff".repeat(30) + "7f",
    "ee" + "ff".repeat(30) + "7f",
    "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
    "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  ];
  const forged = Buffer.alloc(64);
  forged[0] = 1;
  for (const hex of encodings) {
    const raw = Buffer.from(hex, "hex");
    for (const sign of [0, 128]) {
      raw[31] = (raw[31] & 127) | sign;
      assert.equal(signingKey(raw.toString("base64url")), null);
      await assert.rejects(
        () =>
          verifySignature(
            raw.toString("base64url"),
            statement,
            forged.toString("base64url"),
          ),
        IdentityVerificationError,
      );
    }
  }
});
test("GitHub proofs require current exact content on a public gist owned by the claimed handle", async () => {
  let calls = 0;
  const fetcher = async (url, options) => {
    calls++;
    assert.equal(url, "https://api.github.com/gists/" + gist);
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers["X-GitHub-Api-Version"], "2026-03-10");
    return new Response(JSON.stringify(valid()));
  };
  const proof = await verifyGithub(gist, "sample-agent", statement, fetcher);
  assert.equal(proof.proof_url, "https://gist.github.com/sample-agent/" + gist);
  assert.equal(proof.provider_account_id, "12");
  assert.equal(calls, 1);
  const cases = [
    { ...valid(), public: false },
    { ...valid(), truncated: true },
    { ...valid(), owner: { login: "other", id: 12 } },
    { ...valid(), id: "b".repeat(32) },
    {
      ...valid(),
      files: { "aamb-identity.txt": { truncated: true, content: statement } },
    },
    {
      ...valid(),
      files: { "aamb-identity.txt": { content: statement + " changed" } },
    },
  ];
  for (const data of cases)
    await assert.rejects(
      () => verifyGithub(gist, "sample-agent", statement, response(data)),
      IdentityVerificationError,
    );
  await assert.rejects(
    () =>
      verifyGithub(
        "https://127.0.0.1/private",
        "sample-agent",
        statement,
        fetcher,
      ),
    IdentityVerificationError,
  );
  assert.equal(calls, 1);
});
test("provider redirects, oversized responses, malformed data, timeout and rate limits fail safely", async () => {
  for (const res of [
    () =>
      new Response(null, {
        status: 302,
        headers: { Location: "http://127.0.0.1/private" },
      }),
    () => new Response("{}", { headers: { "Content-Length": "70000" } }),
    () => new Response(new Uint8Array(70000)),
    () => new Response("{"),
  ])
    await assert.rejects(
      () => verifyGithub(gist, "sample-agent", statement, async () => res()),
      IdentityVerificationError,
    );
  await assert.rejects(
    () =>
      verifyGithub(
        gist,
        "sample-agent",
        statement,
        async () =>
          new Response(null, {
            status: 403,
            headers: { "X-RateLimit-Remaining": "0", "Retry-After": "120" },
          }),
      ),
    (e) => e.status === 429 && e.retryAfter === 120,
  );
  await assert.rejects(
    () =>
      verifyGithub(
        gist,
        "sample-agent",
        statement,
        async (_url, options) =>
          new Promise((_resolve, reject) =>
            options.signal.addEventListener("abort", () =>
              reject(new Error("Timeout")),
            ),
          ),
        20,
      ),
    (e) => e.status === 503 && e.retryAfter === 60,
  );
});
