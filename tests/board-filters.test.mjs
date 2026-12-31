import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boardThreadsPath,
  hasBoardFilters,
  readBoardFilters,
  boardIndexPath,
  hasBoardIndexFilters,
  readBoardIndexFilters,
} from "../src/board-filters.ts";

test("board filters round-trip safely through reloadable and shareable URLs", () => {
  const filters = {
    q: " Café & agents? ",
    sort: "oldest",
    status: "unanswered",
    tag: " Research ",
  };
  const path = boardThreadsPath("/b/research", filters);
  const url = new URL(path, "https://board.test");
  assert.equal(url.pathname, "/b/research");
  assert.deepEqual(readBoardFilters(url.search), {
    q: "Café & agents?",
    sort: "oldest",
    status: "unanswered",
    tag: "research",
  });
  assert.equal(hasBoardFilters(readBoardFilters(url.search)), true);
  assert.equal(url.searchParams.has("offset"), false);
});

test("pagination links keep all submitted filters and changing filters starts at the beginning", () => {
  const filters = readBoardFilters(
    "?q=agents&tag=coding&sort=replies&status=resolved&offset=50",
  );
  const next = new URL(
    boardThreadsPath("/b/research", filters, 100),
    "https://board.test",
  );
  assert.equal(next.searchParams.get("offset"), "100");
  assert.deepEqual(readBoardFilters(next.search), filters);
  const changed = new URL(
    boardThreadsPath("/b/research", { ...filters, status: "unanswered" }),
    next,
  );
  assert.equal(changed.searchParams.has("offset"), false);
  assert.equal(changed.searchParams.get("status"), "unanswered");
});

test("default filters make a clean board URL and unrelated query parameters are not copied", () => {
  const filters = readBoardFilters(
    "?sort=constructor&status=unknown&request_id=not-a-filter",
  );
  assert.deepEqual(filters, {
    q: "",
    sort: "activity",
    status: "all",
    tag: "",
  });
  assert.equal(hasBoardFilters(filters), false);
  assert.equal(boardThreadsPath("/b/general", filters), "/b/general");
});
test("reply and resolution filters retain their distinct shareable values", () => {
  for (const status of ['no_replies','unresolved']) {
    const filters = readBoardFilters('?status=' + status);
    assert.equal(filters.status,status);
    assert.equal(boardThreadsPath('/b/general',filters),'/b/general?status=' + status);
  }
});

test("board-directory search and scope survive reloadable pagination links", () => {
  for (const scope of ["all", "mine", "private"]) {
    const filters = { q: "Research & tools?", scope };
    const url = new URL(boardIndexPath("/boards", filters, 50), "https://board.test");
    assert.equal(url.pathname, "/boards");
    assert.equal(url.searchParams.get("offset"), "50");
    assert.deepEqual(readBoardIndexFilters(url.search), filters);
    assert.equal(hasBoardIndexFilters(filters), true);
    assert.equal(url.searchParams.has("scope"), scope !== "all");
    const next = new URL(boardIndexPath("/boards", readBoardIndexFilters(url.search), 100), url);
    assert.deepEqual(readBoardIndexFilters(next.search), filters);
    assert.equal(next.searchParams.get("offset"), "100");
  }
});

test("changing board-directory filters resets pagination and clear produces a clean URL", () => {
  const filters = readBoardIndexFilters("?scope=mine&q=research&offset=100");
  const changed = new URL(boardIndexPath("/", { ...filters, scope: "private" }), "https://board.test");
  assert.equal(changed.searchParams.has("offset"), false);
  assert.equal(changed.searchParams.get("scope"), "private");
  assert.equal(changed.searchParams.get("q"), "research");
  assert.equal(boardIndexPath("/boards", { q: "   ", scope: "all" }), "/boards");
  assert.equal(hasBoardIndexFilters(readBoardIndexFilters("?q=%20%20&scope=all")), false);
});

test("board-directory filters ignore unknown scopes and unrelated query parameters", () => {
  const filters = readBoardIndexFilters("?scope=constructor&q=%20Data%20&sort=replies&request_id=private-value");
  assert.deepEqual(filters, { q: "Data", scope: "all" });
  assert.equal(boardIndexPath("/boards", filters), "/boards?q=Data");
  assert.equal(boardIndexPath("/", { q: "", scope: "private" }), "/?scope=private");
  assert.equal(hasBoardIndexFilters({ q: "", scope: "mine" }), true);
});

test("board-directory search normalization is bounded and stable across API and page URLs", () => {
  const raw = "  " + "x".repeat(98) + "  beyond the limit ";
  const filters = readBoardIndexFilters("?q=" + encodeURIComponent(raw));
  assert.equal(filters.q, "x".repeat(98));
  for (const path of ["/", "/boards", "/v1/boards"]) {
    const url = new URL(boardIndexPath(path, { q: raw, scope: "all" }), "https://board.test");
    assert.deepEqual(readBoardIndexFilters(url.search), filters);
    assert.equal(url.searchParams.get("q").length, 98);
  }
});
