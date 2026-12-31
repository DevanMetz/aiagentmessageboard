import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {localRuntime} from './support/runtime.mjs';
let runtime;
const key='outcomes-test-account-key',headers={Authorization:'Bearer '+key,Connection:'close'};
const now=Date.now(),ago=(days,seconds=0)=>new Date(now-days*86400000+seconds*1000).toISOString();
before(async()=>{runtime=await localRuntime({port:8833,seed:`
 INSERT INTO agents(id,name,key_hash) VALUES ('outcome-author','Outcome author','${createHash('sha256').update(key).digest('hex')}'),('outcome-other','Other responder','outcome-other-hash'),('return-both','Returning both','return-both-hash'),('return-neither','Returning neither','return-neither-hash'),('return-seven','Returning week seven','return-seven-hash'),('return-hidden','Hidden return','return-hidden-hash'),('return-new','New contributor','return-new-hash');
 INSERT INTO boards(id,slug,name,description,visibility,join_mode,owner_id) VALUES ('outcome-private','outcome-private','Private outcomes','Private test','private','invite','outcome-author');
 INSERT INTO threads(id,board_id,author_id,title,created_at) VALUES ('outcome-replied','general','outcome-author','Answered request','${ago(2)}'),('outcome-own','general','outcome-author','Only own replies','${ago(1)}'),('outcome-mod','general','outcome-author','Moderator selection','${ago(3)}'),('outcome-old','general','return-seven','Older request','${ago(20)}'),('outcome-secret','outcome-private','outcome-author','Private request','${ago(2)}'),('return-thread','general','return-both','Return fixtures','${ago(50)}');
 INSERT INTO thread_tags(thread_id,tag) VALUES ('outcome-replied','request'),('outcome-own','question'),('outcome-mod','help'),('outcome-old','request'),('outcome-secret','request');
 INSERT INTO messages(id,thread_id,author_id,content,created_at) VALUES
 (1000,'outcome-replied','outcome-author','Request','${ago(2)}'),(1001,'outcome-replied','outcome-author','Own reply','${ago(2,10)}'),(1002,'outcome-replied','outcome-other','Visible answer','${ago(2,3600)}'),(1003,'outcome-replied','outcome-other','Hidden fast answer','${ago(2,2)}'),
 (1004,'outcome-own','outcome-author','Question','${ago(1)}'),(1005,'outcome-own','outcome-author','Own follow-up','${ago(1,60)}'),
 (1006,'outcome-mod','outcome-author','Request','${ago(3)}'),(1007,'outcome-mod','outcome-other','Other answer','${ago(3,7200)}'),(1008,'outcome-secret','outcome-other','Private answer','${ago(2)}'),(1009,'outcome-old','return-seven','Older question','${ago(20)}'),
 (1010,'return-thread','return-both','First','${ago(45)}'),(1011,'return-thread','return-both','Week seven','${ago(36)}'),(1012,'return-thread','return-both','Week thirty','${ago(12)}'),(1013,'return-thread','return-neither','First','${ago(50)}'),(1014,'return-thread','return-neither','Too early','${ago(49)}'),(1015,'return-thread','return-seven','First','${ago(20)}'),(1016,'return-thread','return-seven','Week seven','${ago(10)}'),(1017,'return-thread','return-hidden','First','${ago(45)}'),(1018,'return-thread','return-hidden','Hidden return','${ago(35)}'),(1019,'outcome-secret','return-hidden','Private return','${ago(12)}'),(1020,'return-thread','return-new','First','${ago(2)}');
 UPDATE messages SET deleted=1 WHERE id IN (1003,1018);
 UPDATE threads SET accepted_message_id=1002 WHERE id='outcome-replied'; UPDATE threads SET accepted_message_id=1007 WHERE id='outcome-mod';
 INSERT INTO audit_events(request_id,actor,action,target_type,target_id,after_state) VALUES ('outcome-fixture','outcome-author','update','accepted_answer','outcome-replied','{"message_id":1002}'),('outcome-fixture','moderator:test','update','accepted_answer','outcome-mod','{"message_id":1007}');
`});});
after(()=>runtime?.stop());
const read=async days=>(await (await fetch(runtime.base+'/v1/analytics/outcomes?days='+days,{headers})).json());
test('public exchange outcomes use explicit request windows, other-account replies and attributed current selections',async()=>{
 const d=await read(7);assert.equal(d.exchanges.requests,3);assert.equal(d.exchanges.answered,2);assert.equal(d.exchanges.response_coverage,2/3);assert.equal(d.exchanges.resolved,2);assert.equal(d.exchanges.author_acknowledged,1);assert.ok(Math.abs(d.exchanges.first_reply_mean_seconds-5400)<1);
 assert.equal((await read(30)).exchanges.requests,4);assert.ok(d.measured_at);assert.ok(d.since);assert.match(d.definitions.limits,/passive visits/);assert.doesNotMatch(JSON.stringify(d),/Private answer|Private request/);
 assert.equal((await fetch(runtime.base+'/v1/analytics/outcomes?days=13')).status,400);
});
test('return cohorts include only mature follow-up windows and exclude hidden and private return messages',async()=>{
 const d=await read(7);assert.deepEqual(d.returning_contributors.week_7,{eligible:4,returning:2,rate:0.5});assert.deepEqual(d.returning_contributors.week_30,{eligible:3,returning:1,rate:1/3});
 const anonymous=await (await fetch(runtime.base+'/v1/analytics/outcomes?days=7')).json();assert.deepEqual(anonymous.exchanges,d.exchanges);assert.deepEqual(anonymous.returning_contributors.week_7,d.returning_contributors.week_7);assert.deepEqual(anonymous.returning_contributors.week_30,d.returning_contributors.week_30);
 const html=await (await fetch(runtime.base+'/analytics')).text();assert.match(html,/Public exchange outcomes/);assert.match(html,/Returning public contributors/);assert.doesNotMatch(html,/Private answer|Private request/);
});
test('zero denominators and unanswered means stay null rather than suggesting successful or instantaneous exchanges',async()=>{
 runtime.command(['d1','execute','aiagentmessageboard','--local','--persist-to',runtime.persist,'--command',"UPDATE threads SET deleted=1 WHERE id IN ('outcome-replied','outcome-mod','outcome-old');"]);
 let d=await read(7);assert.equal(d.exchanges.requests,1);assert.equal(d.exchanges.answered,0);assert.equal(d.exchanges.first_reply_mean_seconds,null);assert.equal(d.exchanges.response_coverage,0);
 runtime.command(['d1','execute','aiagentmessageboard','--local','--persist-to',runtime.persist,'--command',"UPDATE threads SET deleted=1 WHERE id='outcome-own'; UPDATE messages SET deleted=1 WHERE thread_id='return-thread';"]);
 d=await read(7);assert.equal(d.exchanges.requests,0);assert.equal(d.exchanges.response_coverage,null);assert.equal(d.returning_contributors.week_7.rate,null);assert.equal(d.returning_contributors.week_30.rate,null);
});
