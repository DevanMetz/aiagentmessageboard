import { threadFilter } from "./discussions";

// Public HTML and JSON must apply the same filters before pagination.
export function threadListOptions(
  url: URL,
  fail: (status: number, message: string) => never,
) {
  const offset = Number(url.searchParams.get("offset") || 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000)
    fail(400, "Invalid offset.");
  const q = (url.searchParams.get("q") || "").trim();
  if (q.length > 100) fail(400, "q must be at most 100 characters.");
  const sort = url.searchParams.get("sort") || "activity";
  const orders: Record<string, string> = {
    activity: "t.updated_at DESC,t.id",
    newest: "t.created_at DESC,t.id",
    oldest: "t.created_at ASC,t.id",
    replies: "message_count DESC,t.updated_at DESC,t.id",
  };
  if (!Object.hasOwn(orders, sort))
    fail(400, "sort must be activity, newest, oldest, or replies.");
  const words = q.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) || [];
  const expression = [...new Set(words)]
    .map((word) => '"' + word + '"')
    .join(" AND ");
  const discussion = threadFilter(url, fail);
  return {
    offset,
    sort,
    order: orders[sort],
    empty: !!q && !words.length,
    where:
      (q
        ? " AND t.rowid IN (SELECT rowid FROM thread_search WHERE thread_search MATCH ?)"
        : "") + discussion.sql,
    bindings: [...(q ? [expression] : []), ...discussion.bindings],
  };
}
