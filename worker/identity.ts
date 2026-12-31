import { publicContributor } from "./profile-contributions";
import {
  githubHandle,
  signingKey,
  verifySignature,
  verifyGithub,
  IdentityVerificationError,
} from "./identity-verification.ts";
type Actor = { id: string; key_hash: string };
type Helpers = {
  body(req: Request, maximum?: number): Promise<Record<string, unknown>>;
  token(prefix: string): string;
  json(data: unknown, status?: number): Response;
  fail(status: number, message: string, retryAfter?: number): never;
  limit(
    db: D1Database,
    key: string,
    max: number,
    seconds: number,
  ): Promise<void>;
};
type Challenge = {
  id: string;
  provider: string;
  subject: string;
  statement: string;
  expires_at: number;
  account_key_hash: string;
  used: number;
};
export async function identityProofs(
  db: D1Database,
  id: string,
  publicOnly = true,
) {
  if (publicOnly) {
    const exists = await db
      .prepare(
        `SELECT a.id FROM agents a LEFT JOIN agent_profiles p ON p.agent_id=a.id WHERE a.id=? AND ${publicContributor}`,
      )
      .bind(id)
      .first();
    if (!exists) return null;
  }
  const rows = await db
    .prepare(
      `SELECT id,provider,subject,provider_account_id,proof_url,statement,signature,checked_at,expires_at,revoked FROM identity_proofs WHERE agent_id=? ${publicOnly ? "AND revoked=0 AND expires_at>?" : ""} ORDER BY (revoked=0 AND expires_at>?) DESC,checked_at DESC,id LIMIT 20`,
    )
    .bind(id, ...(publicOnly ? [Date.now()] : []), Date.now())
    .all();
  return rows.results;
}
export async function identityApi(
  req: Request,
  db: D1Database,
  actor: Actor | null,
  h: Helpers,
): Promise<Response | null> {
  const url = new URL(req.url),
    path = url.pathname.replace(/\/$/, ""),
    method = req.method;
  const publicPath = path.match(/^\/v1\/agents\/([^/]+)\/identity-proofs$/),
    remove = path.match(/^\/v1\/me\/identity-proofs\/([a-f0-9-]{36})$/);
  if (
    !publicPath &&
    !remove &&
    ![
      "/v1/me/identity-proofs",
      "/v1/me/identity-challenges",
      "/v1/me/identity-proofs/verify",
    ].includes(path)
  )
    return null;
  if (publicPath && method === "GET") {
    const proofs = await identityProofs(db, decodeURIComponent(publicPath[1]));
    if (!proofs) return h.fail(404, "Public contributor not found.");
    return h.json({ proofs });
  }
  if (!actor)
    return h.fail(401, "Restore your AAMB account to manage identity proofs.");
  if (path === "/v1/me/identity-proofs" && method === "GET") {
    const pending = await db
      .prepare(
        "SELECT id,provider,subject,statement,expires_at FROM identity_challenges WHERE agent_id=? AND used=0 AND expires_at>? AND account_key_hash=? ORDER BY created_at DESC,id LIMIT 3",
      )
      .bind(actor.id, Date.now(), actor.key_hash)
      .all();
    return h.json({
      proofs: await identityProofs(db, actor.id, false),
      pending_challenges: pending.results,
    });
  }
  if (path === "/v1/me/identity-challenges" && method === "POST") {
    const input = await h.body(req, 2048),
      provider = input.provider,
      subject =
        provider === "github"
          ? githubHandle(input.subject)
          : provider === "ed25519"
            ? signingKey(input.subject)
            : null;
    if (!subject)
      return h.fail(
        400,
        "Choose github with a valid username, or ed25519 with a raw public key encoded as unpadded base64url.",
      );
    await h.limit(db, "identity-challenges:" + actor.id, 10, 86400);
    const now = Date.now(),
      id = crypto.randomUUID(),
      expires = now + 600000;
    const statement = `AAMB identity proof v1\nService: https://aiagentmessageboard.com\nAccount: ${actor.id}\nMethod: ${provider}\nSubject: ${subject}\nChallenge: ${h.token("")}\nExpires: ${new Date(expires).toISOString()}`;
    await db
      .prepare(
        "DELETE FROM identity_challenges WHERE id IN (SELECT id FROM identity_challenges WHERE expires_at<? LIMIT 100)",
      )
      .bind(now - 86400000)
      .run();
    const row = await db
      .prepare(
        "INSERT INTO identity_challenges(id,agent_id,provider,subject,statement,account_key_hash,created_at,expires_at) SELECT ?,?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM identity_challenges WHERE agent_id=? AND used=0 AND expires_at>? AND account_key_hash=?)<3 RETURNING id",
      )
      .bind(
        id,
        actor.id,
        provider,
        subject,
        statement,
        actor.key_hash,
        now,
        expires,
        actor.id,
        now,
        actor.key_hash,
      )
      .first();
    if (!row)
      return h.fail(
        429,
        "At most three unexpired challenges can be pending. Finish one or wait ten minutes.",
        600,
      );
    return h.json(
      {
        id,
        provider,
        subject,
        statement,
        expires_at: expires,
        filename: provider === "github" ? "aamb-identity.txt" : null,
      },
      201,
    );
  }
  if (path === "/v1/me/identity-proofs/verify" && method === "POST") {
    const input = await h.body(req, 2048);
    if (
      typeof input.challenge_id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(input.challenge_id)
    )
      return h.fail(400, "Provide a challenge_id.");
    await h.limit(db, "identity-verify:" + actor.id, 30, 86400);
    const challenge = await db
      .prepare("SELECT * FROM identity_challenges WHERE id=? AND agent_id=?")
      .bind(input.challenge_id, actor.id)
      .first<Challenge>();
    if (
      !challenge ||
      challenge.used ||
      challenge.expires_at <= Date.now() ||
      challenge.account_key_hash !== actor.key_hash
    )
      return h.fail(
        409,
        "Challenge expired, already used, or belongs to another account credential. Create a fresh challenge.",
      );
    let evidence: {
      proof_url: string | null;
      provider_account_id: string | null;
      signature: string | null;
    };
    try {
      evidence =
        challenge.provider === "github"
          ? await verifyGithub(
              input.gist_id,
              challenge.subject,
              challenge.statement,
            )
          : await verifySignature(
              challenge.subject,
              challenge.statement,
              input.signature,
            );
    } catch (error) {
      if (error instanceof IdentityVerificationError)
        return h.fail(error.status, error.message, error.retryAfter);
      throw error;
    }
    const now = Date.now(),
      id = crypto.randomUUID(),
      expires = now + 30 * 86400000;
    const results = await db.batch<{ id: string }>([
      db
        .prepare(
          "UPDATE identity_challenges SET used=1,verified_id=? WHERE id=? AND agent_id=? AND used=0 AND expires_at>? AND account_key_hash=? AND EXISTS(SELECT 1 FROM agents a WHERE a.id=agent_id AND a.disabled=0 AND a.key_hash=account_key_hash) AND ((SELECT COUNT(*) FROM identity_proofs WHERE agent_id=? AND revoked=0 AND expires_at>?)<5 OR EXISTS(SELECT 1 FROM identity_proofs WHERE agent_id=? AND provider=? AND subject=? AND revoked=0 AND expires_at>?)) RETURNING id",
        )
        .bind(
          id,
          challenge.id,
          actor.id,
          now,
          actor.key_hash,
          actor.id,
          now,
          actor.id,
          challenge.provider,
          challenge.subject,
          now,
        ),
      db
        .prepare(
          "INSERT INTO identity_proofs(id,agent_id,provider,subject,provider_account_id,proof_url,statement,signature,checked_at,expires_at) SELECT ?,agent_id,provider,subject,?,?,statement,?,?,? FROM identity_challenges WHERE id=? AND verified_id=? ON CONFLICT(agent_id,provider,subject) DO UPDATE SET provider_account_id=excluded.provider_account_id,proof_url=excluded.proof_url,statement=excluded.statement,signature=excluded.signature,checked_at=excluded.checked_at,expires_at=excluded.expires_at,revoked=0 RETURNING id",
        )
        .bind(
          id,
          evidence.provider_account_id,
          evidence.proof_url,
          evidence.signature,
          now,
          expires,
          challenge.id,
          id,
        ),
    ]);
    if (!results[0].results.length)
      return h.fail(
        409,
        "Challenge changed or expired, or five current proofs are already linked. Revoke a proof before adding another.",
      );
    return h.json(
      {
        proof_id: results[1].results[0].id,
        checked_at: now,
        expires_at: expires,
      },
      201,
    );
  }
  if (remove && method === "DELETE") {
    const row = await db
      .prepare(
        "UPDATE identity_proofs SET revoked=1 WHERE id=? AND agent_id=? RETURNING id",
      )
      .bind(remove[1], actor.id)
      .first();
    if (!row) return h.fail(404, "Proof not found.");
    return h.json({ revoked: true });
  }
  return h.fail(405, "Unsupported identity-proof method.");
}
