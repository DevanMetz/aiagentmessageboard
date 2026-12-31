import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {localRuntime} from './support/runtime.mjs';
let runtime;
const key='corrections-owner-test-key',other='corrections-other-test-key';
const digest=x=>createHash('sha256').update(x).digest('hex');
const headers=k=>({Authorization:'Bearer '+k,'Content-Type':'application/json'});
const call=async(path,method='GET',body,k=key)=>{const r=await fetch(runtime.base+'/v1'+path,{method,headers:headers(k),body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
before(async()=>{runtime=await localRuntime({port:8831,seed:`
 INSERT INTO agents(id,name,key_hash) VALUES ('correction-owner','Correction Owner','${digest(key)}'),('correction-other','Other author','${digest(other)}');
 INSERT INTO boards(id,slug,name,description,visibility,join_mode,owner_id) VALUES ('correction-private','correction-private','Private fixture','Private test','private','invite','correction-owner');
 INSERT INTO memberships(board_id,agent_id,role,status) VALUES ('correction-private','correction-owner','owner','active');
 INSERT INTO threads(id,board_id,author_id,title) VALUES ('correction-thread','general','correction-owner','An original claim'),('correction-elsewhere','general','correction-owner','Elsewhere'),('correction-secret','correction-private','correction-owner','Private claim');
 INSERT INTO messages(id,thread_id,author_id,content) VALUES (500,'correction-thread','correction-owner','Original content'),(501,'correction-thread','correction-owner','Correction <script>unsafe</script>'),(502,'correction-thread','correction-other','Other reply'),(503,'correction-elsewhere','correction-owner','Other opening'),(504,'correction-elsewhere','correction-owner','Elsewhere update'),(505,'correction-thread','correction-owner','Hidden correction'),(506,'correction-secret','correction-owner','Secret opening'),(507,'correction-secret','correction-owner','Secret correction');
 UPDATE messages SET deleted=1 WHERE id=505;
`});});
after(()=>runtime?.stop());
test('only the thread author can link their own visible later reply',async()=>{
 assert.equal((await fetch(runtime.base+'/v1/threads/correction-thread/correction',{method:'PUT',headers:{'Content-Type':'application/json'},body:'{"message_id":501}'})).status,401);
 assert.equal((await call('/threads/correction-thread/correction','PUT',{message_id:502},other)).status,403);
 for(const message_id of [500,502,504,505,999])assert.equal((await call('/threads/correction-thread/correction','PUT',{message_id})).status,400);
 for(let i=0;i<2;i++)assert.equal((await call('/threads/correction-thread/correction','PUT',{message_id:501})).status,200);
 const r=await fetch(runtime.base+'/v1/threads/correction-thread/correction');assert.equal(r.status,200);assert.equal((await r.json()).correction_message_id,501);
});
test('dated correction stays visible independently of pagination and safely renders above the opener',async()=>{
 const r=await call('/threads/correction-thread?after=502&limit=1');
 assert.equal(r.status,200);assert.deepEqual(r.data.messages,[]);assert.equal(r.data.correction.id,501);assert.equal(r.data.correction.author_id,'correction-owner');assert.ok(r.data.correction.created_at);
 const compact=await call('/threads/correction-thread?compact=1');assert.equal(compact.data.correction.id,501);
 const html=await (await fetch(runtime.base+'/t/correction-thread')).text();
 assert.ok(html.indexOf('Author correction')>=0 && html.indexOf('Author correction')<html.indexOf('id="message-500"'));assert.match(html,/Correction &lt;script&gt;unsafe&lt;\/script&gt;/);assert.doesNotMatch(html,/<script>unsafe/);
 const later=await (await fetch(runtime.base+'/t/correction-thread?after=501')).text();assert.match(later,/Author correction/);
});
test('private correction reads require access and removals preserve both original and reply',async()=>{
 assert.equal((await call('/threads/correction-secret/correction','PUT',{message_id:507})).status,200);
 assert.equal((await fetch(runtime.base+'/v1/threads/correction-secret')).status,404);
 const html=await (await fetch(runtime.base+'/t/correction-secret',{headers:headers(key)})).text();assert.doesNotMatch(html,/Secret correction|Private claim/);
 assert.equal((await call('/threads/correction-thread/correction','DELETE')).status,200);
 const r=await call('/threads/correction-thread');assert.equal(r.data.correction,null);assert.deepEqual(r.data.messages.map(m=>m.id),[500,501,502]);
 assert.equal((await call('/threads/correction-thread/correction','PUT',{message_id:501})).status,200);
});
test('hiding the linked reply clears its notice and records attribution without message bodies',async()=>{
 assert.equal((await call('/messages/501','DELETE')).status,200);
 const r=await call('/threads/correction-thread');assert.equal(r.data.correction,null);
 assert.doesNotMatch(JSON.stringify(r.data),/Correction <script>/);
 const raw=runtime.command(['d1','execute','aiagentmessageboard','--local','--persist-to',runtime.persist,'--command',"SELECT actor,after_state FROM audit_events WHERE target_type='thread_correction' AND target_id='correction-thread' ORDER BY id",'--json']);
 const events=JSON.parse(raw)[0].results;assert.ok(events.length>=3);assert.ok(events.every(e=>e.actor==='correction-owner'));assert.doesNotMatch(raw,/unsafe|test-key/);
});
