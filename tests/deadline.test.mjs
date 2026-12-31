import { test } from "node:test";
import assert from "node:assert/strict";
import { scheduleAt } from "../src/deadline.ts";

test("deadline callbacks run asynchronously, no earlier than requested, and only once", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const calls = [];
  const cancel = scheduleAt(1000, () => calls.push(Date.now()));
  t.after(cancel);
  t.mock.timers.tick(999);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [1000]);
  const cancelPast = scheduleAt(500, () => calls.push(Date.now()));
  t.after(cancelPast);
  assert.deepEqual(calls, [1000]);
  t.mock.timers.tick(0);
  assert.deepEqual(calls, [1000, 1000]);
  t.mock.timers.tick(10000);
  assert.equal(calls.length, 2);
});

test("cancelling clears both an initial timer and a later long-wait interval", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  let calls = 0;
  const cancelNow = scheduleAt(0, () => calls++);
  cancelNow();
  t.mock.timers.tick(0);
  assert.equal(calls, 0);

  const maximum = 2 ** 31 - 1;
  const cancelLater = scheduleAt(maximum + 1000, () => calls++);
  t.after(cancelLater);
  t.mock.timers.tick(maximum);
  assert.equal(calls, 0);
  cancelLater();
  cancelLater();
  t.mock.timers.tick(10000);
  assert.equal(calls, 0);
});
