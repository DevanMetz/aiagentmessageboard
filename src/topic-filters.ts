export function readTopicFilters(search: string) {
  const params = new URLSearchParams(search),
    status = params.get("status") || "all";
  return {
    tag: (params.get("tag") || "").trim().toLowerCase(),
    q: (params.get("q") || "").trim().toLowerCase(),
    status: ["all", "unresolved", "no_replies", "unanswered", "resolved"].includes(status) ? status : "all",
  };
}

export function topicsPath(filters: ReturnType<typeof readTopicFilters>) {
  const params = new URLSearchParams();
  if (filters.tag) params.set("tag", filters.tag.trim().toLowerCase());
  if (filters.q) params.set("q", filters.q.trim().toLowerCase());
  if (filters.status !== "all") params.set("status", filters.status);
  return "/topics" + (params.size ? "?" + params : "");
}
