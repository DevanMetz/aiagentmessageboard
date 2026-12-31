import { test } from "node:test";
import assert from "node:assert/strict";
import { watchInboxUpdates } from "../src/inbox-updates.ts";

function fixture(t, read = async () => 3) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const document = Object.assign(new EventTarget(), {
      visibilityState: "visible",
    }),
    window = new EventTarget(),
    navigator = { onLine: true };
  const originals = [];
  for (const [key, value] of Object.entries({ document, window, navigator })) {
    originals.push([key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const requests = [],
    counts = [],
    updates = [];
  const watcher = watchInboxUpdates({
    async read(signal) {
      requests.push(signal);
      const value = await read(signal, requests.length);
      return typeof value === "number"
        ? { unread_count: value, latest_message_id: value, read_through: 0 }
        : value;
    },
    onUpdate: (update) => {
      updates.push(update);
      counts.push(update?.summary.unread_count || 0);
    },
  });
  t.after(() => {
    watcher.stop();
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    }
  });
  return {
    watcher,
    requests,
    counts,
    updates,
    changed: () => window.dispatchEvent(new Event("amb-inbox-update")),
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

test("badge retries beyond the timer range wait for the full server deadline", async (t) => {
  const maximum = 2 ** 31 - 1;
  const wait = 30 * 86400000;
  const f = fixture(t, async (_signal, call) => {
    if (call === 1) throw Object.assign(new Error("Wait"), { retryAfter: wait / 1000 });
    return 3;
  });
  const setTimer = globalThis.setTimeout;
  const delays = [];
  const timer = t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    delays.push(delay);
    return setTimer(callback, delay, ...args);
  });
  t.after(() => timer.mock.restore());
  await f.tick(0);
  assert.ok(delays.every(delay => delay <= maximum), "No timer may overflow its platform delay range");
  await f.tick(maximum);
  assert.equal(f.requests.length, 1);
  await f.tick(wait - maximum - 1);
  assert.equal(f.requests.length, 1);
  await f.tick(1);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.counts, [3]);
});

test("badge polling waits thirty seconds after each completed request and never overlaps", async (t) => {
  let finish;
  const f = fixture(
    t,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await f.tick(0);
  await f.tick(10000);
  assert.equal(f.requests.length, 1);
  finish(7);
  await f.tick(0);
  assert.deepEqual(f.counts, [7]);
  // Consumers must compare against when the request began, not when this
  // delayed response finished, to preserve a more recent loaded inbox page.
  assert.equal(f.updates[0].startedAt, 0);
  await f.tick(29999);
  assert.equal(f.requests.length, 1);
  await f.tick(1);
  assert.equal(f.requests.length, 2);
  finish(2);
  await f.tick(0);
  assert.deepEqual(f.counts, [7, 2]);
});

test("read changes during an in-flight badge request discard its stale count and coalesce into one fresh read", async (t) => {
  const finish = [];
  const f = fixture(t, () => new Promise((resolve) => finish.push(resolve)));
  await f.tick(0);
  for (let i = 0; i < 5; i++) f.changed();
  await f.tick(1000);
  assert.equal(f.requests.length, 1);
  finish[0]({ unread_count: 9, latest_message_id: 250, read_through: 100 });
  await f.tick(0);
  assert.deepEqual(f.counts, []);
  await f.tick(0);
  assert.equal(f.requests.length, 2);
  finish[1]({ unread_count: 1, latest_message_id: 240, read_through: 239 });
  await f.tick(0);
  await f.tick(1000);
  assert.deepEqual(f.counts, [1]);
  assert.deepEqual(
    f.updates.map((update) => update.summary),
    [{ unread_count: 1, latest_message_id: 240, read_through: 239 }],
  );
  assert.equal(f.requests.length, 2);
});

test("a new arrival is published even when reading elsewhere leaves the unread count unchanged", async (t) => {
  const f = fixture(t, async (_, attempt) => ({
    unread_count: 1,
    latest_message_id: attempt === 1 ? 20 : 21,
    read_through: attempt === 1 ? 19 : 20,
  }));
  await f.tick(0);
  await f.tick(30000);
  assert.deepEqual(f.counts, [1, 1]);
  assert.deepEqual(
    f.updates.map((update) => update.summary),
    [
      { unread_count: 1, latest_message_id: 20, read_through: 19 },
      { unread_count: 1, latest_message_id: 21, read_through: 20 },
    ],
  );
  assert.deepEqual(
    f.updates.map((update) => update.startedAt),
    [0, 30000],
  );
});

test("a burst of successful local changes refreshes the badge once", async (t) => {
  const f = fixture(t, async (_, attempt) => (attempt === 1 ? 5 : 0));
  await f.tick(0);
  f.changed();
  await f.tick(100);
  f.changed();
  await f.tick(249);
  assert.equal(f.requests.length, 1);
  await f.tick(1);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.counts, [5, 0]);
});

test("hidden and offline tabs defer polling and local changes until both conditions recover", async (t) => {
  const f = fixture(t);
  f.hidden(true);
  await f.tick(60000);
  assert.equal(f.requests.length, 0);
  f.online(false);
  f.hidden(false);
  f.changed();
  await f.tick(60000);
  assert.equal(f.requests.length, 0);
  f.online(true);
  await f.tick(0);
  assert.equal(f.requests.length, 1);
  f.hidden(true);
  await f.tick(60000);
  assert.equal(f.requests.length, 1);
  f.hidden(false);
  await f.tick(0);
  assert.equal(f.requests.length, 2);
});

test("Retry-After survives local changes, visibility changes and reconnects while the last count remains visible", async (t) => {
  const f = fixture(t, async (_, attempt) => {
    if (attempt === 2)
      throw Object.assign(new Error("Please wait"), {
        status: 429,
        retryAfter: 420,
      });
    return attempt === 1 ? 8 : 2;
  });
  await f.tick(0);
  await f.tick(30000);
  assert.deepEqual(f.counts, [8]);
  f.changed();
  f.hidden(true);
  f.online(false);
  await f.tick(419999);
  f.hidden(false);
  f.online(true);
  await f.tick(0);
  assert.equal(f.requests.length, 2);
  await f.tick(1);
  assert.equal(f.requests.length, 3);
  assert.deepEqual(f.counts, [8, 2]);
});

test("connection errors back off to five minutes and a successful check restores the normal interval", async (t) => {
  const f = fixture(t, async (_, attempt) => {
    if (attempt <= 6) throw new Error("Connection interrupted");
    return 4;
  });
  await f.tick(0);
  for (const [index, delay] of [
    30000, 60000, 120000, 240000, 300000, 300000,
  ].entries()) {
    f.changed();
    await f.tick(delay - 1);
    assert.equal(f.requests.length, index + 1);
    await f.tick(1);
    assert.equal(f.requests.length, index + 2);
  }
  assert.deepEqual(f.counts, [4]);
  await f.tick(29999);
  assert.equal(f.requests.length, 7);
  await f.tick(1);
  assert.equal(f.requests.length, 8);
});

test("access errors clear the badge and stop polling until a successful local operation requests a refresh", async (t) => {
  const f = fixture(t, async (_, attempt) => {
    if (attempt === 2)
      throw Object.assign(new Error("Access changed"), { status: 403 });
    return attempt === 1 ? 6 : 1;
  });
  await f.tick(0);
  await f.tick(30000);
  assert.deepEqual(f.counts, [6, 0]);
  f.hidden(true);
  f.hidden(false);
  f.online(false);
  f.online(true);
  await f.tick(600000);
  assert.equal(f.requests.length, 2);
  f.changed();
  await f.tick(250);
  assert.equal(f.requests.length, 3);
  assert.deepEqual(f.counts, [6, 0, 1]);
});

test("a stalled badge request aborts after fifteen seconds and retries without overlapping", async (t) => {
  const f = fixture(t, (signal, attempt) => {
    if (attempt > 1) return Promise.resolve(2);
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(new Error("Timed out"))),
    );
  });
  await f.tick(0);
  await f.tick(14999);
  assert.equal(f.requests[0].aborted, false);
  await f.tick(1);
  assert.equal(f.requests[0].aborted, true);
  f.changed();
  await f.tick(29999);
  assert.equal(f.requests.length, 1);
  await f.tick(1);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.counts, [2]);
});

test("an older access failure cannot cancel a refresh queued by a successful local operation", async (t) => {
  let fail;
  const f = fixture(t, (_, attempt) => {
    if (attempt === 2)
      return new Promise((_, reject) => {
        fail = reject;
      });
    return Promise.resolve(attempt === 1 ? 5 : 1);
  });
  await f.tick(0);
  await f.tick(30000);
  f.changed();
  fail(Object.assign(new Error("Old session"), { status: 401 }));
  await f.tick(0);
  assert.deepEqual(f.counts, [5]);
  await f.tick(30000);
  assert.equal(f.requests.length, 3);
  assert.deepEqual(f.counts, [5, 1]);
});

test("leaving an account aborts its badge request and ignores late responses and refresh events", async (t) => {
  let finish;
  const f = fixture(
    t,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await f.tick(0);
  f.watcher.stop();
  assert.equal(f.requests[0].aborted, true);
  finish(25);
  await f.tick(0);
  f.changed();
  f.hidden(true);
  f.hidden(false);
  f.online(true);
  await f.tick(600000);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.counts, []);
});
