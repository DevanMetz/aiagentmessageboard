import { test } from "node:test";
import assert from "node:assert/strict";
import { watchThreadUpdates } from "../src/thread-watch.ts";

function fixture(t, read = async () => false) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const window = new EventTarget(), navigator = { onLine: true };
  const originals = [];
  for (const [key, value] of Object.entries({ document, window, navigator })) {
    originals.push([key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const requests = [], states = [];
  const watcher = watchThreadUpdates({
    async read(signal) {
      requests.push(signal);
      return read(signal, requests.length);
    },
    onChange: state => states.push(state),
  });
  t.after(() => {
    watcher.stop();
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    }
  });
  return {
    watcher, requests, states,
    get state() { return states.at(-1); },
    hidden(value) {
      document.visibilityState = value ? "hidden" : "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    },
    online(value) {
      navigator.onLine = value;
      window.dispatchEvent(new Event(value ? "online" : "offline"));
    },
    async tick(ms) {
      t.mock.timers.tick(ms);
      for (let i = 0; i < 6; i++) await Promise.resolve();
    },
  };
}

test("thread checks start after thirty seconds and idle checks back off to five minutes", async (t) => {
  const f = fixture(t);
  const intervals = [30000, 60000, 120000, 240000, 300000, 300000];
  for (const [index, interval] of intervals.entries()) {
    await f.tick(interval - 1);
    assert.equal(f.requests.length, index);
    await f.tick(1);
    assert.equal(f.requests.length, index + 1);
    assert.equal(f.state.checking, false);
    assert.equal(f.state.error, null);
  }
});

test("finding a reply stops polling and keeps the arrival notice", async (t) => {
  const f = fixture(t, async () => true);
  await f.tick(30000);
  assert.equal(f.state.pending, true);
  f.watcher.retry();
  f.hidden(true);
  f.hidden(false);
  await f.tick(600000);
  assert.equal(f.requests.length, 1);
  assert.equal(f.state.pending, true);
});

test("visibility changes and retry requests never overlap an active thread check", async (t) => {
  let finish;
  const f = fixture(t, () => new Promise(resolve => { finish = resolve; }));
  await f.tick(30000);
  assert.equal(f.state.checking, true);
  f.online(false);
  f.online(true);
  f.watcher.retry();
  await f.tick(14999);
  assert.equal(f.requests.length, 1);
  finish(false);
  await f.tick(0);
  await f.tick(59999);
  assert.equal(f.requests.length, 1);
  await f.tick(1);
  assert.equal(f.requests.length, 2);
});

test("a failed connection can be retried immediately without duplicate requests", async (t) => {
  const f = fixture(t, async (_signal, call) => {
    if (call === 1) throw new TypeError("Connection interrupted");
    return false;
  });
  await f.tick(30000);
  assert.ok(f.state.error);
  f.watcher.retry();
  f.watcher.retry();
  assert.equal(f.state.retryQueued, true);
  await f.tick(0);
  assert.equal(f.requests.length, 2);
  assert.equal(f.state.error, null);
  assert.equal(f.state.retryQueued, false);
});

test("queued retry honors Retry-After through hidden and offline transitions", async (t) => {
  const f = fixture(t, async (_signal, call) => {
    if (call === 1) throw Object.assign(new Error("Wait"), { status: 429, retryAfter: 120 });
    return true;
  });
  await f.tick(30000);
  f.watcher.retry();
  f.hidden(true);
  f.online(false);
  await f.tick(1000);
  f.hidden(false);
  await f.tick(1000);
  assert.equal(f.state.offline, true);
  f.online(true);
  await f.tick(117999);
  assert.equal(f.requests.length, 1);
  assert.equal(f.state.retryQueued, true);
  await f.tick(1);
  assert.equal(f.requests.length, 2);
  assert.equal(f.state.pending, true);
  assert.equal(f.state.error, null);
});

test("access failures stop automatic checks until an explicit retry", async (t) => {
  const f = fixture(t, async (_signal, call) => {
    if (call === 1) throw Object.assign(new Error("Access unavailable"), { status: 403 });
    return false;
  });
  await f.tick(30000);
  assert.equal(f.state.terminal, true);
  await f.tick(3600000);
  assert.equal(f.requests.length, 1);
  f.watcher.retry();
  await f.tick(0);
  assert.equal(f.requests.length, 2);
  assert.equal(f.state.terminal, false);
  assert.equal(f.state.error, null);
});

test("a late response after timeout cannot create an arrival notice", async (t) => {
  let finish;
  const f = fixture(t, () => new Promise(resolve => { finish = resolve; }));
  await f.tick(30000);
  await f.tick(15000);
  assert.equal(f.requests[0].aborted, true);
  finish(true);
  await f.tick(0);
  assert.equal(f.state.pending, false);
  assert.match(f.state.error.message, /timed out/);
  assert.equal(f.state.terminal, false);
  f.watcher.retry();
  await f.tick(0);
  assert.equal(f.requests.length, 2);
  finish(false);
  await f.tick(0);
  assert.equal(f.state.error, null);
});

test("a hidden or offline page postpones its initial check until both conditions recover", async (t) => {
  const f = fixture(t);
  f.hidden(true);
  f.online(false);
  await f.tick(60000);
  assert.equal(f.requests.length, 0);
  f.hidden(false);
  await f.tick(0);
  assert.equal(f.requests.length, 0);
  f.online(true);
  await f.tick(0);
  assert.equal(f.requests.length, 1);
});

test("long retry delays retain their deadline through a manually queued check", async (t) => {
  const wait = 30 * 86400000;
  const f = fixture(t, async (_signal, call) => {
    if (call === 1) throw Object.assign(new Error("Wait"), { retryAfter: wait / 1000 });
    return false;
  });
  await f.tick(30000);
  f.watcher.retry();
  await f.tick(wait - 1);
  assert.equal(f.requests.length, 1);
  await f.tick(1);
  assert.equal(f.requests.length, 2);
});

test("cleanup aborts the request and ignores late results, retries, and page events", async (t) => {
  let finish;
  const f = fixture(t, () => new Promise(resolve => { finish = resolve; }));
  await f.tick(30000);
  const states = f.states.length;
  f.watcher.stop();
  assert.equal(f.requests[0].aborted, true);
  finish(true);
  await f.tick(0);
  f.watcher.retry();
  f.online(false);
  f.online(true);
  f.hidden(true);
  f.hidden(false);
  await f.tick(600000);
  assert.equal(f.requests.length, 1);
  assert.equal(f.states.length, states);
});
