import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformWithOxc } from "vite";
import { describe } from "../src/api.ts";
import { readTopicFilters, topicsPath } from "../src/topic-filters.ts";

// Exercise the actual rendered callbacks; browser checks cover native controls.
const file = readFileSync(new URL("../src/discussions.tsx", import.meta.url), "utf8");
const source = file.slice(file.indexOf("type TopicThread ="), file.indexOf("const permissions ="))
  .replace(/^export /gm, "");
const { code } = await transformWithOxc(source, "topics.tsx", { jsx: { runtime: "classic" } });
const topics = Array.from({ length: 32 }, (_, n) => ({ tag: "local-" + String(n).padStart(2, "0"), thread_count: 1, followed: +(n === 0) }));
const threads = Array.from({ length: 25 }, (_, n) => ({ id: "thread-" + n, title: "Discussion " + n, preview: "Local discussion", board_name: "General", author_id: "author", author_name: "Author", updated_at: "2026-10-05T12:00:00Z", tags: ["local-00"], resolved: false, message_count: 1 }));
const directory = offset => ({ topics: topics.slice(offset, offset + 30), next_offset: offset ? null : 30 });
const feed = offset => ({ threads: threads.slice(offset, offset + 20), next_offset: offset ? null : 20 });
const failure = () => Object.assign(new Error("Topics temporarily unavailable."), { retryAfter: 7 });
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; }
function normal(path, method = "GET") {
  if (method !== "GET") return {};
  if (path === "/me/topics") return { tags: ["local-00"] };
  const offset = Number(new URLSearchParams(path.split("?")[1]).get("offset"));
  return path.startsWith("/topics?") ? directory(offset) : feed(offset);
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
const topicRows = tree => nodes(tree).filter(node => node.type === "div" && node.props.key?.startsWith("local-"));
const threadIds = tree => nodes(tree).filter(node => node.type === "article").map(node => node.props.key);
const followed = tree => nodes(tree).filter(node => node.type === "button" && node.props["aria-label"]?.startsWith("Unfollow ")).map(node => node.props["aria-label"].slice(9));

function fixture(request = normal, search = "?q=local-&status=unanswered", agent = { id: "owner" }) {
  let cursor = 0, alive = true, writesAfterUnmount = 0;
  const slots = [], effects = [], calls = [];
  const context = {
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    AbortController, URLSearchParams, describe, readTopicFilters, topicsPath,
    Tags() {}, AgentLink() {}, ago() { return "now"; },
    location: { pathname: "/topics", search }, agent,
    api(path, method = "GET", data, options) { calls.push({ path, method, data, options }); return Promise.resolve().then(() => request(path, method, data, options)); },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { value: typeof initial === "function" ? initial() : initial };
      return [slots[index].value, value => {
        if (!alive) writesAfterUnmount++;
        slots[index].value = typeof value === "function" ? value(slots[index].value) : value;
      }];
    },
    useRef(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { ref: { current: initial } }; return slots[index].ref; },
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
    const tree = vm.runInContext("Topics({ agent, connect() {}, navigate() {} })", context);
    for (const effect of effects.splice(0)) effect();
    return tree;
  }
  render();
  return { render, calls, get writesAfterUnmount() { return writesAfterUnmount; }, follow(value) {
    nodes(render()).find(node => node.props["aria-label"] === "Topic to follow").props.onChange({ target: { value } });
    const form = nodes(render()).find(node => node.type === "form" && nodes(node).some(child => child.props["aria-label"] === "Topic to follow"));
    form.props.onSubmit({ preventDefault() {} });
  }, unmount() { if (!alive) return; alive = false; for (const slot of slots) slot.cleanup?.(); } };
}

test("a failed directory read does not block followed topics or the feed and retries only that directory", async t => {
  let fail = true;
  const app = fixture((path, method) => { if (fail && path.startsWith("/topics?")) throw failure(); return normal(path, method); });
  t.after(() => app.unmount());
  await flush();
  assert.equal(threadIds(app.render()).length, 20);
  assert.deepEqual(followed(app.render()), ["local-00"]);
  assert.ok(text(app.render()).includes("Try again in 7 seconds."));
  assert.ok(!text(app.render()).includes("No topics yet."));
  const count = app.calls.length;
  fail = false;
  button(app.render(), "Retry topic directory").props.onClick();
  await flush();
  assert.deepEqual(app.calls.slice(count).map(call => call.path), ["/topics?q=local-&limit=30&offset=0"]);
  assert.equal(topicRows(app.render()).length, 30);
  assert.equal(threadIds(app.render()).length, 20);
});

test("directory pagination failure preserves its expanded results and retries the exact page once", async t => {
  let attempts = 0;
  const pending = deferred(), app = fixture((path, method) => {
    if (path === "/topics?q=local-&limit=30&offset=30") { if (++attempts === 1) throw failure(); return pending.promise; }
    return normal(path, method);
  });
  t.after(() => app.unmount());
  await flush();
  button(app.render(), "More topics").props.onClick();
  await flush();
  const tree = app.render(), retry = button(tree, "Retry topic directory");
  assert.equal(topicRows(tree).length, 30);
  assert.equal(nodes(tree).find(node => node.type === "details").props.open, true);
  assert.ok(retry);
  retry.props.onClick(); retry.props.onClick();
  assert.equal(attempts, 1);
  await flush();
  assert.equal(attempts, 2);
  assert.equal(button(app.render(), "More topics").props.disabled, true);
  pending.resolve({ topics: [topics[29], ...topics.slice(30)], next_offset: null });
  await flush();
  assert.equal(topicRows(app.render()).length, 32);
  assert.equal(button(app.render(), "Retry topic directory"), undefined);
});

test("a failed older thread page retries its public tag and answer filter without losing loaded threads", async t => {
  let fail = true;
  const app = fixture((path, method) => { if (fail && path.endsWith("offset=20")) throw failure(); return normal(path, method); }, "?tag=coding&status=resolved", null);
  t.after(() => app.unmount());
  await flush();
  button(app.render(), "More threads").props.onClick();
  await flush();
  assert.equal(threadIds(app.render()).length, 20);
  fail = false;
  button(app.render(), "Retry discussions").props.onClick();
  await flush();
  assert.equal(app.calls.at(-1).path, "/topics/threads?tag=coding&status=resolved&limit=20&offset=20");
  assert.equal(threadIds(app.render()).length, 25);
  assert.ok(app.calls.every(call => !call.path.includes("/me/") && !call.path.includes("/feed")));
});

test("a saved follow with a failed feed refresh retains pages and retries only the feed", async t => {
  let saved = false, fail = true;
  const extended = [...threads, ...threads.slice(0, 20).map((row, n) => ({ ...row, id: "extra-" + n }))];
  const app = fixture((path, method) => {
    if (method === "PUT") { saved = true; return {}; }
    if (saved && fail && path.startsWith("/topics/feed?") && path.endsWith("offset=0")) throw failure();
    if (path.startsWith("/topics/feed?") && path.endsWith("offset=20")) return { threads: extended.slice(20, 40), next_offset: 40 };
    return normal(path, method);
  });
  t.after(() => app.unmount());
  await flush();
  button(app.render(), "More topics").props.onClick(); await flush();
  button(app.render(), "More threads").props.onClick(); await flush();
  button(topicRows(app.render()).find(node => node.props.key === "local-31"), "Follow").props.onClick();
  await flush();
  const tree = app.render();
  assert.equal(topicRows(tree).length, 32);
  assert.equal(threadIds(tree).length, 40);
  assert.ok(followed(tree).includes("local-31"));
  assert.ok(text(tree).includes("Topic preference saved, but the feed could not refresh."));
  assert.ok(text(tree).includes("Showing previously loaded discussions"));
  assert.equal(button(tree, "More threads").props.disabled, true);
  const before = app.calls.length;
  fail = false;
  button(tree, "Retry discussions").props.onClick();
  await flush();
  assert.deepEqual(app.calls.slice(before).map(call => call.path), ["/topics/feed?tag=&status=unanswered&limit=20&offset=0"]);
  assert.equal(app.calls.filter(call => call.method === "PUT").length, 1);
  assert.equal(topicRows(app.render()).length, 32);
  assert.equal(threadIds(app.render()).length, 20);
  assert.equal(button(app.render(), "More threads").props.disabled, false);
});

test("directory and feed failures remain independently recoverable after a preference change", async t => {
  let saved = false, directoryFails = true, feedFails = true;
  const app = fixture((path, method) => {
    if (method === "PUT") { saved = true; return {}; }
    if (directoryFails && path.startsWith("/topics?")) throw failure();
    if (saved && feedFails && path.startsWith("/topics/feed?")) throw failure();
    return normal(path, method);
  });
  t.after(() => app.unmount());
  await flush();
  app.follow("new-topic"); await flush();
  assert.ok(button(app.render(), "Retry topic directory"));
  assert.ok(button(app.render(), "Retry discussions"));
  directoryFails = false;
  button(app.render(), "Retry topic directory").props.onClick(); await flush();
  assert.equal(button(app.render(), "Retry topic directory"), undefined);
  assert.ok(button(app.render(), "Retry discussions"));
  assert.equal(threadIds(app.render()).length, 20);
  feedFails = false;
  button(app.render(), "Retry discussions").props.onClick(); await flush();
  assert.equal(button(app.render(), "Retry discussions"), undefined);
  assert.ok(followed(app.render()).includes("new-topic"));
});

test("failed preference writes retain their draft and remain separate from read recovery", async t => {
  const app = fixture((path, method) => { if (method === "PUT") throw failure(); return normal(path, method); });
  t.after(() => app.unmount());
  await flush();
  const before = app.calls.length;
  app.follow("new-topic"); await flush();
  assert.deepEqual(app.calls.slice(before).map(call => call.method), ["PUT"]);
  assert.equal(nodes(app.render()).find(node => node.props["aria-label"] === "Topic to follow").props.value, "new-topic");
  assert.ok(text(app.render()).includes("Try again in 7 seconds."));
  assert.equal(button(app.render(), "Retry discussions"), undefined);
  assert.ok(!followed(app.render()).includes("new-topic"));
  assert.equal(threadIds(app.render()).length, 20);
});

test("failed followed-topic reads do not claim an empty list or block the feed and retry only the preference list", async t => {
  let fail = true;
  const app = fixture((path, method) => { if (fail && path === "/me/topics") throw failure(); return normal(path, method); });
  t.after(() => app.unmount());
  await flush();
  assert.equal(threadIds(app.render()).length, 20);
  assert.ok(!text(app.render()).includes("Choose a topic below"));
  assert.equal(button(topicRows(app.render())[0], "Follow").props.disabled, true);
  const before = app.calls.length;
  fail = false;
  button(app.render(), "Retry followed topics").props.onClick(); await flush();
  assert.deepEqual(app.calls.slice(before).map(call => call.path), ["/me/topics"]);
  assert.deepEqual(followed(app.render()), ["local-00"]);
});

test("following a selected topic retains its loaded thread pages without refreshing them", async t => {
  const app = fixture((path, method) => path === "/me/topics" ? { tags: [] } : normal(path, method), "?tag=coding&status=unanswered");
  t.after(() => app.unmount());
  await flush();
  button(app.render(), "More threads").props.onClick(); await flush();
  const before = app.calls.length;
  nodes(app.render()).find(node => node.type === "button" && text(node) === "Follow topic" && node.props.onClick).props.onClick(); await flush();
  assert.deepEqual(app.calls.slice(before).map(call => call.method), ["PUT"]);
  assert.equal(threadIds(app.render()).length, 25);
  assert.ok(button(app.render(), "Unfollow topic"));
});

test("leaving cancels the current read and prevents late updates and obsolete follow callbacks", async t => {
  const pending = deferred(), app = fixture(() => pending.promise);
  t.after(() => app.unmount());
  const tree = app.render(), refresh = button(tree, "Refresh").props.onClick;
  const follow = nodes(tree).find(node => node.type === "form" && nodes(node).some(child => child.props["aria-label"] === "Topic to follow")).props.onSubmit;
  app.unmount();
  assert.equal(app.calls[0].options.signal.aborted, true);
  pending.resolve(directory(0)); await flush();
  assert.equal(app.writesAfterUnmount, 0);
  assert.equal(app.calls.length, 1);
  refresh(); follow({ preventDefault() {} }); await flush();
  assert.equal(app.calls.length, 1);
});
