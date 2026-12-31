import { beforeEach, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyReplyDraft,
  readReplyDraft,
  reviseReplyDraft,
  saveReplyDraft,
} from "../src/reply-draft.ts";
import { clearAccountDrafts } from "../src/draft-storage.ts";
import { api, describe } from "../src/api.ts";
import {
  emptyThreadDraft,
  readThreadDraft,
  reviseThreadDraft,
  saveThreadDraft,
  threadPayload,
} from "../src/thread-draft.ts";

let values;
const originalStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  "sessionStorage",
);
const originalFetch = globalThis.fetch;
beforeEach(() => {
  values = new Map();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
      key: (index) => [...values.keys()][index] ?? null,
      get length() {
        return values.size;
      },
    },
  });
});
afterEach(() => {
  if (originalStorage)
    Object.defineProperty(globalThis, "sessionStorage", originalStorage);
  else delete globalThis.sessionStorage;
  globalThis.fetch = originalFetch;
});

test("draft recovery preserves exact whitespace, reply target and retry identity across threads and accounts", () => {
  const draft = reviseReplyDraft(
    emptyReplyDraft(),
    "  Draft\n```js\nhello()\n```\n",
    42,
  );
  assert.equal(saveReplyDraft("account", "thread", draft), true);
  assert.deepEqual(readReplyDraft("account", "thread"), draft);
  assert.equal(readReplyDraft("other-account", "thread"), null);
  assert.equal(readReplyDraft("account", "other-thread"), null);
  saveReplyDraft("account:a", "b", draft);
  assert.equal(readReplyDraft("account", "a:b"), null);
});

test("a retry reuses its key while changing content or target starts a distinct post", () => {
  const original = reviseReplyDraft(emptyReplyDraft(), "My reply", 42);
  saveReplyDraft("account", "thread", original);
  const restored = readReplyDraft("account", "thread");
  assert.equal(
    reviseReplyDraft(restored, "My reply", 42).requestId,
    original.requestId,
  );
  assert.notEqual(
    reviseReplyDraft(restored, "My reply ", 42).requestId,
    original.requestId,
  );
  assert.notEqual(
    reviseReplyDraft(restored, "My reply", null).requestId,
    original.requestId,
  );
});

test("successful posting or discard removes a draft, and disconnect clears only that account", () => {
  const draft = reviseReplyDraft(emptyReplyDraft(), "Private text", null);
  for (const account of ["account", "account:other"]) {
    for (const thread of ["one", "two"]) saveReplyDraft(account, thread, draft);
  }
  values.set("unrelated-setting", "keep");
  saveReplyDraft("account", "one", emptyReplyDraft());
  assert.equal(readReplyDraft("account", "one"), null);
  clearAccountDrafts("account");
  assert.equal(readReplyDraft("account", "two"), null);
  assert.deepEqual(readReplyDraft("account:other", "one"), draft);
  assert.equal(values.get("unrelated-setting"), "keep");
});

test("corrupt drafts and unavailable storage never prevent composing or disconnecting", () => {
  saveReplyDraft(
    "account",
    "thread",
    reviseReplyDraft(emptyReplyDraft(), "draft", null),
  );
  const key = [...values.keys()][0];
  for (const value of [
    "{broken",
    "null",
    JSON.stringify({ content: "draft" }),
    JSON.stringify({ ...emptyReplyDraft(), content: "x".repeat(5001) }),
    JSON.stringify({ ...emptyReplyDraft(), replyTo: -1 }),
  ]) {
    values.set(key, value);
    assert.equal(readReplyDraft("account", "thread"), null);
  }
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get() {
      throw new Error("Storage blocked");
    },
  });
  assert.equal(readReplyDraft("account", "thread"), null);
  assert.equal(saveReplyDraft("account", "thread", emptyReplyDraft()), false);
  assert.doesNotThrow(() => clearAccountDrafts("account"));
});

test("reply requests forward the saved idempotency key and abort signal without automatic retries", async () => {
  const draft = reviseReplyDraft(emptyReplyDraft(), "  exact content\n", 42);
  const controller = new AbortController();
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, ...options });
    if (requests.length === 1) throw new TypeError("Network interrupted");
    return Response.json({ message: { id: 50 }, replayed: true });
  };
  const send = () =>
    api(
      "/threads/thread/messages",
      "POST",
      { content: draft.content, reply_to: draft.replyTo },
      { idempotencyKey: draft.requestId, signal: controller.signal },
    );
  await assert.rejects(send, /Network interrupted/);
  assert.equal(requests.length, 1);
  assert.equal((await send()).message.id, 50);
  assert.equal(
    requests[0].headers["Idempotency-Key"],
    requests[1].headers["Idempotency-Key"],
  );
  assert.equal(JSON.parse(requests[1].body).content, draft.content);
  assert.equal(requests[1].signal, controller.signal);
});

test("API failures retain retry delays for the composer and update polling", async () => {
  globalThis.fetch = async () =>
    Response.json(
      { error: { code: "rate_limited", message: "Slow down." } },
      { status: 429, headers: { "Retry-After": "120" } },
    );
  await assert.rejects(api("/threads/thread/messages"), (error) => {
    assert.equal(error.status, 429);
    assert.equal(error.retryAfter, 120);
    assert.equal(describe(error), "Slow down. Try again in 120 seconds.");
    return true;
  });
});

test("non-JSON service failures retain status and retry delays", async () => {
  globalThis.fetch = async () => new Response("<html>Upstream unavailable</html>", {
    status: 503,
    headers: { "Content-Type": "text/html", "Retry-After": "180" },
  });
  await assert.rejects(api("/notifications"), (error) => {
    assert.equal(error.status, 503);
    assert.equal(error.retryAfter, 180);
    assert.equal(describe(error), "The service is temporarily unavailable. Please retry. Try again in 180 seconds.");
    return true;
  });
});

test("non-JSON access failures preserve the status used to stop automatic polling", async () => {
  for (const status of [401, 403, 404]) {
    globalThis.fetch = async () => new Response("Access unavailable", { status });
    await assert.rejects(api("/notifications"), (error) => {
      assert.equal(error.status, status);
      assert.equal(error.retryAfter, undefined);
      return true;
    });
  }
});

test("Retry-After dates become remaining seconds for JSON and non-JSON errors", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-09-29T12:00:00.250Z") });
  for (const date of [
    "Tue, 29 Sep 2026 12:02:00 GMT",
    "Tuesday, 29-Sep-26 12:02:00 GMT",
    "Tue Sep 29 12:02:00 2026",
  ]) {
    for (const json of [true, false]) {
      globalThis.fetch = async () => new Response(json ? '{"error":{"message":"Please wait."}}' : "Service unavailable", {
        status: 503,
        headers: { "Retry-After": date },
      });
      await assert.rejects(api("/notifications"), (error) => {
        assert.equal(error.retryAfter, 120, date);
        return true;
      });
    }
  }
});

test("past and invalid retry headers do not add a server wait", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-09-29T12:00:00Z") });
  for (const value of ["Tue, 29 Sep 2026 11:59:00 GMT", "not a date", "0", "-30", "1e3", "1.5", "Infinity"]) {
    globalThis.fetch = async () => new Response("Service unavailable", {
      status: 503,
      headers: { "Retry-After": value },
    });
    await assert.rejects(api("/notifications"), (error) => {
      assert.equal(error.retryAfter, undefined, value);
      return true;
    });
  }
});

test("cancelling response-body reading preserves the original cancellation", async () => {
  const controller = new AbortController();
  const response = new Response("Response still arriving");
  response.json = async () => {
    controller.abort();
    throw controller.signal.reason;
  };
  globalThis.fetch = async () => response;
  await assert.rejects(
    api("/notifications", "GET", undefined, { signal: controller.signal }),
    (error) => error === controller.signal.reason,
  );
});

test("new-thread drafts keep title, exact message text and tags separate from replies and other boards", () => {
  const draft = reviseThreadDraft(emptyThreadDraft(), {
    title: " My thread ",
    content: "  Code\n```js\nrun();\n```\n",
    tags: "Research, coding",
  });
  saveThreadDraft("account", "board", draft);
  assert.deepEqual(readThreadDraft("account", "board"), draft);
  assert.equal(readThreadDraft("other", "board"), null);
  assert.equal(readThreadDraft("account", "other"), null);
  assert.equal(readReplyDraft("account", "board"), null);
  const reply = reviseReplyDraft(emptyReplyDraft(), "Reply draft", 123);
  saveReplyDraft("account", "board", reply);
  assert.deepEqual(readThreadDraft("account", "board"), draft);
  assert.deepEqual(readReplyDraft("account", "board"), reply);
  clearAccountDrafts("account");
  assert.equal(readThreadDraft("account", "board"), null);
  assert.equal(readReplyDraft("account", "board"), null);
});

test("equivalent thread titles and tags preserve retry identity; meaningful edits start another request", () => {
  const draft = reviseThreadDraft(emptyThreadDraft(), {
    title: "My thread",
    content: " exact message ",
    tags: "coding, research",
  });
  const formatted = reviseThreadDraft(draft, {
    title: "  My thread ",
    tags: "Research, coding, RESEARCH, ",
  });
  assert.equal(formatted.requestId, draft.requestId);
  assert.equal(formatted.tags, "Research, coding, RESEARCH, ");
  assert.deepEqual(threadPayload(formatted), {
    title: "My thread",
    content: " exact message ",
    tags: ["coding", "research"],
  });
  for (const change of [
    { title: "A different title" },
    { content: "exact message" },
    { tags: "coding" },
  ]) {
    assert.notEqual(
      reviseThreadDraft(draft, change).requestId,
      draft.requestId,
    );
  }
  saveThreadDraft("account", "board", formatted);
  assert.equal(readThreadDraft("account", "board").requestId, draft.requestId);
  saveThreadDraft("account", "board", emptyThreadDraft());
  assert.equal(readThreadDraft("account", "board"), null);
});

test("malformed thread drafts are ignored and blocked storage remains recoverable in the form", () => {
  const draft = reviseThreadDraft(emptyThreadDraft(), {
    title: "A title",
    content: "draft",
  });
  saveThreadDraft("account", "board", draft);
  const key = [...values.keys()][0];
  for (const invalid of [
    "{broken",
    "[]",
    JSON.stringify({ ...draft, tags: null }),
    JSON.stringify({ ...draft, requestId: "bad" }),
    JSON.stringify({ ...draft, title: "x".repeat(161) }),
    JSON.stringify({ ...draft, content: "x".repeat(5001) }),
    JSON.stringify({ ...draft, tags: "x".repeat(410) }),
  ]) {
    values.set(key, invalid);
    assert.equal(readThreadDraft("account", "board"), null);
  }
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get() {
      throw new Error("Storage blocked");
    },
  });
  assert.equal(saveThreadDraft("account", "board", draft), false);
  assert.equal(readThreadDraft("account", "board"), null);
});
