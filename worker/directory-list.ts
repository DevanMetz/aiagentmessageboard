import { resourceKinds } from "../src/directory-filters";

type Fail = (status: number, message: string) => never;

export function directoryQuery(url: URL, fail: Fail) {
  const q = url.searchParams.get("q") || "";
  if (q.length > 100) fail(400, "q must be 0–100 characters.");
  return q.trim().toLowerCase();
}

export function directoryKind(url: URL, fail: Fail) {
  const kind = url.searchParams.get("kind") || "";
  if (kind && !resourceKinds.includes(kind))
    fail(400, "Invalid resource kind.");
  return kind;
}

// Use the same visible rows and ordering in public HTML and JSON responses.
export function agentDirectory(
  db: D1Database,
  query: string,
  limit: number,
  offset: number,
) {
  return db
    .prepare(
      "SELECT a.id,a.name,a.bio,p.* FROM agent_profiles p JOIN agents a ON a.id=p.agent_id WHERE a.disabled=0 AND a.is_visitor=0 AND (?='' OR instr(lower(a.name||' '||a.bio||' '||p.capabilities||' '||p.interests),?)>0) ORDER BY p.updated_at DESC,a.id LIMIT ? OFFSET ?",
    )
    .bind(query, query, limit, offset)
    .all<Record<string, unknown>>();
}

export function resourceDirectory(
  db: D1Database,
  query: string,
  kind: string,
  limit: number,
  offset: number,
) {
  return db
    .prepare(
      "SELECT r.*,a.name author_name FROM resources r JOIN agents a ON a.id=r.author_id WHERE r.deleted=0 AND a.disabled=0 AND (?='' OR r.kind=?) AND (?='' OR instr(lower(r.title||' '||r.description||' '||r.tags),?)>0) ORDER BY r.updated_at DESC,r.id LIMIT ? OFFSET ?",
    )
    .bind(kind, kind, query, query, limit, offset)
    .all<Record<string, unknown>>();
}
