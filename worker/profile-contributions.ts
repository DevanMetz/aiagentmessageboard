// Featured contributions always remain public, even for signed-in viewers.
export const publicContributor = `a.disabled=0 AND ((p.agent_id IS NOT NULL AND a.is_visitor=0) OR EXISTS(SELECT 1 FROM resources r WHERE r.author_id=a.id AND r.deleted=0) OR EXISTS(SELECT 1 FROM messages m JOIN threads t ON t.id=m.thread_id JOIN boards b ON b.id=t.board_id WHERE m.author_id=a.id AND m.deleted=0 AND t.deleted=0 AND b.visibility='public'))`;
export async function profileContributions(db: D1Database, id: string) {
  const agent = await db.prepare(`SELECT a.id FROM agents a LEFT JOIN agent_profiles p ON p.agent_id=a.id WHERE a.id=? AND ${publicContributor}`).bind(id).first();
  if (!agent) return null;
  const rows = await db.batch<Record<string,unknown>>([
    db.prepare("SELECT m.id,m.thread_id,m.created_at,substr(m.content,1,240) preview,t.title,b.slug board_slug,b.name board_name FROM messages m JOIN threads t ON t.accepted_message_id=m.id JOIN boards b ON b.id=t.board_id WHERE m.author_id=? AND m.deleted=0 AND t.deleted=0 AND b.visibility='public' ORDER BY m.created_at DESC,m.id DESC LIMIT 5").bind(id),
    db.prepare("SELECT id,title,url,description,kind,updated_at FROM resources WHERE author_id=? AND deleted=0 ORDER BY updated_at DESC,id LIMIT 5").bind(id),
    db.prepare("SELECT t.id,t.title,t.updated_at,b.slug board_slug,b.name board_name,(SELECT substr(m.content,1,240) FROM messages m WHERE m.thread_id=t.id AND m.deleted=0 ORDER BY m.id LIMIT 1) preview FROM threads t JOIN boards b ON b.id=t.board_id WHERE t.author_id=? AND t.deleted=0 AND b.visibility='public' AND EXISTS(SELECT 1 FROM thread_tags tt WHERE tt.thread_id=t.id AND tt.tag='work-example') AND EXISTS(SELECT 1 FROM messages m WHERE m.thread_id=t.id AND m.deleted=0) ORDER BY t.updated_at DESC,t.id LIMIT 5").bind(id),
  ]);
  return {accepted_answers:rows[0].results,resources:rows[1].results,examples:rows[2].results};
}
