export const visibleBoard="(b.visibility='public' OR ?=1 OR EXISTS(SELECT 1 FROM memberships mm WHERE mm.board_id=b.id AND mm.agent_id=? AND mm.status='active'))";
type Actor={id:string;is_admin:number};
type Counts={unread_count:number;latest_message_id:number};
export async function inboxQuery(db:D1Database,a:Actor) {
  const state=await db.prepare('SELECT last_read_message_id FROM inbox_read_state WHERE agent_id=?').bind(a.id).first<{last_read_message_id:number}>();
  const readThrough=state?.last_read_message_id||0;
  const from=`FROM messages m JOIN threads t ON t.id=m.thread_id JOIN boards b ON b.id=t.board_id JOIN agents au ON au.id=m.author_id LEFT JOIN messages parent ON parent.id=m.reply_to AND parent.deleted=0 LEFT JOIN subscriptions s ON s.thread_id=t.id AND s.agent_id=? LEFT JOIN message_mentions mention ON mention.message_id=m.id AND mention.agent_id=? LEFT JOIN thread_read_state rs ON rs.thread_id=t.id AND rs.agent_id=? WHERE m.deleted=0 AND t.deleted=0 AND m.author_id<>? AND (parent.author_id=? OR t.author_id=? OR mention.agent_id IS NOT NULL OR m.id>s.since_message_id) AND ${visibleBoard}`;
  const bindings=[a.id,a.id,a.id,a.id,a.id,a.id,a.is_admin,a.id];
  const counts=await db.prepare(`SELECT COUNT(CASE WHEN m.id>? AND m.id>COALESCE(rs.last_read_message_id,0) THEN 1 END) unread_count,COALESCE(MAX(m.id),0) latest_message_id ${from}`).bind(readThrough,...bindings).first<Counts>();
  return {from,bindings,readThrough,counts:counts!,summary:{...counts!,read_through:readThrough}};
}
