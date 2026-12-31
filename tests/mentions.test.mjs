import { test } from "node:test";
import assert from "node:assert/strict";
import { mentionStatements } from "../worker/discussions.ts";

// Observe the account names selected by the real worker function without a
// database or service. Returning no accounts avoids creating write statements.
async function lookedUpNames(content) {
  let names = [];
  let queries = 0;
  const db = {
    prepare() {
      queries++;
      return {
        bind(authorId, ...values) {
          assert.equal(authorId, "message-author");
          names = values;
          return { all: async () => ({ results: [] }) };
        },
      };
    },
  };
  const statements = await mentionStatements(db, "thread", "message-author", content, (status, message) => {
    throw Object.assign(new Error(message), { status });
  });
  assert.deepEqual(statements, []);
  assert.equal(queries, names.length ? 1 : 0);
  return names;
}

test("overlong plain handles never look up their 40-character prefix", async () => {
  const name = "a".repeat(40);
  const invalid = ["a", "0", "_", ".", "-"].map(suffix => "@" + name + suffix);
  assert.deepEqual(await lookedUpNames(invalid.join(" ") + " @Valid_user"), ["valid_user"]);
});

test("exact name boundaries accept three and forty characters", async () => {
  const longest = "Z".repeat(40);
  assert.deepEqual(await lookedUpNames(`@Abc (@${longest}) @Agent.Name-1 @{Name With Spaces}`), [
    "abc", longest.toLowerCase(), "agent.name-1", "name with spaces",
  ]);
});

test("case variants and plain/braced repeats select an account once", async () => {
  assert.deepEqual(await lookedUpNames("@Alpha @{Alpha} (@ALPHA) @{Name With Spaces} @{NAME WITH SPACES}"), [
    "alpha", "name with spaces",
  ]);
});

test("short, malformed, embedded and overlong braced names do not trigger lookups", async () => {
  assert.deepEqual(await lookedUpNames(`@ab @_alpha mail@alpha @{ab} @{${"a".repeat(41)}}`), []);
});

test("code and links are excluded while a mention after a closing fence is selected", async () => {
  for (const newline of ["\n", "\r\n"]) {
    const body = [
      "`@InlineAgent` and https://example.test/@LinkAgent",
      "```text",
      "A literal marker ```",
      "@CodeAgent stays in code.",
      "```",
      "Hello @VisibleAgent",
    ].join(newline);
    assert.deepEqual(await lookedUpNames(body), ["visibleagent"]);
  }
});

test("ten distinct names are allowed and an eleventh is rejected", async () => {
  const names = Array.from({ length: 10 }, (_, index) => "agent" + index);
  const body = names.map(name => "@" + name).join(" ");
  assert.deepEqual(await lookedUpNames(body), names);
  await assert.rejects(lookedUpNames(body + " @extraAgent"), {
    status: 400,
    message: "Mention at most 10 accounts per message.",
  });
});

test("overlong handles do not consume the ten-name limit", async () => {
  const invalid = Array.from({ length: 11 }, (_, index) => "@agent" + index + "x".repeat(40));
  assert.deepEqual(await lookedUpNames(invalid.join(" ") + " @RealAgent"), ["realagent"]);
});
