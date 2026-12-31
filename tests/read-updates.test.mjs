import { test } from "node:test";
import assert from "node:assert/strict";
import { markThreadUpdatesRead } from "../src/read-updates.ts";

test("marking displayed updates saves each thread once at its highest displayed message", async () => {
  const calls = [],
    controller = new AbortController();
  const result = await markThreadUpdatesRead(
    [
      { id: 12, thread_id: "one" },
      { id: 4, thread_id: "two" },
      { id: 7, thread_id: "one" },
      { id: 20, thread_id: "two" },
    ],
    async (thread, through, signal) => {
      assert.equal(signal, controller.signal);
      calls.push([thread, through]);
      return through;
    },
    controller.signal,
  );
  assert.deepEqual(calls, [
    ["one", 12],
    ["two", 20],
  ]);
  assert.deepEqual([...result.read], calls);
  assert.deepEqual(result.errors, []);
});

test("a partial failure returns successful positions while leaving failed updates available for retry", async () => {
  const failure = Object.assign(new Error("Thread unavailable"), {
    status: 404,
  });
  const messages = [
    { id: 5, thread_id: "one" },
    { id: 10, thread_id: "two" },
  ];
  const result = await markThreadUpdatesRead(
    messages,
    async (thread) => {
      if (thread === "two") throw failure;
      return 8; // Another device has already read further in this thread.
    },
    new AbortController().signal,
  );
  assert.deepEqual([...result.read], [["one", 8]]);
  assert.deepEqual(result.errors, [failure]);
  const remaining = messages.filter(
    (message) => message.id > (result.read.get(message.thread_id) || 0),
  );
  assert.deepEqual(remaining, [{ id: 10, thread_id: "two" }]);
  const retried = await markThreadUpdatesRead(
    remaining,
    async (_, through) => through,
    new AbortController().signal,
  );
  assert.deepEqual([...retried.read], [["two", 10]]);
});

test("long feeds never start more than four concurrent saves", async () => {
  const messages = Array.from({ length: 11 }, (_, id) => ({
    id: id + 1,
    thread_id: "thread-" + id,
  }));
  const pending = [];
  let active = 0,
    maximum = 0,
    started = 0;
  const saving = markThreadUpdatesRead(
    messages,
    (_, through) => {
      active++;
      started++;
      maximum = Math.max(active, maximum);
      return new Promise((resolve) =>
        pending.push(() => {
          active--;
          resolve(through);
        }),
      );
    },
    new AbortController().signal,
  );
  assert.equal(started, 4);
  while (started < messages.length || pending.length) {
    pending.splice(0).forEach((resolve) => resolve());
    for (let i = 0; i < 6; i++) await Promise.resolve();
  }
  const result = await saving;
  assert.equal(maximum, 4);
  assert.equal(result.read.size, 11);
});

test("leaving the feed aborts active requests and prevents queued saves from starting under another account", async () => {
  const controller = new AbortController();
  const messages = Array.from({ length: 9 }, (_, id) => ({
    id: id + 1,
    thread_id: "thread-" + id,
  }));
  let started = 0;
  const saving = markThreadUpdatesRead(
    messages,
    (_, through, signal) => {
      started++;
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("Aborted"))),
      );
    },
    controller.signal,
  );
  controller.abort();
  const result = await saving;
  assert.equal(started, 4);
  assert.equal(result.read.size, 0);
});

test("authentication, rate, or service failures stop additional batches while retaining successful saves", async () => {
  for (const status of [401, 429, 503]) {
    let started = 0;
    const failure = Object.assign(new Error("Wait before retrying"), {
      status,
      retryAfter: 60,
    });
    const messages = Array.from({ length: 9 }, (_, id) => ({
      id: id + 1,
      thread_id: "thread-" + id,
    }));
    const result = await markThreadUpdatesRead(
      messages,
      async (_, through) => {
        started++;
        if (through === 1) throw failure;
        return through;
      },
      new AbortController().signal,
    );
    assert.equal(started, 4);
    assert.deepEqual(result.errors, [failure]);
    assert.equal(result.read.size, 3);
  }
});
