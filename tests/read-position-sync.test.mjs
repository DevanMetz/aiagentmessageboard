import { test } from "node:test";
import assert from "node:assert/strict";
import { syncReadingPosition } from "../src/read-position-sync.ts";

function fixture(t, options = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const document = Object.assign(new EventTarget(), {
    visibilityState: "visible",
  });
  const window = new EventTarget(),
    navigator = { onLine: true };
  let observer;
  class Observer {
    targets = new Set();
    constructor(callback) {
      this.callback = callback;
      observer = this;
    }
    observe(element) {
      this.targets.add(element);
    }
    unobserve(element) {
      this.targets.delete(element);
    }
    disconnect() {
      this.targets.clear();
    }
  }
  const originals = [];
  for (const [key, value] of Object.entries({
    document,
    window,
    navigator,
    IntersectionObserver: Observer,
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    originals.push([key, original]);
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const writes = [],
    loaded = [],
    errors = [],
    saves = [];
  let reads = 0;
  const tracker = syncReadingPosition({
    read: async (signal) => {
      reads++;
      return options.read ? options.read(signal) : 5;
    },
    write: async (through, signal) => {
      writes.push(through);
      return options.write ? options.write(through, signal) : through;
    },
    onLoaded: (value) => loaded.push(value),
    onSaved: () => saves.push(true),
    onError: (error) => errors.push(error),
  });
  t.after(() => {
    tracker.stop();
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    }
  });
  const elements = new Map(
    [1, 5, 7, 9, 10, 11, 50, 60].map((id) => [id, { id: "message-" + id }]),
  );
  tracker.observe([...elements.values()]);
  return {
    tracker,
    writes,
    loaded,
    errors,
    saves,
    observer,
    get reads() {
      return reads;
    },
    observe: (ids) => tracker.observe(ids.map((id) => elements.get(id))),
    intersect(id, isIntersecting = true) {
      observer.callback([{ target: elements.get(id), isIntersecting }]);
    },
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

test("reading retries beyond the timer range keep the server deadline", async (t) => {
  const maximum = 2 ** 31 - 1;
  const wait = 30 * 86400000;
  let calls = 0;
  const f = fixture(t, {
    read: async () => {
      if (++calls === 1) throw Object.assign(new Error("Wait"), { retryAfter: wait / 1000 });
      return 5;
    },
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
  assert.equal(f.reads, 1);
  f.tracker.retry();
  await f.tick(wait - maximum - 1);
  assert.equal(f.reads, 1);
  await f.tick(1);
  assert.equal(f.reads, 2);
  assert.deepEqual(f.loaded, [5]);
});

test("reading starts at the server position, coalesces visible messages, and avoids repeated writes after pagination", async (t) => {
  const f = fixture(t);
  await f.tick(0);
  assert.deepEqual(f.loaded, [5]);
  f.intersect(1);
  f.intersect(5);
  await f.tick(1000);
  assert.deepEqual(f.writes, []);
  f.intersect(7);
  f.intersect(9);
  await f.tick(999);
  assert.deepEqual(f.writes, []);
  await f.tick(1);
  assert.deepEqual(f.writes, [9]);
  f.observe([5, 7, 9, 10]);
  f.intersect(9);
  await f.tick(1000);
  assert.deepEqual(f.writes, [9]);
  f.intersect(10);
  await f.tick(1000);
  assert.deepEqual(f.writes, [9, 10]);
  assert.equal(f.reads, 1);
});

test("queued reading progress pauses while hidden or offline and resumes from visible messages", async (t) => {
  const f = fixture(t);
  f.hidden(true);
  await f.tick(1000);
  assert.equal(f.reads, 0);
  f.hidden(false);
  await f.tick(0);
  f.intersect(7);
  await f.tick(500);
  f.hidden(true);
  f.intersect(9);
  await f.tick(30000);
  assert.deepEqual(f.writes, []);
  f.hidden(false);
  await f.tick(1000);
  assert.deepEqual(f.writes, [9]);
  f.intersect(10);
  f.online(false);
  await f.tick(30000);
  assert.deepEqual(f.writes, [9]);
  f.online(true);
  await f.tick(1000);
  assert.deepEqual(f.writes, [9, 10]);
});

test("a failed initial sync recovers automatically and honors Retry-After across visibility changes and manual retries", async (t) => {
  let attempt = 0;
  const failure = Object.assign(new Error("Slow down"), {
    status: 429,
    retryAfter: 60,
  });
  const f = fixture(t, {
    read: async () => {
      if (!attempt++) throw failure;
      return 5;
    },
  });
  f.intersect(7);
  await f.tick(0);
  assert.deepEqual(f.errors, [failure]);
  f.hidden(true);
  f.hidden(false);
  f.tracker.retry();
  await f.tick(59999);
  assert.equal(f.reads, 1);
  assert.deepEqual(f.writes, []);
  await f.tick(1);
  assert.deepEqual(f.loaded, [5]);
  await f.tick(1000);
  assert.deepEqual(f.writes, [7]);
  assert.equal(f.errors.at(-1), null);
});

test("failed saves retain the highest read message and respect the server retry delay", async (t) => {
  let attempt = 0;
  const f = fixture(t, {
    write: async (through) => {
      if (!attempt++)
        throw Object.assign(new Error("Try later"), {
          status: 503,
          retryAfter: 120,
        });
      return through;
    },
  });
  await f.tick(0);
  f.intersect(7);
  await f.tick(1000);
  assert.deepEqual(f.writes, [7]);
  f.intersect(11);
  f.tracker.retry();
  await f.tick(119999);
  assert.deepEqual(f.writes, [7]);
  await f.tick(1);
  assert.deepEqual(f.writes, [7, 11]);
  assert.equal(f.saves.length, 1);
});

test("only one save runs at once and a newer server position suppresses already-read messages", async (t) => {
  let finish;
  const f = fixture(t, {
    write: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  await f.tick(0);
  f.intersect(7);
  await f.tick(1000);
  f.intersect(11);
  await f.tick(1000);
  assert.deepEqual(f.writes, [7]);
  finish(50);
  await f.tick(0);
  await f.tick(1000);
  assert.deepEqual(f.writes, [7]);
  assert.deepEqual(f.loaded, [5]);
  f.intersect(60);
  await f.tick(1000);
  assert.deepEqual(f.writes, [7, 60]);
  finish(60);
  await f.tick(0);
});

test("stopping a tracker cancels queued and in-flight work and ignores late observer or response callbacks", async (t) => {
  let finish, signal;
  const f = fixture(t, {
    write: (_, suppliedSignal) => {
      signal = suppliedSignal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  await f.tick(0);
  f.observe([5, 7]);
  f.intersect(60);
  await f.tick(1000);
  assert.deepEqual(f.writes, []);
  f.intersect(7);
  await f.tick(1000);
  f.tracker.stop();
  assert.equal(signal.aborted, true);
  finish(7);
  await f.tick(0);
  f.intersect(11);
  f.hidden(false);
  f.online(true);
  await f.tick(300000);
  assert.deepEqual(f.writes, [7]);
  assert.equal(f.saves.length, 0);
  assert.equal(f.observer.targets.size, 0);
});

test("access failures stop automatic requests but an explicit retry can recover", async (t) => {
  let attempt = 0;
  const f = fixture(t, {
    read: async () => {
      if (!attempt++)
        throw Object.assign(new Error("Access changed"), { status: 403 });
      return 5;
    },
  });
  await f.tick(0);
  await f.tick(300000);
  f.hidden(true);
  f.hidden(false);
  await f.tick(1000);
  assert.equal(f.reads, 1);
  f.tracker.retry();
  await f.tick(0);
  assert.equal(f.reads, 2);
  assert.deepEqual(f.loaded, [5]);
});

test("manual retry of a connection failure is immediate when the server supplied no delay", async (t) => {
  let attempt = 0;
  const f = fixture(t, {
    read: async () => {
      if (!attempt++) throw new Error("Connection interrupted");
      return 5;
    },
  });
  await f.tick(0);
  assert.equal(f.reads, 1);
  f.tracker.retry();
  await f.tick(0);
  assert.equal(f.reads, 2);
  assert.deepEqual(f.loaded, [5]);
});

test("a stalled sync is aborted after fifteen seconds and can recover without leaving overlapping requests", async (t) => {
  let attempt = 0,
    signal;
  const f = fixture(t, {
    read: (suppliedSignal) => {
      signal = suppliedSignal;
      if (attempt++) return Promise.resolve(5);
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("Timed out"))),
      );
    },
  });
  await f.tick(0);
  await f.tick(14999);
  assert.equal(signal.aborted, false);
  await f.tick(1);
  assert.equal(signal.aborted, true);
  assert.match(f.errors.at(-1).message, /Timed out/);
  f.tracker.retry();
  await f.tick(0);
  assert.equal(f.reads, 2);
  assert.deepEqual(f.loaded, [5]);
});
