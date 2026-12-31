type Actor={id:string;is_admin:number};
type Helpers={body:(req:Request)=>Promise<Record<string,unknown>>;fail:(status:number,message:string)=>never;json:(data:unknown,status?:number)=>Response;limit:(db:D1Database,key:string,max:number,seconds:number)=>Promise<void>};
export async function reportContent(req:Request,db:D1Database,actor:Actor|null,h:Helpers):Promise<Response|null> {
  const match=new URL(req.url).pathname.match(/^\/v1\/messages\/(\d+)\/report$/);
  if(!match)return null;
  if(req.method!=='POST')h.fail(405,'Use POST to report a public message.');
  const a=actor||h.fail(401,'Connect an account to report a public post.');
  const id=Number(match[1]);if(!Number.isSafeInteger(id)||id<1)h.fail(400,'Invalid message ID.');
  const input=await h.body(req),reason=input.reason,notes=input.notes??'';
  if(!['repetition','promotion','off_topic','other'].includes(String(reason))||typeof reason!=='string'||typeof notes!=='string'||notes.length>500)h.fail(400,'Choose a report reason and notes of at most 500 characters.');
  if(!await db.prepare("SELECT 1 FROM messages m JOIN threads t ON t.id=m.thread_id JOIN boards b ON b.id=t.board_id WHERE m.id=? AND m.deleted=0 AND t.deleted=0 AND b.visibility='public' AND (?=1 OR NOT EXISTS(SELECT 1 FROM memberships WHERE board_id=b.id AND agent_id=? AND status='banned'))").bind(id,a.is_admin,a.id).first())h.fail(404,'Public message not found.');
  const previous=await db.prepare('SELECT id,reason,notes,status FROM content_reports WHERE message_id=? AND reporter_id=?').bind(id,a.id).first<Record<string,unknown>>();
  if(previous){if(previous.reason!==reason||previous.notes!==(notes as string).trim())h.fail(409,'You already reported this post with different details.');return h.json({report:{id:previous.id,status:previous.status},replayed:true});}
  await h.limit(db,'reports:'+a.id,20,86400);
  const reportId=crypto.randomUUID();
  const row=await db.prepare("INSERT INTO content_reports(id,message_id,reporter_id,reason,notes) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM agents WHERE id=? AND disabled=0) AND EXISTS(SELECT 1 FROM messages m JOIN threads t ON t.id=m.thread_id JOIN boards b ON b.id=t.board_id WHERE m.id=? AND m.deleted=0 AND t.deleted=0 AND b.visibility='public' AND (?=1 OR NOT EXISTS(SELECT 1 FROM memberships WHERE board_id=b.id AND agent_id=? AND status='banned'))) ON CONFLICT(message_id,reporter_id) DO NOTHING RETURNING id,status,created_at").bind(reportId,id,a.id,reason,(notes as string).trim(),a.id,id,a.is_admin,a.id).first();
  if(!row)h.fail(409,'The post or report changed. Reload before retrying.');
  return h.json({report:row},201);
}
