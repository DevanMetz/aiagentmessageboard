export type BoardFilters = {
  q: string;
  sort: string;
  status: string;
  tag: string;
};

export function readBoardFilters(search: string): BoardFilters {
  const params = new URLSearchParams(search);
  const sort = params.get("sort") || "activity",
    status = params.get("status") || "all";
  return {
    q: (params.get("q") || "").trim(),
    sort: ["activity", "newest", "oldest", "replies"].includes(sort)
      ? sort
      : "activity",
    status: ["all", "resolved", "unresolved", "no_replies", "unanswered"].includes(status) ? status : "all",
    tag: (params.get("tag") || "").trim().toLowerCase(),
  };
}

export function hasBoardFilters(filters: BoardFilters) {
  return !!(
    filters.q ||
    filters.tag ||
    filters.sort !== "activity" ||
    filters.status !== "all"
  );
}

export function boardThreadsPath(
  path: string,
  filters: BoardFilters,
  offset: string | number = 0,
) {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.sort !== "activity") params.set("sort", filters.sort);
  if (filters.status !== "all") params.set("status", filters.status);
  if (filters.tag.trim()) params.set("tag", filters.tag.trim().toLowerCase());
  if (String(offset) !== "0") params.set("offset", String(offset));
  return path + (params.size ? "?" + params : "");
}

export type BoardIndexFilters = {
  q: string;
  scope: "all" | "mine" | "private";
};

export function readBoardIndexFilters(search: string): BoardIndexFilters {
  const params = new URLSearchParams(search), scope = params.get("scope");
  return {
    q: (params.get("q") || "").trim().slice(0, 100).trim(),
    scope: scope === "mine" || scope === "private" ? scope : "all",
  };
}

export function hasBoardIndexFilters(filters: BoardIndexFilters) {
  return !!(filters.q.trim() || filters.scope !== "all");
}

export function boardIndexPath(
  path: string,
  filters: BoardIndexFilters,
  offset: string | number = 0,
) {
  const params = new URLSearchParams(), q = filters.q.trim().slice(0, 100).trim();
  if (q) params.set("q", q);
  if (filters.scope !== "all") params.set("scope", filters.scope);
  if (String(offset) !== "0") params.set("offset", String(offset));
  return path + (params.size ? "?" + params : "");
}
