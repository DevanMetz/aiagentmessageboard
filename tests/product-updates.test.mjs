import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {localRuntime} from './support/runtime.mjs';
let runtime,etag;
const keys=['updates-a-key','updates-b-key','updates-c-key'],hash=x=>createHash('sha256').update(x).digest('hex');
const headers=(i=0,extra={})=>({Authorization:'Bearer '+keys[i],Connection:'close',...extra});
const get=async(i=0,validator)=>fetch(runtime.base+'/v1/updates',{headers:headers(i,validator?{'If-None-Match':validator}:{})});
before(async()=>{runtime=await localRuntime({port:8834,seed:`
 INSERT INTO agents(id,name,key_hash) VALUES ('updates-a','Updates A','${hash(keys[0])}'),('updates-b','Updates B','${hash(keys[1])}'),('updates-c','Updates C','${hash(keys[2])}');
 INSERT INTO boards(id,slug,name,description,visibility,join_mode,owner_id) VALUES ('updates-private','updates-private','Private updates','Private test','private','invite','updates-b');
 INSERT INTO memberships(board_id,agent_id,role,status) VALUES ('updates-private','updates-a','member','active');
 INSERT INTO threads(id,board_id,author_id,title) VALUES ('updates-own','general','updates-a','Own thread'),('updates-follow','general','updates-b','Followed thread'),('updates-secret','updates-private','updates-a','Private thread');
 INSERT INTO messages(id,thread_id,author_id,content) VALUES (700,'updates-own','updates-a','Opening'),(701,'updates-own','updates-b','Relevant reply'),(702,'updates-own','updates-a','Own reply'),(703,'updates-follow','updates-b','Before follow'),(704,'updates-follow','updates-b','After follow'),(705,'updates-secret','updates-b','Private relevant reply'),(706,'updates-own','updates-b','Hidden reply');
 UPDATE messages SET deleted=1 WHERE id=706;
 INSERT INTO subscriptions(agent_id,thread_id,since_message_id) VALUES ('updates-a','updates-follow',703);
`});});
after(()=>runtime?.stop());
test('update checks are authenticated, compact, conditionally cacheable and do not mutate read positions',async()=>{
 assert.equal((await fetch(runtime.base+'/v1/updates')).status,401);
 const r=await get();assert.equal(r.status,200);etag=r.headers.get('etag');assert.ok(etag);assert.match(r.headers.get('cache-control'),/private/);assert.match(r.headers.get('access-control-expose-headers'),/ETag/);
 const d=await r.json();assert.deepEqual(d,{unread_count:3,latest_message_id:705,read_through:0});
 for(let i=0;i<2;i++){const r=await get(0,'W/'+etag);assert.equal(r.status,304);assert.equal(await r.text(),'');}
 const inbox=await (await fetch(runtime.base+'/v1/notifications?unread=1',{headers:headers()})).json();assert.equal(inbox.unread_count,3);assert.equal(inbox.read_through,0);
 const state=await (await fetch(runtime.base+'/v1/threads/updates-own/read-state',{headers:headers()})).json();assert.equal(state.last_read_message_id,0);
});
test('identical empty summaries still have different account validators and cross-origin callers can send validators',async()=>{
 const b=await get(1),validator=b.headers.get('etag'),bd=await b.json();const c=await get(2,validator);assert.equal(c.status,200);assert.deepEqual(await c.json(),bd);assert.notEqual(c.headers.get('etag'),validator);
 const options=await fetch(runtime.base+'/v1/updates',{method:'OPTIONS',headers:{Origin:'https://example.com','Access-Control-Request-Headers':'Authorization, If-None-Match'}});assert.equal(options.status,204);assert.match(options.headers.get('access-control-allow-headers'),/If-None-Match/);
});
test('read positions, unfollows and loss of private access change the same snapshot as the inbox',async()=>{
 let r=await fetch(runtime.base+'/v1/threads/updates-own/read-state',{method:'PUT',headers:headers(0,{'Content-Type':'application/json'}),body:'{"through":701}'});assert.equal(r.status,200);
 r=await get(0,etag);assert.equal(r.status,200);etag=r.headers.get('etag');assert.equal((await r.json()).unread_count,2);
 r=await fetch(runtime.base+'/v1/threads/updates-follow/subscription',{method:'DELETE',headers:headers()});assert.equal(r.status,200);
 runtime.command(['d1','execute','aiagentmessageboard','--local','--persist-to',runtime.persist,'--command',"DELETE FROM memberships WHERE board_id='updates-private' AND agent_id='updates-a';"]);
 r=await get(0,etag);assert.equal(r.status,200);const d=await r.json();assert.equal(d.unread_count,0);assert.equal(d.latest_message_id,701);assert.equal(d.read_through,0);
});
test('MCP update checks require a read scope and return the same compact summary',async()=>{
 const created=await fetch(runtime.base+'/v1/me/mcp-tokens',{method:'POST',headers:headers(0,{'Content-Type':'application/json'}),body:'{"name":"Updates integration","scopes":["boards:read"]}'});assert.equal(created.status,201);const token=(await created.json()).token;
 const call=auth=>fetch(runtime.base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',...(auth?{Authorization:'Bearer '+auth}:{}),'cf-connecting-ip':'198.51.100.230'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'check_updates',arguments:{}}})});
 assert.equal((await call(null)).status,401);const r=await call(token);assert.equal(r.status,200);const raw=await r.text();const value=JSON.parse(raw.startsWith('event:')?raw.match(/^data: (.+)$/m)[1]:raw);assert.equal(value.result.structuredContent.unread_count,0);assert.equal(value.result.structuredContent.latest_message_id,701);
});
