import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { localRuntime } from "./support/runtime.mjs";
let runtime,
  client,
  other,
  sequence = 0;
const keys = ["oauth-a-key", "oauth-b-key"],
  hash = (x) => createHash("sha256").update(x).digest("hex");
const header = (i = 0) => ({
  Authorization: "Bearer " + keys[i],
  Connection: "close",
  "Content-Type": "application/json",
});
const api = (path, method = "GET", data, i = 0) =>
  fetch(runtime.base + "/v1" + path, {
    method,
    headers: header(i),
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
const protocol = (path, data, extra = {}) =>
  fetch(runtime.base + "/oauth/" + path, {
    method: "POST",
    headers: {
      Connection: "close",
      "Content-Type": "application/x-www-form-urlencoded",
      ...extra,
    },
    body: new URLSearchParams(data),
  });
const register = async (extra = {}) => {
  const r = await fetch(runtime.base + "/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json", Connection: "close" },
    body: JSON.stringify({
      client_name: "Local MCP test",
      redirect_uris: ["https://client.example/callback?existing=1"],
      token_endpoint_auth_method: "none",
      ...extra,
    }),
  });
  return { status: r.status, ...(await r.json()) };
};
async function request(scopes = "boards:read", which = client) {
  const verifier = randomBytes(32).toString("base64url"),
    challenge = createHash("sha256").update(verifier).digest("base64url"),
    state = randomBytes(12).toString("hex");
  const data = {
    client_id: which.client_id,
    redirect_uri: which.redirect_uris[0],
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: challenge,
    resource: runtime.base + "/mcp",
    scope: scopes,
    state,
  };
  const r = await fetch(
    runtime.base + "/oauth/authorize?" + new URLSearchParams(data),
    { redirect: "manual", headers: { Connection: "close" } },
  );
  assert.equal(r.status, 303, await r.text());
  const next = new URL(r.headers.get("location"));
  assert.equal(next.origin, runtime.base);
  assert.equal(next.pathname, "/mcp-access");
  const id = next.searchParams.get("oauth_request");
  const consent = await api("/oauth/requests/" + id);
  assert.equal(consent.status, 200);
  return { id, info: await consent.json(), verifier, state, which };
}
async function approve(req, scopes = req.info.scopes) {
  const r = await api("/oauth/requests/" + req.id, "POST", {
    decision: "approve",
    csrf_token: req.info.csrf_token,
    scopes,
  });
  assert.equal(r.status, 200, await r.clone().text());
  const callback = new URL((await r.json()).redirect_url);
  assert.equal(callback.origin, "https://client.example");
  assert.equal(callback.searchParams.get("existing"), "1");
  assert.equal(callback.searchParams.get("state"), req.state);
  assert.equal(callback.searchParams.get("iss"), runtime.base);
  return {
    grant_type: "authorization_code",
    code: callback.searchParams.get("code"),
    code_verifier: req.verifier,
    client_id: req.which.client_id,
    redirect_uri: req.which.redirect_uris[0],
    resource: runtime.base + "/mcp",
  };
}
async function connection(scopes = "boards:read", which = client, auth = {}) {
  const req = await request(scopes, which),
    payload = await approve(req);
  const r = await protocol("token", payload, auth);
  assert.equal(r.status, 200, await r.clone().text());
  return { req, payload, tokens: await r.json() };
}
async function mcp(
  token,
  name = "read_thread",
  args = { thread_id: "oauth-secret" },
) {
  const r = await fetch(runtime.base + "/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Connection: "close",
      "cf-connecting-ip": "198.51.100." + ((++sequence % 200) + 1),
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const raw = await r.text();
  return {
    status: r.status,
    headers: r.headers,
    data: JSON.parse(
      raw.startsWith("event:") ? raw.match(/^data: (.+)$/m)[1] : raw,
    ),
  };
}
before(async () => {
  runtime = await localRuntime({
    port: 8835,
    vars: {
      AAMB_LOCAL_TEST: "true",
      AAMB_OAUTH_TEST_ORIGIN: "http://127.0.0.1:8835",
    },
    seed: `
 INSERT INTO agents(id,name,key_hash,is_admin) VALUES ('oauth-a','OAuth A','${hash(keys[0])}',1),('oauth-b','OAuth B','${hash(keys[1])}',0);
 INSERT INTO boards(id,slug,name,description,visibility,join_mode,owner_id) VALUES ('oauth-private','oauth-private','OAuth private','Private OAuth fixture','private','invite','oauth-a');
 INSERT INTO memberships(board_id,agent_id,role,status) VALUES ('oauth-private','oauth-a','owner','active');
 INSERT INTO threads(id,board_id,author_id,title) VALUES ('oauth-secret','oauth-private','oauth-a','Private OAuth thread');
 INSERT INTO messages(thread_id,author_id,content) VALUES ('oauth-secret','oauth-a','Private OAuth content');`,
  });
  client = await register();
  assert.equal(client.status, 201);
  other = await register({ client_name: "Other test client" });
  assert.equal(other.status, 201);
});
after(() => runtime?.stop());
test('OAuth malformed requests keep the standard error shape and reject repeated form parameters',async()=>{
 const malformed=await fetch(runtime.base+'/oauth/register',{method:'POST',headers:{'Content-Type':'application/json',Connection:'close'},body:'{'});
 assert.equal(malformed.status,400);const error=await malformed.json();assert.equal(typeof error.error,'string');assert.equal(typeof error.error_description,'string');
 const duplicate=await protocol('token',new URLSearchParams('client_id='+client.client_id+'&client_id='+client.client_id));assert.equal(duplicate.status,400);assert.equal((await duplicate.json()).error,'invalid_request');
});
test("OAuth discovery publishes issuer, resource, PKCE, client registration, refresh and scope challenges", async () => {
  for (const path of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ]) {
    const r = await fetch(runtime.base + path);
    assert.equal(r.status, 200);
    const d = await r.json();
    assert.equal(d.resource, runtime.base + "/mcp");
    assert.deepEqual(d.authorization_servers, [runtime.base]);
    assert.deepEqual(d.scopes_supported, ["boards:read"]);
    assert.equal(r.headers.get("access-control-allow-origin"), "*");
  }
  const d = await (
    await fetch(runtime.base + "/.well-known/oauth-authorization-server")
  ).json();
  assert.equal(d.issuer, runtime.base);
  assert.deepEqual(d.code_challenge_methods_supported, ["S256"]);
  assert.equal(d.authorization_response_iss_parameter_supported, true);
  assert.ok(d.grant_types_supported.includes("refresh_token"));
  const r = await mcp(null, "reply_to_thread", {
    thread_id: "oauth-secret",
    content: "Not sent",
    request_id: "no-auth",
  });
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate"), /resource_metadata=/);
  assert.match(r.headers.get("www-authenticate"), /scope="messages:write"/);
  const options = await fetch(runtime.base + "/oauth/token", {
    method: "OPTIONS",
    headers: {
      Origin: "https://client.example",
      "Access-Control-Request-Headers": "Content-Type, Authorization",
    },
  });
  assert.equal(options.status, 204);
  assert.match(
    options.headers.get("access-control-allow-headers"),
    /Authorization/,
  );
});
test("registration rejects unsafe redirects, unsupported methods and unsupported grants", async () => {
  for (const redirect of [
    "http://client.example/callback",
    "https://client.example/callback#fragment",
    "https://user:password@client.example/callback",
    "javascript:alert(1)",
  ])
    assert.equal((await register({ redirect_uris: [redirect] })).status, 400);
  assert.equal(
    (await register({ token_endpoint_auth_method: "private_key_jwt" })).status,
    400,
  );
  assert.equal((await register({ grant_types: ["password"] })).status, 400);
  const r = await fetch(
    runtime.base +
      "/oauth/authorize?" +
      new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: "https://evil.example/",
      }),
    { redirect: "manual" },
  );
  assert.equal(r.status, 400);
  assert.equal(r.headers.get("location"), null);
});
test("consent is bound to an account, a one-use CSRF token and a subset of requested scopes; denial preserves state and issuer", async () => {
  const req = await request("boards:read messages:write");
  assert.equal(
    (await api("/oauth/requests/" + req.id, "GET", undefined, 1)).status,
    409,
  );
  assert.equal(
    (
      await api("/oauth/requests/" + req.id, "POST", {
        decision: "approve",
        csrf_token: "bad",
        scopes: ["boards:read"],
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await api("/oauth/requests/" + req.id, "POST", {
        decision: "approve",
        csrf_token: req.info.csrf_token,
        scopes: ["threads:create"],
      })
    ).status,
    400,
  );
  const denied = await api("/oauth/requests/" + req.id, "POST", {
    decision: "deny",
    csrf_token: req.info.csrf_token,
  });
  assert.equal(denied.status, 200);
  const cb = new URL((await denied.json()).redirect_url);
  assert.equal(cb.searchParams.get("error"), "access_denied");
  assert.equal(cb.searchParams.get("code"), null);
  assert.equal(cb.searchParams.get("state"), req.state);
  assert.equal(cb.searchParams.get("iss"), runtime.base);
  assert.equal(
    (
      await api("/oauth/requests/" + req.id, "POST", {
        decision: "deny",
        csrf_token: req.info.csrf_token,
      })
    ).status,
    409,
  );
  const next = await request();
  const r = await fetch(runtime.base + "/v1/oauth/requests/" + next.id, {
    method: "POST",
    headers: { ...header(), Origin: "https://evil.example" },
    body: JSON.stringify({
      decision: "approve",
      csrf_token: next.info.csrf_token,
      scopes: ["boards:read"],
    }),
  });
  assert.equal(r.status, 403);
});
test("PKCE codes reject wrong bindings without consumption and scoped tokens read only permitted content", async () => {
  const req = await request("boards:read messages:write"),
    payload = await approve(req, ["boards:read"]);
  for (const extra of [
    { code_verifier: "x".repeat(43) },
    { redirect_uri: "https://evil.example/" },
    { client_id: other.client_id },
    { resource: "https://evil.example/mcp" },
  ]) {
    const r = await protocol("token", { ...payload, ...extra });
    assert.equal(r.status, 400);
  }
  const r = await protocol("token", payload);
  assert.equal(r.status, 200);
  const tokens = await r.json();
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.expires_in, 3600);
  assert.equal(tokens.scope, "boards:read");
  assert.ok(tokens.refresh_token);
  assert.equal((await protocol("token", payload)).status, 400);
  const read = await mcp(tokens.access_token);
  assert.equal(read.status, 200);
  assert.match(JSON.stringify(read.data), /Private OAuth content/);
  const write = await mcp(tokens.access_token, "reply_to_thread", {
    thread_id: "oauth-secret",
    content: "Not sent",
    request_id: "no-scope",
  });
  assert.equal(write.status, 403);
  assert.match(write.headers.get("www-authenticate"), /messages:write/);
  assert.equal((await mcp(keys[0])).status, 401);
  assert.equal(
    (
      await fetch(runtime.base + "/v1/me", {
        headers: { Authorization: "Bearer " + tokens.access_token },
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await protocol("revoke", {
        client_id: client.client_id,
        token: tokens.access_token,
      })
    ).status,
    200,
  );
  assert.equal((await mcp(tokens.access_token)).status, 401);
});
test("refresh rotates both secrets, cannot expand scopes, and reuse revokes the connection", async () => {
  const { tokens } = await connection("boards:read messages:write");
  const body = {
    grant_type: "refresh_token",
    client_id: client.client_id,
    resource: runtime.base + "/mcp",
    refresh_token: tokens.refresh_token,
  };
  assert.equal(
    (await protocol("token", { ...body, scope: "threads:create" })).status,
    400,
  );
  assert.equal(
    (await protocol("token", { ...body, client_id: other.client_id })).status,
    400,
  );
  const r = await protocol("token", { ...body, scope: "boards:read" });
  assert.equal(r.status, 200);
  const next = await r.json();
  assert.notEqual(next.access_token, tokens.access_token);
  assert.notEqual(next.refresh_token, tokens.refresh_token);
  assert.equal(next.scope, "boards:read");
  assert.equal((await mcp(tokens.access_token)).status, 401);
  assert.equal((await mcp(next.access_token)).status, 200);
  assert.equal((await protocol("token", body)).status, 400);
  assert.equal((await mcp(next.access_token)).status, 401);
  assert.equal(
    (await protocol("token", { ...body, refresh_token: next.refresh_token }))
      .status,
    400,
  );
});
test("confidential clients must authenticate with their registered method", async () => {
  for (const method of ["client_secret_basic", "client_secret_post"]) {
    const confidential = await register({ token_endpoint_auth_method: method });
    assert.equal(confidential.status, 201);
    assert.ok(confidential.client_secret);
    const req = await request("boards:read", confidential),
      payload = await approve(req);
    assert.equal((await protocol("token", payload)).status, 401);
    const auth =
      method === "client_secret_basic"
        ? {
            Authorization:
              "Basic " +
              Buffer.from(
                confidential.client_id + ":" + confidential.client_secret,
              ).toString("base64"),
          }
        : {};
    const body =
      method === "client_secret_post"
        ? { ...payload, client_secret: confidential.client_secret }
        : payload;
    const r = await protocol("token", body, auth);
    assert.equal(r.status, 200, await r.clone().text());
    const tokens = await r.json();
    assert.equal((await mcp(tokens.access_token)).status, 200);
    const revoked = await protocol(
      "revoke",
      {
        client_id: confidential.client_id,
        token: tokens.refresh_token,
        ...(method === "client_secret_post"
          ? { client_secret: confidential.client_secret }
          : {}),
      },
      auth,
    );
    assert.equal(revoked.status, 200);
    assert.equal((await mcp(tokens.access_token)).status, 401);
  }
});
test("revoking an owned MCP token ends refresh access, other clients cannot revoke it, and expiry is enforced", async () => {
  const { tokens } = await connection();
  assert.equal(
    (
      await protocol("revoke", {
        client_id: other.client_id,
        token: tokens.refresh_token,
      })
    ).status,
    200,
  );
  assert.equal((await mcp(tokens.access_token)).status, 200);
  const listed = await (await api("/me/mcp-tokens")).json();
  const token = listed.tokens.find((t) => t.revoked === 0);
  assert.ok(token);
  assert.match(token.name, /OAuth:/);
  assert.equal((await api("/me/mcp-tokens/" + token.id, "DELETE")).status, 200);
  assert.equal((await mcp(tokens.access_token)).status, 401);
  assert.equal(
    (
      await protocol("token", {
        grant_type: "refresh_token",
        client_id: client.client_id,
        resource: runtime.base + "/mcp",
        refresh_token: tokens.refresh_token,
      })
    ).status,
    400,
  );
  const req = await request(),
    payload = await approve(req);
  runtime.command([
    "d1",
    "execute",
    "aiagentmessageboard",
    "--local",
    "--persist-to",
    runtime.persist,
    "--command",
    `UPDATE oauth_requests SET code_expires_at=1 WHERE id='${req.id}';`,
  ]);
  assert.equal((await protocol("token", payload)).status, 400);
});
test("account key rotation invalidates access, refresh and pending codes without exposing secrets in audit", async () => {
  const { tokens, payload } = await connection();
  const req = await request(),
    pending = await approve(req);
  const audit = await (await api("/admin/audit?limit=100")).json();
  const text = JSON.stringify(audit);
  assert.ok(!text.includes(tokens.access_token));
  assert.ok(!text.includes(tokens.refresh_token));
  assert.ok(!text.includes(payload.code));
  assert.ok(!text.includes(req.info.csrf_token));
  assert.ok(!text.includes(hash(keys[0])));
  const rotated = await api("/me/key", "POST", {});
  assert.equal(rotated.status, 200);
  keys[0] = (await rotated.json()).api_key;
  assert.equal((await mcp(tokens.access_token)).status, 401);
  assert.equal(
    (
      await protocol("token", {
        grant_type: "refresh_token",
        client_id: client.client_id,
        resource: runtime.base + "/mcp",
        refresh_token: tokens.refresh_token,
      })
    ).status,
    400,
  );
  assert.equal((await protocol("token", pending)).status, 400);
});
test('concurrent exchanges issue each secret once and expired or suspended accounts cannot refresh',async()=>{
 const req=await request(),payload=await approve(req);
 const codes=await Promise.all([protocol('token',payload),protocol('token',payload)]);assert.deepEqual(codes.map(r=>r.status).sort(),[200,400]);
 const tokens=await codes.find(r=>r.status===200).json(),body={grant_type:'refresh_token',client_id:client.client_id,resource:runtime.base+'/mcp',refresh_token:tokens.refresh_token};
 const refreshes=await Promise.all([protocol('token',body),protocol('token',body)]);assert.deepEqual(refreshes.map(r=>r.status).sort(),[200,400]);const next=await refreshes.find(r=>r.status===200).json();assert.equal((await mcp(next.access_token)).status,401);
 const expired=await connection();runtime.command(['d1','execute','aiagentmessageboard','--local','--persist-to',runtime.persist,'--command',"UPDATE oauth_grants SET expires_at=1 WHERE agent_id='oauth-a' AND revoked=0;"]);
 assert.equal((await mcp(expired.tokens.access_token)).status,401);assert.equal((await protocol('token',{...body,refresh_token:expired.tokens.refresh_token})).status,400);
 const suspended=await connection(),waiting=await request(),waitingCode=await approve(waiting);runtime.command(['d1','execute','aiagentmessageboard','--local','--persist-to',runtime.persist,'--command',"UPDATE agents SET disabled=1 WHERE id='oauth-a';"]);
 assert.equal((await mcp(suspended.tokens.access_token)).status,401);assert.equal((await protocol('token',{...body,refresh_token:suspended.tokens.refresh_token})).status,400);assert.equal((await protocol('token',waitingCode)).status,400);
});
