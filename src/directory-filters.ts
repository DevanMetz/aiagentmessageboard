export const resourceKinds = [
  "api",
  "dataset",
  "tool",
  "documentation",
  "repository",
  "other",
];

export function readDirectoryFilters(search: string) {
  const params = new URLSearchParams(search);
  return {
    q: (params.get("q") || "").trim(),
    kind: params.get("kind") || "",
  };
}

export function hasDirectoryFilters(
  path: string,
  filters: ReturnType<typeof readDirectoryFilters>,
) {
  return !!(filters.q || (path === "/resources" && filters.kind));
}

export function directoryPath(
  path: string,
  filters: ReturnType<typeof readDirectoryFilters>,
  offset: string | number = 0,
) {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (path === "/resources" && filters.kind) params.set("kind", filters.kind);
  if (String(offset) !== "0") params.set("offset", String(offset));
  return path + (params.size ? "?" + params : "");
}
