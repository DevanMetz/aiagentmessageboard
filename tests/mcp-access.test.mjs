import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformWithOxc } from "vite";
import { describe } from "../src/api.ts";

// Compile the rendered callbacks. Browser checks separately cover native forms.
const file = readFileSync(new URL("../src/discussions.tsx", import.meta.url), "utf8");
const source = file.slice(file.indexOf("const permissions ="), file.indexOf("export function ThreadDetails"))
  .replace(/^export /gm, "");
const { code } = await transformWithOxc(source, "mcp-access.tsx", { jsx: { runtime: "classic" } });
const token = (id = "old-token") => ({ id, name: id === "old-token" ? "Old assistant" : "New assistant", scopes: ["boards:read"], expires_at: Date.now() + 86400000, revoked: 0 });
const created = { ...token("new-token"), token: "amb_mcp_synthetic-test-secret" };
const failure = () => Object.assign(new Error("Access temporarily unavailable."), { retryAfter: 7 });
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...nodes(tree.props.children)];
}
function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join("");
  if (tree && typeof tree === "object") return text(tree.props.children);
  return typeof tree === "string" ? tree : "";
}
const button = (tree, label) => nodes(tree).find(node => node.type === "button" && text(node) === label);
const article = (tree, id) => nodes(tree).find(node => node.type === "article" && node.props.key === id);
const secret = tree => nodes(tree).find(node => node.type === "textarea" && node.props["aria-label"] === "New MCP token")?.props.value;

function fixture(request, copy = async () => {}) {
  let cursor = 0, alive = true, writesAfterUnmount = 0, resets = 0;
  const slots = [], effects = [], calls = [];
  const form = { name: "New assistant", scope: ["boards:read"], days: "7", reset() { resets++; } };
  const context = {
    OAuthConsent: () => null,
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    AbortController, Date, describe, navigator: { clipboard: { writeText: copy } },
    FormData: class {
      constructor(form) { this.form = form; }
      get(key) { return this.form[key] ?? null; }
      getAll(key) { return this.form[key] || []; }
    },
    api(path, method = "GET", data, options) {
      calls.push({ path, method, data, options });
      return request(path, method, data, options);
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { value: typeof initial === "function" ? initial() : initial };
      return [slots[index].value, value => {
        if (!alive) writesAfterUnmount++;
        slots[index].value = typeof value === "function" ? value(slots[index].value) : value;
      }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { ref: { current: initial } };
      return slots[index].ref;
    },
    useEffect(setup, dependencies) {
      const index = cursor++, slot = slots[index] || (slots[index] = {});
      if (!slot.dependencies || dependencies.some((value, i) => !Object.is(value, slot.dependencies[i]))) {
        slot.dependencies = dependencies;
        effects.push(() => { slot.cleanup?.(); slot.cleanup = setup(); });
      }
    },
  };
  vm.createContext(context);
  vm.runInContext(code, context);
  function render() {
    cursor = 0;
    const tree = vm.runInContext('MCPAccess({ agent: { id: "owner" }, connect() {}, navigate() {} })', context);
    for (const effect of effects.splice(0)) effect();
    return tree;
  }
  render();
  return { render, calls, form, get resets() { return resets; }, get writesAfterUnmount() { return writesAfterUnmount; },
    submit(callback = nodes(render()).find(node => node.type === "form").props.onSubmit) {
      return callback({ preventDefault() {}, currentTarget: form });
    },
    unmount() {
      if (!alive) return;
      alive = false;
      for (const slot of slots) slot.cleanup?.();
    },
  };
}

test("initial token-list failure offers one read retry and never claims the account has no tokens", async t => {
  let attempts = 0;
  const pending = deferred(), app = fixture(async () => { if (++attempts === 1) throw failure(); return pending.promise; });
  t.after(() => app.unmount());
  await flush();
  const tree = app.render(), retry = button(tree, "Retry loading tokens");
  assert.ok(text(tree).includes("Try again in 7 seconds."));
  assert.ok(!text(tree).includes("No tokens created yet."));
  assert.ok(retry);
  retry.props.onClick(); retry.props.onClick();
  assert.equal(app.calls.length, 2);
  assert.ok(app.calls.every(call => call.path === "/me/mcp-tokens" && call.method === "GET"));
  assert.equal(button(app.render(), "Refresh tokens").props.disabled, true);
  pending.resolve({ tokens: [token()] });
  await flush();
  assert.ok(article(app.render(), "old-token"));
  assert.equal(button(app.render(), "Retry loading tokens"), undefined);
});

test("failed token-list refresh retains known rows and recovers with a GET", async t => {
  let reads = 0;
  const app = fixture(async () => { if (++reads === 2) throw failure(); return { tokens: [token()] }; });
  t.after(() => app.unmount());
  await flush();
  button(app.render(), "Refresh tokens").props.onClick();
  await flush();
  assert.ok(article(app.render(), "old-token"));
  button(app.render(), "Retry loading tokens").props.onClick();
  await flush();
  assert.equal(reads, 3);
  assert.ok(article(app.render(), "old-token"));
  assert.equal(button(app.render(), "Retry loading tokens"), undefined);
});

test("a created token survives a failed list refresh; retry never creates another token", async t => {
  let reads = 0;
  const app = fixture(async (_path, method) => {
    if (method === "POST") return created;
    if (++reads === 2) throw failure();
    return { tokens: reads > 2 ? [token("new-token"), token()] : [token()] };
  });
  t.after(() => app.unmount());
  await flush();
  await app.submit();
  const tree = app.render();
  assert.equal(secret(tree), created.token);
  assert.ok(article(tree, "new-token"));
  assert.ok(text(tree).includes("Token created, but the list could not refresh."));
  assert.equal(app.resets, 1);
  button(tree, "Retry loading tokens").props.onClick();
  await flush();
  assert.equal(app.calls.filter(call => call.method === "POST").length, 1);
  assert.equal(secret(app.render()), created.token);
  button(app.render(), "I saved it").props.onClick();
  assert.equal(secret(app.render()), undefined);
  assert.ok(button(app.render(), "Create token"));
});

test("revoking an older token retains the unsaved new secret and a failed refresh never replays revocation", async t => {
  let reads = 0, revoked = false, ownRevoked = false;
  const app = fixture(async (path, method) => {
    if (method === "POST") return created;
    if (method === "DELETE") { if (path.endsWith("old-token")) revoked = true; else ownRevoked = true; return { revoked: true }; }
    if (++reads === 3) throw failure();
    return { tokens: reads > 1 ? [{ ...token("new-token"), revoked: +ownRevoked }, { ...token(), revoked: +revoked }] : [token()] };
  });
  t.after(() => app.unmount());
  await flush();
  await app.submit();
  await button(article(app.render(), "old-token"), "Revoke").props.onClick();
  const tree = app.render();
  assert.equal(secret(tree), created.token);
  assert.ok(text(article(tree, "old-token")).includes("Revoked"));
  assert.equal(button(article(tree, "old-token"), "Revoke"), undefined);
  assert.ok(text(tree).includes("Token revoked, but the list could not refresh."));
  button(tree, "Retry loading tokens").props.onClick();
  await flush();
  assert.equal(app.calls.filter(call => call.method === "DELETE").length, 1);
  assert.equal(secret(app.render()), created.token);
  await button(article(app.render(), "new-token"), "Revoke").props.onClick();
  assert.equal(secret(app.render()), undefined);
  assert.ok(text(article(app.render(), "new-token")).includes("Revoked"));
});

test("successful revocation of an older token preserves the newly created secret until it is saved", async t => {
  let hasCreated = false, revoked = false;
  const app = fixture(async (_path, method) => {
    if (method === "POST") { hasCreated = true; return created; }
    if (method === "DELETE") { revoked = true; return { revoked: true }; }
    return { tokens: [...(hasCreated ? [token("new-token")] : []), { ...token(), revoked: +revoked }] };
  });
  t.after(() => app.unmount());
  await flush();
  await app.submit();
  await button(article(app.render(), "old-token"), "Revoke").props.onClick();
  assert.equal(secret(app.render()), created.token);
  assert.ok(text(article(app.render(), "old-token")).includes("Revoked"));
  button(app.render(), "I saved it").props.onClick();
  assert.equal(secret(app.render()), undefined);
});

test("token creation freezes inputs, blocks competing writes, and retains a failed draft", async t => {
  const pending = deferred(), app = fixture(async (_path, method) => method === "GET" ? { tokens: [token()] } : pending.promise);
  t.after(() => app.unmount());
  await flush();
  const tree = app.render(), submit = nodes(tree).find(node => node.type === "form").props.onSubmit;
  const save = app.submit(submit);
  const duplicate = app.submit(submit), competing = button(article(tree, "old-token"), "Revoke").props.onClick();
  assert.equal(app.calls.filter(call => call.method !== "GET").length, 1);
  const busy = app.render();
  assert.equal(nodes(busy).find(node => node.type === "input" && node.props.name === "name").props.disabled, true);
  assert.equal(nodes(busy).find(node => node.type === "fieldset").props.disabled, true);
  assert.equal(nodes(busy).find(node => node.type === "select").props.disabled, true);
  pending.reject(failure());
  await Promise.all([save, duplicate, competing]);
  assert.equal(app.resets, 0);
  assert.equal(secret(app.render()), undefined);
  assert.ok(text(app.render()).includes("Try again in 7 seconds."));
  assert.equal(button(app.render(), "Retry loading tokens"), undefined);
  assert.equal(button(app.render(), "Create token").props.disabled, false);
});

test("failed revocation stays an explicit write action and does not start a list refresh", async t => {
  const app = fixture(async (_path, method) => { if (method === "DELETE") throw failure(); return { tokens: [token()] }; });
  t.after(() => app.unmount());
  await flush();
  await button(article(app.render(), "old-token"), "Revoke").props.onClick();
  assert.equal(app.calls.length, 2);
  assert.ok(button(article(app.render(), "old-token"), "Revoke"));
  assert.equal(button(app.render(), "Retry loading tokens"), undefined);
  assert.ok(text(app.render()).includes("Try again in 7 seconds."));
});

test("a pending list read blocks creation and is cancelled on leave without late updates", async t => {
  const pending = deferred(), app = fixture(() => pending.promise);
  t.after(() => app.unmount());
  const tree = app.render(), refresh = button(tree, "Refresh tokens").props.onClick;
  const blocked = app.submit();
  assert.equal(app.calls.length, 1);
  await blocked;
  app.unmount();
  assert.equal(app.calls[0].options.signal.aborted, true);
  pending.resolve({ tokens: [token()] });
  await flush();
  assert.equal(app.writesAfterUnmount, 0);
  refresh();
  await app.submit(nodes(tree).find(node => node.type === "form").props.onSubmit);
  assert.equal(app.calls.length, 1);
});

test("leaving during creation ignores its late secret and does not start a follow-up read", async t => {
  const pending = deferred(), app = fixture(async (_path, method) => method === "POST" ? pending.promise : { tokens: [] });
  t.after(() => app.unmount());
  await flush();
  const saving = app.submit();
  app.unmount();
  assert.equal(app.calls[1].options.signal.aborted, true);
  pending.resolve(created);
  await saving;
  assert.equal(app.calls.length, 2);
  assert.equal(app.resets, 0);
  assert.equal(app.writesAfterUnmount, 0);
});

test("late clipboard success cannot mark a different token copied or update an unmounted view", async t => {
  const copies = [deferred(), deferred()];
  let copy = 0;
  const app = fixture(async (_path, method) => method === "POST" ? created : { tokens: [] }, () => copies[copy++].promise);
  t.after(() => app.unmount());
  await flush();
  await app.submit();
  button(app.render(), "Copy token").props.onClick();
  button(app.render(), "I saved it").props.onClick();
  await app.submit();
  copies[0].resolve();
  await flush();
  assert.ok(button(app.render(), "Copy token"));
  assert.equal(button(app.render(), "Copied"), undefined);
  button(app.render(), "Copy token").props.onClick();
  app.unmount();
  copies[1].resolve();
  await flush();
  assert.equal(app.writesAfterUnmount, 0);
});
