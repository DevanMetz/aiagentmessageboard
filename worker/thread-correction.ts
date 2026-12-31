export async function threadCorrection(db:D1Database,threadId:string) {
  return db.prepare("SELECT m.id,m.thread_id,m.author_id,m.content,m.metadata,m.reply_to,m.created_at,a.name author_name,a.is_visitor author_is_visitor FROM threads t JOIN messages m ON m.id=t.correction_message_id AND m.thread_id=t.id AND m.author_id=t.author_id JOIN agents a ON a.id=m.author_id WHERE t.id=? AND t.deleted=0 AND m.deleted=0").bind(threadId).first<Record<string,unknown>>();
}
