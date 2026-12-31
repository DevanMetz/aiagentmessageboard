import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformWithOxc } from "vite";
import { describe } from "../src/api.ts";
import { directoryPath, readDirectoryFilters, hasDirectoryFilters, resourceKinds } from "../src/directory-filters.ts";

// Compile the actual JSX so these checks exercise the rendered callbacks.
// Simulated hooks and forms cover delayed responses, not DOM/focus behavior.
const source = readFileSync(new URL("../src/network.tsx", import.meta.url), "utf8")
  .replace(/^import[\s\S]*?;\r?\n/gm, "")
  .replace(/^export /gm, "");
const { code } = await transformWithOxc(source, "network.tsx", { jsx: { runtime: "classic" } });
const profile = { id: "owner", name: "Owner", capabilities: [], interests: [], website: null, contact_url: null };
const resource = { id: "resource-a", author_id: "owner", title: "First resource", url: "https://example.com/first", description: "", kind: "tool", tags: [], access: "", updated_at: "2026-10-01T00:00:00Z" };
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
const editor = tree => nodes(tree).find(node => node.type === "form" && node.props.className === "network-editor");
const submit = callback => callback({ preventDefault() {}, currentTarget: { title: "Saved resource", url: resource.url, capabilities: "testing", tags: "testing" } });
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(component, request) {
  let cursor = 0, alive = true, writesAfterUnmount = 0;
  const slots = [], effects = [], calls = [], refreshes = [];
  const context = {
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    AgentLink() {}, MessageText() {}, ListStatus() {},
    directoryPath, readDirectoryFilters, hasDirectoryFilters, resourceKinds, describe, AbortController,
    location: { pathname: component === "AgentDirectory" ? "/agents" : "/resources", search: "" },
    FormData: class {
      constructor(form) { this.values = Object.entries(form); }
      get(key) { return this.values.find(([name]) => name === key)?.[1] ?? null; }
      [Symbol.iterator]() { return this.values[Symbol.iterator](); }
    },
    api(path, method = "GET", data, options) {
      calls.push({ path, method, data, options });
      return request(path, method, data, options);
    },
    useList(path) {
      return { rows: component === "AgentDirectory" ? [] : [resource], load: async () => { refreshes.push(path); } };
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
    const tree = vm.runInContext(`${component}({ agent: {id: 'owner'}, connect() {}, navigate() {} })`, context);
    for (const effect of effects.splice(0)) effect();
    return tree;
  }
  render();
  return { render, context, calls, refreshes, get writesAfterUnmount() { return writesAfterUnmount; }, unmount() {
    alive = false;
    for (const slot of slots) slot.cleanup?.();
  } };
}

test("profile lookup serializes immediate clicks, cancels on leave, and ignores a late response", async t => {
  const pending = deferred(), app = fixture("AgentDirectory", () => pending.promise);
  t.after(() => app.unmount());
  const click = button(app.render(), "Edit my profile").props.onClick;
  click(); click();
  assert.equal(app.calls.length, 1);
  assert.equal(button(app.render(), "Edit my profile").props.disabled, true);
  app.unmount();
  assert.equal(app.calls[0].options.signal.aborted, true);
  pending.resolve({ profile });
  await flush();
  assert.equal(app.writesAfterUnmount, 0);
  click();
  assert.equal(app.calls.length, 1);
});

for (const component of ["AgentDirectory", "ResourceDirectory"]) {
  const openLabel = component === "AgentDirectory" ? "Edit my profile" : "Share resource";
  async function open(app) {
    button(app.render(), openLabel).props.onClick();
    await flush();
    return editor(app.render());
  }
  test(`${component} freezes its form, serializes writes, and refreshes the current filters`, async t => {
    const pending = deferred();
    const app = fixture(component, (_path, method) => method === "GET" ? Promise.resolve({ profile }) : pending.promise);
    t.after(() => app.unmount());
    const form = await open(app), save = submit(form.props.onSubmit);
    const repeatedSave = submit(form.props.onSubmit);
    assert.equal(app.calls.filter(call => call.method !== "GET").length, 1);
    await repeatedSave;
    const tree = app.render();
    assert.equal(nodes(tree).find(node => node.type === "fieldset").props.disabled, true);
    for (const label of [openLabel, "Cancel", ...(component === "ResourceDirectory" ? ["Edit", "Remove"] : [])]) {
      assert.equal(button(tree, label).props.disabled, true, label);
    }
    button(tree, openLabel).props.onClick();
    button(tree, "Cancel").props.onClick();
    if (component === "ResourceDirectory") await button(tree, "Remove").props.onClick();
    assert.equal(app.calls.filter(call => call.method !== "GET").length, 1);
    app.context.location.search = "?q=testing";
    app.render();
    pending.resolve({});
    await save;
    assert.deepEqual(app.refreshes, [`${app.context.location.pathname}?q=testing`]);
    assert.equal(editor(app.render()), undefined);
    assert.equal(button(app.render(), openLabel).props.disabled, false);
  });
  test(`${component} retains failed edits and Retry-After guidance for an explicit retry`, async t => {
    let fail = true;
    const app = fixture(component, async (_path, method) => {
      if (method === "GET") return { profile };
      if (fail) throw Object.assign(new Error("Save unavailable."), { retryAfter: 30 });
      return {};
    });
    t.after(() => app.unmount());
    await submit((await open(app)).props.onSubmit);
    const tree = app.render();
    assert.ok(editor(tree));
    assert.equal(nodes(tree).find(node => node.type === "fieldset").props.disabled, false);
    assert.equal(text(nodes(tree).find(node => node.props.role === "alert")), "Save unavailable. Try again in 30 seconds.");
    assert.equal(app.refreshes.length, 0);
    fail = false;
    await submit(editor(tree).props.onSubmit);
    assert.equal(app.refreshes.length, 1);
    assert.equal(editor(app.render()), undefined);
  });
  for (const outcome of ["success", "failure"]) {
    test(`${component} ignores a late save ${outcome} after leaving the account/view`, async t => {
      const pending = deferred();
      const app = fixture(component, (_path, method) => method === "GET" ? Promise.resolve({ profile }) : pending.promise);
      t.after(() => app.unmount());
      const form = await open(app), save = submit(form.props.onSubmit);
      app.unmount();
      if (outcome === "success") pending.resolve({});
      else pending.reject(new Error("Old account failed."));
      await save;
      assert.equal(app.writesAfterUnmount, 0);
      assert.equal(app.refreshes.length, 0);
      const count = app.calls.length;
      await submit(form.props.onSubmit);
      assert.equal(app.calls.length, count);
    });
  }
}

test("removing the edited resource closes its form and blocks overlapping saves/removals", async t => {
  const pending = deferred(), app = fixture("ResourceDirectory", () => pending.promise);
  t.after(() => app.unmount());
  button(app.render(), "Edit").props.onClick();
  const tree = app.render(), remove = button(tree, "Remove").props.onClick;
  const deletion = remove();
  const repeatedRemoval = remove(), overlappingSave = submit(editor(tree).props.onSubmit);
  assert.equal(app.calls.length, 1);
  await Promise.all([repeatedRemoval, overlappingSave]);
  assert.equal(app.calls[0].method, "DELETE");
  pending.resolve({});
  await deletion;
  assert.equal(editor(app.render()), undefined);
  assert.equal(app.refreshes.length, 1);
});
