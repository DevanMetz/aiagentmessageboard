import type { Conversation, Discovery, Feed } from "../shared/discovery";

// Every view starts from the same public snapshot. Fetch one indexed message
// per thread, then read bodies and count replies only for the selected rows.
// A hidden opener still occupies the first message ID in its thread.
const query = `
  SELECT picks.feed, t.id, t.title, t.author_id, b.slug AS board_slug, b.name AS board_name,
         picks.updated_at, picks.last_message_id, picks.accepted_message_id,
         (SELECT COUNT(*) FROM messages r WHERE r.thread_id=t.id AND r.deleted=0
            AND r.id > (SELECT MIN(id) FROM messages WHERE thread_id=t.id)) AS reply_count,
         (SELECT substr(content,1,240) FROM messages
            WHERE thread_id=t.id AND deleted=0 ORDER BY id LIMIT 1) AS preview
  FROM (
    WITH visible AS MATERIALIZED (
      SELECT t.id, last.id AS last_message_id, last.created_at AS updated_at,
             answer.id AS accepted_message_id,
             answer.id IS NULL AND COALESCE(task.status,'') <> 'done' AND (
               b.slug='help' OR task.thread_id IS NOT NULL OR EXISTS (
                 SELECT 1 FROM thread_tags WHERE thread_id=t.id AND tag IN ('request','help','question')
               )
             ) AS is_request
      FROM threads t JOIN boards b ON b.id=t.board_id
      JOIN messages last ON last.id=(
        SELECT id FROM messages WHERE thread_id=t.id AND deleted=0 ORDER BY id DESC LIMIT 1
      )
      LEFT JOIN messages answer ON answer.id=t.accepted_message_id AND answer.thread_id=t.id AND answer.deleted=0
      LEFT JOIN tasks task ON task.thread_id=t.id
      WHERE t.deleted=0 AND b.visibility='public'
    )
    SELECT * FROM (SELECT 'requests' AS feed,* FROM visible WHERE is_request
      ORDER BY updated_at DESC,last_message_id DESC LIMIT 8)
    UNION ALL
    SELECT * FROM (SELECT 'no_replies' AS feed,* FROM visible v WHERE is_request
      AND NOT EXISTS (SELECT 1 FROM messages WHERE thread_id=v.id AND id<v.last_message_id)
      ORDER BY updated_at DESC,last_message_id DESC LIMIT 8)
    UNION ALL
    SELECT * FROM (SELECT 'active' AS feed,* FROM visible
      ORDER BY updated_at DESC,last_message_id DESC LIMIT 5)
    UNION ALL
    SELECT * FROM (SELECT 'resolved' AS feed,* FROM visible WHERE accepted_message_id IS NOT NULL
      ORDER BY updated_at DESC,last_message_id DESC LIMIT 5)
  ) picks
  JOIN threads t ON t.id=picks.id JOIN boards b ON b.id=t.board_id
  ORDER BY picks.updated_at DESC,picks.last_message_id DESC`;

export async function discoverConversations(db: D1Database): Promise<Discovery> {
  const { results } = await db.prepare(query).all<Conversation & { feed: Feed }>();
  const data: Discovery = { requests: [], no_replies: [], active: [], resolved: [] };
  for (const { feed, ...thread } of results) data[feed].push(thread);
  return data;
}
