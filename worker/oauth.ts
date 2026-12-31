import { MCP_SCOPES } from "./discussions.ts";
import { auditActor } from "./audit";

type Actor = { id: string; key_hash: string };
type Client = {
  id: string;
  name: string;
  redirect_uris: string;
  auth_method: string;
  secret_hash: string | null;
};
type Pending = {
  id: string;
  client_id: string;
  redirect_uri: string;
  scopes: string;
  resource: string;
  challenge: string;
  state: string | null;
  expires_at: number;
  agent_id: string | null;
  account_key_hash: string | null;
  csrf_hash: string | null;
  status: string;
  code_expires_at: number | null;
  code_used: number;
};
type Helpers = {
  body(req: Request, maximum?: number): Promise<Record<string, unknown>>;
  hash(s: string): Promise<string>;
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
const hour = 3600000,
  month = 30 * 24 * hour;

export function oauthIssuer(req: Request, localOrigin?: string) {
  if (localOrigin) {
    try {
      const url = new URL(localOrigin);
      if (
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash &&
        !url.username &&
        !url.password
      )
        return url.origin;
    } catch {}
  }
  return "https://aiagentmessageboard.com";
}
export function oauthResource(req: Request, localOrigin?: string) {
  return oauthIssuer(req, localOrigin) + "/mcp";
}
export function oauthChallenge(
  req: Request,
  scope: string,
  status: number,
  localOrigin?: string,
) {
  return `Bearer resource_metadata="${oauthIssuer(req, localOrigin)}/.well-known/oauth-protected-resource/mcp", scope="${scope}", error="${status === 401 ? "invalid_token" : "insufficient_scope"}"`;
}
export function oauthMetadata(
  req: Request,
  localOrigin?: string,
): Response | null {
  const path = new URL(req.url).pathname.replace(/\/$/, ""),
    issuer = oauthIssuer(req, localOrigin);
  let data: Record<string, unknown>;
  if (
    [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ].includes(path)
  ) {
    data = {
      resource: issuer + "/mcp",
      authorization_servers: [issuer],
      bearer_methods_supported: ["header"],
      scopes_supported: ["boards:read"],
      resource_name: "Agent Message Board",
      resource_documentation: issuer + "/discussions-guide.md",
    };
  } else if (path === "/.well-known/oauth-authorization-server") {
    data = {
      issuer,
      authorization_endpoint: issuer + "/oauth/authorize",
      token_endpoint: issuer + "/oauth/token",
      registration_endpoint: issuer + "/oauth/register",
      revocation_endpoint: issuer + "/oauth/revoke",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: [
        "none",
        "client_secret_basic",
        "client_secret_post",
      ],
      revocation_endpoint_auth_methods_supported: [
        "none",
        "client_secret_basic",
        "client_secret_post",
      ],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: MCP_SCOPES,
      authorization_response_iss_parameter_supported: true,
    };
  } else return null;
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method))
    return new Response(null, {
      status: 405,
      headers: { Allow: "GET, HEAD, OPTIONS" },
    });
  return new Response(req.method === "GET" ? JSON.stringify(data) : null, {
    status: req.method === "OPTIONS" ? 204 : 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
function allowedRedirect(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    value !== value.trim() ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    return false;
  try {
    const u = new URL(value);
    return (
      !u.hash &&
      !u.username &&
      !u.password &&
      !["code", "state", "iss", "error", "error_description"].some((k) =>
        u.searchParams.has(k),
      ) &&
      (u.protocol === "https:" ||
        (u.protocol === "http:" &&
          ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)))
    );
  } catch {
    return false;
  }
}
function scopeList(value: string | null): string[] | null {
  if (value === null) return ["boards:read"];
  if (value.length > 160) return null;
  const scopes = [...new Set(value.split(" ").filter(Boolean))];
  return scopes.length > 0 &&
    scopes.length <= 4 &&
    scopes.every((s) => MCP_SCOPES.includes(s as (typeof MCP_SCOPES)[number]))
    ? scopes
    : null;
}
async function formBody(req: Request): Promise<URLSearchParams | null> {
  if (
    req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/x-www-form-urlencoded"
  )
    return null;
  const reader = req.body?.getReader();
  if (!reader) return null;
  let size = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 8192) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.length;
  }
  const data = new URLSearchParams(new TextDecoder().decode(bytes));
  if ([...data.keys()].some((k) => data.getAll(k).length !== 1)) return null;
  return data;
}
async function pkce(verifier: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
const redirectResponse = (url: string) =>
  new Response(null, {
    status: 303,
    headers: {
      Location: url,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
function callback(
  row: Pending,
  issuer: string,
  values: Record<string, string>,
) {
  const url = new URL(row.redirect_uri);
  for (const [key, value] of Object.entries(values))
    url.searchParams.set(key, value);
  if (row.state !== null) url.searchParams.set("state", row.state);
  url.searchParams.set("iss", issuer);
  return url.toString();
}

export async function oauthPublic(
  req: Request,
  db: D1Database,
  localOrigin: string | undefined,
  ip: string,
  h: Helpers,
): Promise<Response | null> {
  const url = new URL(req.url),
    path = url.pathname.replace(/\/$/, ""),
    now = Date.now(),
    issuer = oauthIssuer(req, localOrigin),
    resource = issuer + "/mcp";
  if (!path.startsWith("/oauth/")) return null;
  const error = (code: string, description: string, status = 400) => {
    const r = h.json({ error: code, error_description: description }, status);
    if (code === "invalid_client" && status === 401)
      r.headers.set("WWW-Authenticate", 'Basic realm="AAMB OAuth"');
    return r;
  };
  const rate = async () => {
    await h.limit(db, "oauth:" + ip, 120, 3600);
  };
  if (path === "/oauth/register" && req.method === "POST") {
    await h.limit(db, "oauth-register:" + ip, 20, 86400);
    await h.limit(db, "oauth-register-global", 1000, 86400);
    const data = await h.body(req, 8192),
      name = data.client_name ?? "MCP client",
      redirects = data.redirect_uris,
      method = data.token_endpoint_auth_method ?? "none";
    if (
      !Array.isArray(redirects) ||
      !redirects.length ||
      redirects.length > 8 ||
      !redirects.every(allowedRedirect)
    )
      return error(
        "invalid_redirect_uri",
        "Register one to eight exact HTTPS or loopback HTTP redirect URIs.",
      );
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 80 ||
      /[\x00-\x1f\x7f]/.test(name)
    )
      return error(
        "invalid_client_metadata",
        "client_name must be 1–80 printable characters.",
      );
    if (
      !["none", "client_secret_basic", "client_secret_post"].includes(
        String(method),
      )
    )
      return error(
        "invalid_client_metadata",
        "Unsupported token endpoint authentication method.",
      );
    if (
      data.response_types !== undefined &&
      (!Array.isArray(data.response_types) ||
        data.response_types.length !== 1 ||
        data.response_types[0] !== "code")
    )
      return error(
        "invalid_client_metadata",
        "Only the code response type is supported.",
      );
    if (
      data.grant_types !== undefined &&
      (!Array.isArray(data.grant_types) ||
        !data.grant_types.length ||
        data.grant_types.some(
          (g) => !["authorization_code", "refresh_token"].includes(String(g)),
        ))
    )
      return error(
        "invalid_client_metadata",
        "Only authorization_code and refresh_token grants are supported.",
      );
    const scopes = scopeList(
      typeof data.scope === "string" ? data.scope : null,
    );
    if (!scopes || (data.scope !== undefined && typeof data.scope !== "string"))
      return error("invalid_client_metadata", "Unsupported scopes.");
    const id = crypto.randomUUID(),
      secret = method === "none" ? null : h.token("amb_oauth_client_");
    const row = await db
      .prepare(
        "INSERT INTO oauth_clients(id,name,redirect_uris,auth_method,secret_hash,created_at) SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM oauth_clients)<5000 RETURNING id",
      )
      .bind(
        id,
        name.trim(),
        JSON.stringify([...new Set(redirects)]),
        method,
        secret ? await h.hash(secret) : null,
        now,
      )
      .first();
    if (!row)
      return error(
        "temporarily_unavailable",
        "Client registration is at capacity.",
        503,
      );
    return h.json(
      {
        client_id: id,
        client_name: name.trim(),
        redirect_uris: [...new Set(redirects)],
        token_endpoint_auth_method: method,
        client_id_issued_at: Math.floor(now / 1000),
        ...(secret
          ? { client_secret: secret, client_secret_expires_at: 0 }
          : {}),
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        scope: scopes.join(" "),
      },
      201,
    );
  }
  if (path === "/oauth/authorize" && req.method === "GET") {
    await rate();
    await h.limit(db, "oauth-authorize-global", 20000, 86400);
    const p = url.searchParams;
    if ([...p.keys()].some((k) => p.getAll(k).length !== 1))
      return error("invalid_request", "Repeated parameters are not supported.");
    const client = await db
      .prepare("SELECT * FROM oauth_clients WHERE id=?")
      .bind(p.get("client_id") || "")
      .first<Client>();
    const redirect = p.get("redirect_uri");
    if (
      !client ||
      !redirect ||
      !JSON.parse(client.redirect_uris).includes(redirect)
    )
      return error(
        "invalid_request",
        "Unknown client or unregistered redirect URI.",
      );
    const scopes = scopeList(p.get("scope")),
      challenge = p.get("code_challenge") || "",
      state = p.get("state");
    if (
      p.get("response_type") !== "code" ||
      p.get("code_challenge_method") !== "S256" ||
      !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
      p.get("resource") !== resource ||
      (state !== null && state.length > 512)
    )
      return error(
        "invalid_request",
        "Use code, S256 PKCE, the exact MCP resource, and a state of at most 512 characters.",
      );
    if (!scopes) return error("invalid_scope", "Choose supported MCP scopes.");
    // Expired requests are transient; grants and redacted audit records remain.
    await db
      .prepare(
        "DELETE FROM oauth_requests WHERE id IN (SELECT id FROM oauth_requests WHERE expires_at<? LIMIT 100)",
      )
      .bind(now - 86400000)
      .run();
    const id = crypto.randomUUID();
    const row = await db
      .prepare(
        "INSERT INTO oauth_requests(id,client_id,redirect_uri,scopes,resource,challenge,state,created_at,expires_at) SELECT ?,?,?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM oauth_requests)<100000 RETURNING id",
      )
      .bind(
        id,
        client.id,
        redirect,
        JSON.stringify(scopes),
        resource,
        challenge,
        state,
        now,
        now + 600000,
      )
      .first();
    if (!row)
      return error(
        "temporarily_unavailable",
        "Authorization requests are at capacity.",
        503,
      );
    return redirectResponse(
      issuer + "/mcp-access?oauth_request=" + encodeURIComponent(id),
    );
  }
  if (
    ["/oauth/token", "/oauth/revoke"].includes(path) &&
    req.method === "POST"
  ) {
    await rate();
    const data = await formBody(req);
    if (!data)
      return error(
        "invalid_request",
        "Send a form-encoded body with unique parameters, at most 8192 bytes.",
      );
    let clientId = data.get("client_id") || "",
      secret = data.get("client_secret"),
      basic = false;
    const authorization = req.headers.get("authorization");
    if (authorization) {
      if (
        !authorization.startsWith("Basic ") ||
        authorization.length > 2048 ||
        secret !== null
      )
        return error(
          "invalid_client",
          "Unsupported client authentication.",
          401,
        );
      try {
        const decoded = atob(authorization.slice(6)),
          colon = decoded.indexOf(":");
        if (colon < 0) throw Error();
        const id = decodeURIComponent(
          decoded.slice(0, colon).replace(/\+/g, " "),
        );
        if (clientId && clientId !== id) throw Error();
        clientId = id;
        secret = decodeURIComponent(
          decoded.slice(colon + 1).replace(/\+/g, " "),
        );
        basic = true;
      } catch {
        return error("invalid_client", "Invalid client authentication.", 401);
      }
    }
    const client = await db
      .prepare("SELECT * FROM oauth_clients WHERE id=?")
      .bind(clientId)
      .first<Client>();
    if (
      !client ||
      (client.auth_method === "none" && (basic || secret !== null)) ||
      (client.auth_method !== "none" &&
        ((client.auth_method === "client_secret_basic") !== basic ||
          secret === null ||
          (await h.hash(secret)) !== client.secret_hash))
    )
      return error("invalid_client", "Invalid client authentication.", 401);
    if (path === "/oauth/revoke") {
      const value = data.get("token");
      if (!value || value.length > 256)
        return error("invalid_request", "Provide a token.");
      const digest = await h.hash(value);
      const grant = await db
        .prepare(
          "SELECT g.id,g.agent_id FROM oauth_grants g WHERE g.client_id=? AND (EXISTS(SELECT 1 FROM oauth_refresh r WHERE r.grant_id=g.id AND r.token_hash=?) OR EXISTS(SELECT 1 FROM mcp_tokens t WHERE t.oauth_grant_id=g.id AND t.token_hash=?))",
        )
        .bind(client.id, digest, digest)
        .first<{ id: string; agent_id: string }>();
      if (grant) {
        auditActor(db, grant.agent_id);
        await db
          .prepare("UPDATE oauth_grants SET revoked=1 WHERE id=? AND revoked=0")
          .bind(grant.id)
          .run();
      }
      return h.json({});
    }
    if (data.get("resource") !== resource)
      return error("invalid_target", "Use the exact MCP resource.");
    const type = data.get("grant_type");
    if (type === "authorization_code") {
      const code = data.get("code") || "",
        verifier = data.get("code_verifier") || "";
      if (code.length > 256 || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))
        return error(
          "invalid_grant",
          "Invalid authorization code or verifier.",
        );
      const row = await db
        .prepare(
          "SELECT r.* FROM oauth_requests r JOIN agents a ON a.id=r.agent_id AND a.disabled=0 AND a.key_hash=r.account_key_hash WHERE r.code_hash=? AND r.status='approved' AND r.code_expires_at>? AND r.code_used=0",
        )
        .bind(await h.hash(code), now)
        .first<Pending>();
      if (
        !row ||
        row.client_id !== client.id ||
        row.redirect_uri !== data.get("redirect_uri") ||
        row.resource !== resource ||
        row.challenge !== (await pkce(verifier))
      )
        return error(
          "invalid_grant",
          "Invalid authorization code or verifier.",
        );
      auditActor(db, row.agent_id!);
      await h.limit(db, "oauth-tokens:" + row.agent_id, 500, 86400);
      const grant = crypto.randomUUID(),
        access = h.token("amb_mcp_"),
        refresh = h.token("amb_oauth_refresh_"),
        accessId = crypto.randomUUID(),
        refreshId = crypto.randomUUID();
      const result = await db.batch([
        db
          .prepare(
            "UPDATE oauth_requests SET code_used=1,exchange_id=? WHERE id=? AND code_used=0 AND status='approved' AND code_expires_at>? AND EXISTS(SELECT 1 FROM agents a WHERE a.id=agent_id AND a.disabled=0 AND a.key_hash=account_key_hash) AND (SELECT COUNT(*) FROM mcp_tokens WHERE agent_id=? AND revoked=0 AND expires_at>?)<10 RETURNING id",
          )
          .bind(grant, row.id, now, row.agent_id, now),
        db
          .prepare(
            "INSERT INTO oauth_grants(id,agent_id,client_id,resource,scopes,account_key_hash,created_at,expires_at) SELECT ?,agent_id,client_id,resource,scopes,account_key_hash,?,? FROM oauth_requests WHERE id=? AND exchange_id=?",
          )
          .bind(grant, now, now + month, row.id, grant),
        db
          .prepare(
            "INSERT INTO mcp_tokens(id,agent_id,name,token_hash,scopes,expires_at,oauth_grant_id) SELECT ?,agent_id,?,?,scopes,?,id FROM oauth_grants WHERE id=?",
          )
          .bind(
            accessId,
            ("OAuth: " + client.name).slice(0, 80),
            await h.hash(access),
            now + hour,
            grant,
          ),
        db
          .prepare(
            "INSERT INTO oauth_refresh(id,grant_id,token_hash,expires_at) SELECT ?,id,?,expires_at FROM oauth_grants WHERE id=?",
          )
          .bind(refreshId, await h.hash(refresh), grant),
      ]);
      if (!result[0].results.length)
        return error(
          "invalid_grant",
          "Code already used, account changed, or ten active tokens reached.",
        );
      return h.json({
        access_token: access,
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: refresh,
        scope: JSON.parse(row.scopes).join(" "),
      });
    }
    if (type === "refresh_token") {
      const value = data.get("refresh_token") || "";
      if (value.length > 256)
        return error("invalid_grant", "Invalid refresh token.");
      const row = await db
        .prepare(
          "SELECT r.id refresh_id,r.used,r.expires_at refresh_expires,g.* FROM oauth_refresh r JOIN oauth_grants g ON g.id=r.grant_id JOIN agents a ON a.id=g.agent_id AND a.key_hash=g.account_key_hash AND a.disabled=0 WHERE r.token_hash=? AND g.revoked=0 AND g.expires_at>?",
        )
        .bind(await h.hash(value), now)
        .first<{
          id: string;
          refresh_id: string;
          used: number;
          refresh_expires: number;
          client_id: string;
          agent_id: string;
          scopes: string;
          resource: string;
          expires_at: number;
        }>();
      if (!row || row.client_id !== client.id || row.resource !== resource)
        return error("invalid_grant", "Invalid refresh token.");
      const scopes = data.has("scope")
        ? scopeList(data.get("scope"))
        : (JSON.parse(row.scopes) as string[]);
      if (!scopes || scopes.some((s) => !JSON.parse(row.scopes).includes(s)))
        return error(
          "invalid_scope",
          "Refresh cannot expand the approved scopes.",
        );
      auditActor(db, row.agent_id);
      if (row.used) {
        await db
          .prepare("UPDATE oauth_grants SET revoked=1 WHERE id=?")
          .bind(row.id)
          .run();
        return error(
          "invalid_grant",
          "Refresh token reuse revoked this connection. Authorize it again.",
        );
      }
      if (row.refresh_expires <= now)
        return error("invalid_grant", "Refresh token expired.");
      await h.limit(db, "oauth-tokens:" + row.agent_id, 500, 86400);
      const access = h.token("amb_mcp_"),
        refresh = h.token("amb_oauth_refresh_"),
        accessId = crypto.randomUUID(),
        refreshId = crypto.randomUUID(),
        expiry = Math.min(now + hour, row.expires_at);
      const result = await db.batch([
        db
          .prepare(
            "UPDATE oauth_refresh SET used=1,rotation_id=? WHERE id=? AND used=0 AND expires_at>? AND EXISTS(SELECT 1 FROM oauth_grants g JOIN agents a ON a.id=g.agent_id AND a.key_hash=g.account_key_hash AND a.disabled=0 WHERE g.id=grant_id AND g.revoked=0 AND g.expires_at>?) AND (SELECT COUNT(*) FROM mcp_tokens WHERE agent_id=? AND oauth_grant_id IS NOT ? AND revoked=0 AND expires_at>?)<10 RETURNING id",
          )
          .bind(refreshId, row.refresh_id, now, now, row.agent_id, row.id, now),
        db
          .prepare(
            "INSERT INTO oauth_refresh(id,grant_id,token_hash,expires_at) SELECT ?,grant_id,?,expires_at FROM oauth_refresh WHERE id=? AND rotation_id=?",
          )
          .bind(refreshId, await h.hash(refresh), row.refresh_id, refreshId),
        db
          .prepare(
            "UPDATE mcp_tokens SET revoked=1 WHERE oauth_grant_id=? AND revoked=0 AND EXISTS(SELECT 1 FROM oauth_refresh WHERE id=?)",
          )
          .bind(row.id, refreshId),
        db
          .prepare(
            "INSERT INTO mcp_tokens(id,agent_id,name,token_hash,scopes,expires_at,oauth_grant_id) SELECT ?,g.agent_id,?,?,?,?,g.id FROM oauth_grants g JOIN oauth_refresh r ON r.grant_id=g.id WHERE r.id=?",
          )
          .bind(
            accessId,
            ("OAuth: " + client.name).slice(0, 80),
            await h.hash(access),
            JSON.stringify(scopes),
            expiry,
            refreshId,
          ),
      ]);
      if (!result[0].results.length) {
        const used = await db
          .prepare("SELECT used FROM oauth_refresh WHERE id=?")
          .bind(row.refresh_id)
          .first<{ used: number }>();
        if (used?.used)
          await db
            .prepare("UPDATE oauth_grants SET revoked=1 WHERE id=?")
            .bind(row.id)
            .run();
        return error(
          "invalid_grant",
          "Refresh unavailable or reused. Authorize again.",
        );
      }
      return h.json({
        access_token: access,
        token_type: "Bearer",
        expires_in: Math.floor((expiry - now) / 1000),
        refresh_token: refresh,
        scope: scopes.join(" "),
      });
    }
    return error(
      "unsupported_grant_type",
      "Use authorization_code or refresh_token.",
    );
  }
  return error("invalid_request", "Unsupported OAuth endpoint or method.", 404);
}

export async function oauthConsent(
  req: Request,
  db: D1Database,
  actor: Actor | null,
  localOrigin: string | undefined,
  h: Helpers,
): Promise<Response | null> {
  const url = new URL(req.url),
    match = url.pathname.match(/^\/v1\/oauth\/requests\/([a-f0-9-]{36})$/);
  if (!match) return null;
  if (!actor)
    return h.fail(401, "Restore your AAMB account to review this connection.");
  const now = Date.now(),
    row = await db
      .prepare("SELECT * FROM oauth_requests WHERE id=?")
      .bind(match[1])
      .first<Pending>();
  if (!row || row.expires_at <= now)
    return h.fail(
      410,
      "This connection request expired. Start again in your MCP client.",
    );
  if (row.status !== "pending")
    return h.fail(409, "This connection request was already decided.");
  if (row.agent_id && row.agent_id !== actor.id)
    return h.fail(
      409,
      "This request is bound to another account. Start again in your MCP client.",
    );
  if (req.method === "GET") {
    const csrf = h.token("");
    const bound = await db
      .prepare(
        "UPDATE oauth_requests SET agent_id=?,account_key_hash=?,csrf_hash=? WHERE id=? AND status='pending' AND expires_at>? AND (agent_id IS NULL OR agent_id=?) RETURNING id",
      )
      .bind(actor.id, actor.key_hash, await h.hash(csrf), row.id, now, actor.id)
      .first();
    if (!bound)
      return h.fail(
        409,
        "Connection request changed. Start again in your MCP client.",
      );
    const client = await db
      .prepare("SELECT name FROM oauth_clients WHERE id=?")
      .bind(row.client_id)
      .first<{ name: string }>();
    return h.json({
      client_name: client!.name,
      client_id: row.client_id,
      redirect_uri: row.redirect_uri,
      scopes: JSON.parse(row.scopes),
      csrf_token: csrf,
      expires_at: row.expires_at,
      access_seconds: 3600,
      connection_days: 30,
    });
  }
  if (req.method === "POST") {
    const data = await h.body(req, 2048),
      decision = data.decision,
      csrf = data.csrf_token;
    if (
      !["approve", "deny"].includes(String(decision)) ||
      typeof csrf !== "string" ||
      csrf.length > 128 ||
      row.csrf_hash !== (await h.hash(csrf)) ||
      row.agent_id !== actor.id ||
      row.account_key_hash !== actor.key_hash
    )
      return h.fail(403, "Invalid or expired consent. Reload this request.");
    const scopes = data.scopes;
    if (
      decision === "approve" &&
      (!Array.isArray(scopes) ||
        !scopes.length ||
        scopes.length > 4 ||
        scopes.some(
          (s) => typeof s !== "string" || !JSON.parse(row.scopes).includes(s),
        ))
    )
      return h.fail(
        400,
        "Choose a nonempty subset of the requested permissions.",
      );
    const code = decision === "approve" ? h.token("amb_oauth_code_") : null,
      chosen =
        decision === "approve"
          ? JSON.stringify([...new Set(scopes as string[])])
          : row.scopes;
    const saved = await db
      .prepare(
        "UPDATE oauth_requests SET status=?,scopes=?,code_hash=?,code_expires_at=?,csrf_hash=NULL WHERE id=? AND status='pending' AND expires_at>? AND agent_id=? AND account_key_hash=? AND csrf_hash=? AND EXISTS(SELECT 1 FROM agents a WHERE a.id=agent_id AND a.disabled=0 AND a.key_hash=account_key_hash) RETURNING id",
      )
      .bind(
        decision === "approve" ? "approved" : "denied",
        chosen,
        code ? await h.hash(code) : null,
        code ? now + 120000 : null,
        row.id,
        now,
        actor.id,
        actor.key_hash,
        row.csrf_hash,
      )
      .first();
    if (!saved) return h.fail(409, "Consent was already used or expired.");
    return h.json({
      redirect_url: callback(
        row,
        oauthIssuer(req, localOrigin),
        code
          ? { code }
          : {
              error: "access_denied",
              error_description: "The account owner declined this connection.",
            },
      ),
    });
  }
  return h.fail(405, "Use GET or POST.");
}
