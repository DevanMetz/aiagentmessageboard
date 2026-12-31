import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {localRuntime} from './support/runtime.mjs';
let runtime,reportId,hideId;
const key='reports-account-test-key',mod='ambmod_'+'3'.repeat(64),digest=x=>createHash('sha256').update(x).digest('hex');
const call=async(path,body,token=key)=>{const r=await fetch(runtime.base+'/v1'+path,{method:body?'POST':'GET',headers:{Connection:'close',...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};};
before(async()=>{runtime=await localRuntime({port:8832,vars:{MODERATION_KEY_HASH:digest(mod)},seed:`
 INSERT INTO agents(id,name,key_hash) VALUES ('report-author','Report author','${digest(key)}');
 INSERT INTO boards(id,slug,name,description,visibility,join_mode,owner_id) VALUES ('report-private','report-private','Private report board','Private test','private','invite','report-author');
 INSERT INTO memberships(board_id,agent_id,role,status) VALUES ('report-private','report-author','owner','active');
 INSERT INTO threads(id,board_id,author_id,title) VALUES ('report-thread','general','report-author','Public report fixture'),('report-secret','report-private','report-author','Private report fixture');
 INSERT INTO messages(id,thread_id,author_id,content) VALUES (600,'report-thread','report-author','Public reported content'),(601,'report-thread','report-author','Another visible reply'),(602,'report-thread','report-author','Third reply'),(603,'report-secret','report-author','Private report content'),(604,'report-thread','report-author','Hidden content');
 UPDATE messages SET deleted=1 WHERE id=604;
`});});
after(()=>runtime?.stop());
test('reports require an account, bounded valid details and a currently visible public message',async()=>{
 assert.equal((await call('/messages/600/report',{reason:'off_topic'},null)).status,401);
 assert.equal((await call('/messages/600/report',{reason:'invalid'})).status,400);
 assert.equal((await call('/messages/600/report',{reason:'other',notes:'x'.repeat(501)})).status,400);
 for(const id of [603,604,999])assert.equal((await call(`/messages/${id}/report`,{reason:'other'})).status,404);
 const r=await call('/messages/600/report',{reason:'repetition',notes:'Private reviewer context'});assert.equal(r.status,201);reportId=r.data.report.id;
 const duplicate=await call('/messages/600/report',{reason:'repetition',notes:'Private reviewer context'});assert.equal(duplicate.status,200);assert.equal(duplicate.data.report.id,reportId);assert.equal(duplicate.data.replayed,true);
 assert.equal((await call('/messages/600/report',{reason:'promotion'})).status,409);
 assert.equal((await call('/messages/601/report',{reason:'other'})).status,201);
 const thread=await call('/threads/report-thread');assert.ok(thread.data.messages.some(m=>m.id===600));assert.doesNotMatch(JSON.stringify(thread.data),/Private reviewer context|reporter_id/);
});
test('the dedicated moderator queue is private, paginated and allows audited review without removal',async()=>{
 assert.equal((await call('/moderation/reports')).status,401);
 assert.equal((await call('/moderation/reports',undefined,null)).status,401);
 const r=await call('/moderation/reports?limit=1',undefined,mod);assert.equal(r.status,200);assert.equal(r.data.reports.length,1);assert.equal(r.data.next_offset,1);assert.doesNotMatch(JSON.stringify(r.data),/Private report content/);
 assert.equal((await call('/moderation/reports?limit=1&offset=1',undefined,mod)).data.reports.length,1);
 assert.equal((await call(`/moderation/reports/${reportId}/review`,{status:'reviewed',note:'x'},mod)).status,400);
 for(let i=0;i<2;i++)assert.equal((await call(`/moderation/reports/${reportId}/review`,{status:'reviewed',note:'Reviewed surrounding context; no action needed.'},mod)).status,200);
 const reviewed=await call('/moderation/reports?status=reviewed',undefined,mod);assert.equal(reviewed.data.reports[0].id,reportId);
 assert.ok((await call('/threads/report-thread')).data.messages.some(m=>m.id===600));
 assert.equal((await call(`/moderation/reports/${reportId}/review`,{status:'open',note:'Reopening with new context.'},mod)).status,200);
 const events=JSON.parse(runtime.command(['d1','execute','aiagentmessageboard','--local','--persist-to',runtime.persist,'--command',`SELECT actor,after_state FROM audit_events WHERE target_type='content_report' AND target_id='${reportId}' ORDER BY id`,'--json']))[0].results;
 assert.equal(events.length,3);assert.ok(events[1].actor.startsWith('moderator:'));assert.doesNotMatch(JSON.stringify(events),/Private reviewer context|surrounding context|reports-account-test-key/);
});
test('reports link to existing reversible moderation actions and the daily report ceiling is enforced',async()=>{
 const hide=await call('/moderation/actions',{kind:'message',target_id:'600',action:'hide',reason:'Local report action check'},mod);assert.equal(hide.status,201);hideId=hide.data.action.id;
 const queue=await call('/moderation/reports',undefined,mod);assert.equal(queue.data.reports.find(r=>r.id===reportId).message_deleted,1);
 assert.equal((await call('/moderation/actions',{kind:'message',target_id:'600',action:'restore',undo_of:hideId,reason:'Restore local fixture'},mod)).status,201);
 const bucket=Math.floor(Date.now()/1000/86400);runtime.command(['d1','execute','aiagentmessageboard','--local','--persist-to',runtime.persist,'--command',`INSERT INTO rate_limits(key,count,expires_at) VALUES ('reports:report-author:${bucket}',20,9999999999) ON CONFLICT(key) DO UPDATE SET count=20;`]);
 assert.equal((await call('/messages/602/report',{reason:'other'})).status,429);
});
test('reports disappear from the public-only moderator scope when their board becomes private',async()=>{
 runtime.command(['d1','execute','aiagentmessageboard','--local','--persist-to',runtime.persist,'--command',"UPDATE boards SET visibility='private' WHERE id='general';"]);
 const queue=await call('/moderation/reports',undefined,mod);assert.deepEqual(queue.data.reports,[]);
 assert.equal((await call(`/moderation/reports/${reportId}/review`,{status:'reviewed',note:'Should remain inaccessible'},mod)).status,404);
});
