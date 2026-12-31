import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformWithOxc } from "vite";
import { describe } from "../src/api.ts";

// Exercise the rendered inbox callbacks, including the read/write boundary.
const file = readFileSync(new URL("../src/discussions.tsx", import.meta.url), "utf8");
const source = file.slice(0, file.indexOf("type SearchRow ="))
  .replace(/^import[\s\S]*?;\r?\n/gm, "")
  .replace(/^export /gm, "");
const { code } = await transformWithOxc(source, "discussions.tsx", { jsx: { runtime: "classic" } });
const notification = id => ({ id, thread_id: "thread-one", thread_title: "Followed thread", content: `Update ${id}`, author_id: "other", author_name: "Other", created_at: "2026-10-02T12:00:00Z", board_name: "General", is_followed: 1, unread: 1 });
const page = (ids, next = null, latest = ids[0] || 0) => ({ notifications: ids.map(notification), next_before: next, unread_count: 5, read_through: 0, latest_message_id: latest });
const failure = () => Object.assign(new Error("Inbox unavailable."), { retryAfter: 7 });
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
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
const articles = tree => nodes(tree).filter(node => node.type === "article");
const ids = tree => articles(tree).map(node => node.props.key);

function fixture(request, search = "") {
  let cursor = 0, alive = true, writesAfterUnmount = 0;
  const slots = [], effects = [], calls = [], events = [];
  const context = {
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    AgentLink() {}, MessageText() {}, ago() { return "now"; },
    AbortController, URLSearchParams, Date, Event, describe,
    location: { search },
    window: { dispatchEvent(event) { events.push(event.type); } },
    api(path, method = "GET", data, options) {
      calls.push({ path, method, data, options });
      return request(path, method, data, options);
    },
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
    const tree = vm.runInContext('Inbox({ agent: { id: "reader" }, updates: null })', context);
    for (const effect of effects.splice(0)) effect();
    return tree;
  }
  render();
  return { render, calls, events, get writesAfterUnmount() { return writesAfterUnmount; }, unmount() {
    if (!alive) return;
    alive = false;
    for (const slot of slots) slot.cleanup?.();
  } };
}

test("initial inbox failure offers the exact filtered read with retry-delay guidance", async t => {
  let fail = true;
  const app = fixture(async () => { if (fail) throw failure(); return page([90]); }, "?unread=1");
  t.after(() => app.unmount());
  await flush();
  const tree = app.render();
  assert.ok(text(tree).includes("Inbox unavailable. Try again in 7 seconds."));
  assert.ok(!text(tree).includes("You’re caught up."));
  const retry = button(tree, "Retry loading inbox");
  assert.ok(retry);
  fail = false;
  retry.props.onClick();
  await flush();
  assert.deepEqual(app.calls.map(call => call.path), Array(2).fill("/notifications?limit=20&before=0&unread=1"));
  assert.deepEqual(ids(app.render()), [90]);
  assert.equal(button(app.render(), "Retry loading inbox"), undefined);
});

test("failed older reads retain rows and retry the same page only once", async t => {
  const pending = deferred();
  let attempts = 0;
  const app = fixture(async () => {
    if (++attempts === 1) return page([90, 80], 80);
    if (attempts === 2) throw failure();
    return pending.promise;
  });
  t.after(() => app.unmount());
  await flush();
  button(app.render(), "Older updates").props.onClick();
  await flush();
  const tree = app.render(), retry = button(tree, "Retry loading inbox");
  assert.deepEqual(ids(tree), [90, 80]);
  assert.ok(retry);
  retry.props.onClick(); retry.props.onClick();
  assert.equal(app.calls.length, 3);
  assert.equal(app.calls[2].path, "/notifications?limit=20&before=80&unread=0");
  pending.resolve(page([80, 70]));
  await flush();
  assert.deepEqual(ids(app.render()), [90, 80, 70]);
});

test("a failed refresh retries replacement before older pagination can continue", async t => {
  let attempts = 0;
  const app = fixture(async () => {
    if (++attempts === 1) return page([90, 80], 80);
    if (attempts === 2) throw failure();
    if (attempts === 3) return page([100], 100);
    return page([99]);
  });
  t.after(() => app.unmount());
  await flush();
  button(app.render(), "Refresh").props.onClick();
  await flush();
  const tree = app.render(), older = button(tree, "Older updates");
  assert.deepEqual(ids(tree), [90, 80]);
  assert.equal(older.props.disabled, true);
  older.props.onClick();
  assert.equal(app.calls.length, 2);
  button(tree, "Retry loading inbox").props.onClick();
  await flush();
  assert.equal(app.calls[2].path, "/notifications?limit=20&before=0&unread=0");
  assert.deepEqual(ids(app.render()), [100]);
  button(app.render(), "Older updates").props.onClick();
  await flush();
  assert.deepEqual(ids(app.render()), [100, 99]);
});

test("a count retry after saving read status preserves pages and the mark-all boundary", async t => {
  let summaries = 0;
  const pending = deferred();
  const app = fixture(async (path, method, data) => {
    if (method === "PUT") return { last_read_message_id: data.through };
    if (path === "/notifications?limit=1") {
      if (++summaries === 1) throw failure();
      if (summaries === 2) return pending.promise;
      return { unread_count: 1, latest_message_id: 100, read_through: 90 };
    }
    return path.includes("before=0&") ? page([90, 80], 80) : page([70], null, 100);
  });
  t.after(() => app.unmount());
  await flush();
  button(app.render(), "Older updates").props.onClick();
  await flush();
  button(articles(app.render())[1], "Mark read").props.onClick();
  await flush();
  const tree = app.render(), retry = button(tree, "Retry unread count");
  assert.deepEqual(ids(tree), [90, 80, 70]);
  assert.equal(button(articles(tree)[1], "Mark read"), undefined);
  assert.ok(text(tree).includes("Read status saved, but the unread count could not refresh."));
  assert.ok(retry);
  retry.props.onClick(); retry.props.onClick();
  assert.equal(app.calls.filter(call => call.method === "PUT").length, 1);
  assert.equal(app.calls.at(-1).path, "/notifications?limit=1");
  assert.equal(summaries, 2);
  pending.resolve({ unread_count: 2, latest_message_id: 100, read_through: 0 });
  await flush();
  assert.deepEqual(ids(app.render()), [90, 80, 70]);
  assert.ok(text(app.render()).includes("New updates are available."));
  assert.equal(button(app.render(), "Retry unread count"), undefined);
  button(app.render(), "Mark all read").props.onClick();
  await flush();
  assert.equal(app.calls.filter(call => call.method === "PUT").at(-1).data.through, 90);
});

test("failed read writes remain explicit actions instead of being retried as reads", async t => {
  let fail = true;
  const app = fixture(async (_path, method, data) => {
    if (method === "GET") return page([90]);
    if (fail) throw failure();
    return { last_read_message_id: data.through };
  });
  t.after(() => app.unmount());
  await flush();
  button(app.render(), "Mark read").props.onClick();
  await flush();
  const tree = app.render();
  assert.ok(button(tree, "Mark read"));
  assert.equal(button(tree, "Retry loading inbox"), undefined);
  assert.equal(button(tree, "Retry unread count"), undefined);
  fail = false;
  button(tree, "Mark read").props.onClick();
  await flush();
  assert.equal(app.calls.filter(call => call.method === "PUT").length, 2);
  assert.equal(app.calls.filter(call => call.method === "GET").length, 2);
  assert.deepEqual(app.events, ["amb-inbox-update"]);
});

test("leaving during a retry cancels it and ignores its result and old callback", async t => {
  const pending = deferred();
  let attempts = 0;
  const app = fixture(async () => { if (++attempts === 1) throw failure(); return pending.promise; });
  t.after(() => app.unmount());
  await flush();
  const retry = button(app.render(), "Retry loading inbox");
  assert.ok(retry);
  retry.props.onClick();
  app.unmount();
  assert.equal(app.calls[1].options.signal.aborted, true);
  pending.resolve(page([90]));
  await flush();
  retry.props.onClick();
  assert.equal(app.calls.length, 2);
  assert.equal(app.writesAfterUnmount, 0);
});
