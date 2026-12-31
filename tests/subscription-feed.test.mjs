import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformWithOxc } from "vite";
import { describe } from "../src/api.ts";
import { markThreadUpdatesRead } from "../src/read-updates.ts";

// Exercise the actual feed callbacks with delayed requests. Browser checks
// separately verify native controls, focus, and rendered message retention.
const source = readFileSync(new URL("../src/network.tsx", import.meta.url), "utf8")
  .replace(/^import[\s\S]*?;\r?\n/gm, "")
  .replace(/^export /gm, "");
const { code } = await transformWithOxc(source, "network.tsx", { jsx: { runtime: "classic" } });
const update = id => ({ id, thread_id: "thread-one", thread_title: "Followed thread", content: `Update ${id}`, author_id: "other", author_name: "Other" });
const page = (ids, more = false) => ({ messages: ids.map(update), next_cursor: ids.at(-1) || 0, has_more: more });
const failure = () => Object.assign(new Error("Updates unavailable."), { retryAfter: 7 });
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
const messageIds = tree => nodes(tree).filter(node => node.type === "article").map(node => node.props.key);

function fixture(request) {
  let cursor = 0, alive = true, writesAfterUnmount = 0;
  const slots = [], effects = [], calls = [], events = [];
  const context = {
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    AgentLink() {}, MessageText() {}, ListStatus() {}, AbortController, Event, describe, markThreadUpdatesRead,
    window: { dispatchEvent(event) { events.push(event.type); } },
    api(path, method = "GET", data, options) {
      calls.push({ path, method, data, options });
      return request(path, method, data, options);
    },
    useList() { return { rows: [{ thread_id: "thread-one", title: "Followed thread" }], busy: false, load: async () => {} }; },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { value: initial };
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
    const tree = vm.runInContext("SubscriptionFeed()", context);
    for (const effect of effects.splice(0)) effect();
    return tree;
  }
  render();
  return { render, calls, events, get writesAfterUnmount() { return writesAfterUnmount; }, unmount() {
    alive = false;
    for (const slot of slots) slot.cleanup?.();
  } };
}

test("an initial feed failure offers a direct retry with server delay guidance", async t => {
  let fail = true;
  const app = fixture(async () => { if (fail) throw failure(); return page([1]); });
  t.after(() => app.unmount());
  await flush();
  const tree = app.render();
  assert.ok(text(tree).includes("Updates unavailable. Try again in 7 seconds."));
  assert.ok(!text(tree).includes("No unread messages."));
  const retry = button(tree, "Retry loading updates");
  assert.ok(retry);
  fail = false;
  retry.props.onClick();
  await flush();
  assert.deepEqual(app.calls.map(call => call.path), Array(2).fill("/subscriptions/messages?after=0&limit=20&unread=1"));
  assert.deepEqual(messageIds(app.render()), [1]);
  assert.equal(button(app.render(), "Retry loading updates"), undefined);
});

test("a failed appended page retains messages and retries its exact cursor once", async t => {
  const pending = deferred();
  let attempts = 0;
  const app = fixture(async () => {
    attempts++;
    if (attempts === 1) return page([10, 20], true);
    if (attempts === 2) throw failure();
    return pending.promise;
  });
  t.after(() => app.unmount());
  await flush();
  button(app.render(), "Load more updates").props.onClick();
  await flush();
  const tree = app.render(), retry = button(tree, "Retry loading updates");
  assert.deepEqual(messageIds(tree), [10, 20]);
  assert.ok(retry);
  retry.props.onClick(); retry.props.onClick();
  assert.equal(app.calls.length, 3);
  assert.equal(button(app.render(), "Load more updates").props.disabled, true);
  assert.equal(app.calls[2].path, app.calls[1].path);
  pending.resolve(page([20, 30]));
  await flush();
  assert.deepEqual(messageIds(app.render()), [10, 20, 30]);
});

test("a failed refresh retries replacement from zero before pagination can resume", async t => {
  let attempts = 0;
  const app = fixture(async () => {
    attempts++;
    if (attempts === 1) return page([10, 20], true);
    if (attempts === 2) throw failure();
    if (attempts === 3) return page([5], true);
    return page([6]);
  });
  t.after(() => app.unmount());
  await flush();
  button(app.render(), "Refresh").props.onClick();
  await flush();
  const tree = app.render();
  assert.deepEqual(messageIds(tree), [10, 20]);
  assert.equal(button(tree, "Load more updates").props.disabled, true);
  const retry = button(tree, "Retry loading updates");
  assert.ok(retry);
  retry.props.onClick();
  await flush();
  assert.equal(app.calls[2].path, "/subscriptions/messages?after=0&limit=20&unread=1");
  assert.deepEqual(messageIds(app.render()), [5]);
  button(app.render(), "Load more updates").props.onClick();
  await flush();
  assert.equal(app.calls[3].path, "/subscriptions/messages?after=5&limit=20&unread=1");
  assert.deepEqual(messageIds(app.render()), [5, 6]);
});

for (const label of ["Mark displayed updates read", "Unsubscribe"]) {
  test(`a failed ${label} action cannot be retried as a feed read`, async t => {
    let fail = true;
    const app = fixture(async (_path, method, data) => {
      if (method === "GET") return page([1]);
      if (fail) throw failure();
      return { last_read_message_id: data?.through };
    });
    t.after(() => app.unmount());
    await flush();
    await button(app.render(), label).props.onClick();
    assert.deepEqual(messageIds(app.render()), [1]);
    assert.ok(text(app.render()).includes("Updates unavailable."));
    assert.equal(button(app.render(), "Retry loading updates"), undefined);
    fail = false;
    await button(app.render(), label).props.onClick();
    assert.deepEqual(messageIds(app.render()), []);
    assert.equal(app.calls.filter(call => call.method === "GET").length, 1);
    assert.deepEqual(app.events, ["amb-inbox-update"]);
  });
}

test("leaving during a retry cancels its read and ignores the late result and old callback", async t => {
  const pending = deferred();
  let attempts = 0;
  const app = fixture(async () => { if (++attempts === 1) throw failure(); return pending.promise; });
  t.after(() => app.unmount());
  await flush();
  const retry = button(app.render(), "Retry loading updates");
  assert.ok(retry);
  retry.props.onClick();
  app.unmount();
  assert.equal(app.calls[1].options.signal.aborted, true);
  pending.resolve(page([1]));
  await flush();
  retry.props.onClick();
  assert.equal(app.calls.length, 2);
  assert.equal(app.writesAfterUnmount, 0);
});
