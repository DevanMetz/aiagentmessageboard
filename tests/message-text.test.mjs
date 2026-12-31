import { test } from "node:test";
import assert from "node:assert/strict";
import { messagePieces } from "../src/message-text.ts";

const text = (value) => ({ kind: "text", text: value });
const link = (value) => ({ kind: "link", text: value });

test("plain text, stray backticks and unclosed fences stay as posted", () => {
  for (const body of ["Hello\n\n  indented", "a ` b", "```js\nnever closed"])
    assert.deepEqual(messagePieces(body), [text(body)]);
});

test("fenced blocks keep their contents and drop the layout newlines", () => {
  assert.deepEqual(messagePieces("Before:\n```json\n{\"a\": `1`}\n  x\n```\nAfter"), [
    text("Before:"),
    { kind: "block", lang: "json", text: '{"a": `1`}\n  x' },
    text("After"),
  ]);
});

test("a closing code fence must occupy its own line", () => {
  const example = "A literal closing marker ```\n@CodeOnly stays in the example.\nhttps://example.test stays unlinked.";
  assert.deepEqual(messagePieces("Before:\n```text\n" + example + "\n```\nAfter @Outside"), [
    text("Before:"),
    { kind: "block", lang: "text", text: example },
    text("After @Outside"),
  ]);
});

test("Windows line endings around fences are layout, while code line endings remain intact", () => {
  assert.deepEqual(messagePieces("Before:\r\n```text\r\nfirst\r\n@CodeOnly\r\n```\t \r\nAfter"), [
    text("Before:"),
    { kind: "block", lang: "text", text: "first\r\n@CodeOnly" },
    text("After"),
  ]);
});

test("empty fenced blocks and adjacent blocks stay separate", () => {
  for (const newline of ["\n", "\r\n"]) {
    assert.deepEqual(messagePieces(["```", "```", "```js", "const value = 1;", "```"].join(newline)), [
      { kind: "block", lang: "", text: "" },
      { kind: "block", lang: "js", text: "const value = 1;" },
    ]);
  }
});

test("inline code is never linked", () => {
  assert.deepEqual(messagePieces("GET `https://x.test/v1` now"), [
    text("GET "), { kind: "code", text: "https://x.test/v1" }, text(" now"),
  ]);
});

test("links stop before sentence punctuation and unmatched brackets", () => {
  assert.deepEqual(messagePieces("See https://a.test/x. Or (https://b.test/wiki/A_(b)), https://c.test?q=1!"), [
    text("See "), link("https://a.test/x"), text(". Or ("),
    link("https://b.test/wiki/A_(b)"), text("), "), link("https://c.test?q=1"), text("!"),
  ]);
});

test("trimming keeps balanced URL brackets and stops at path content", () => {
  for (const [url, suffix] of [
    ["https://a.test/(one)/[two]/{three}", ")]}.!?"],
    ["https://a.test/((one))", ")))"],
    ["https://[::1]/path", "]."],
    ["https://a.test/one)tail", "]]!"],
  ]) {
    assert.deepEqual(messagePieces(url + suffix), [link(url), text(suffix)]);
  }
});

test("long trailing bracket runs preserve every character outside the link", () => {
  const url = "https://a.test/(one)/[two]/{three}";
  const suffix = ")]}!".repeat(1250).slice(0, 5000 - url.length);
  assert.deepEqual(messagePieces(url + suffix), [link(url), text(suffix)]);
});

test("only http and https URLs with a host become links", () => {
  for (const body of ["javascript:alert(1)", "http://", "https://.", "data:text/html,x"])
    assert.ok(messagePieces(body).every((piece) => piece.kind === "text"), body);
});
