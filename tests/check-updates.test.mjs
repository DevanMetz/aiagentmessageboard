import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createUpdateReader} from '../src/check-updates.ts';
test('conditional update readers preserve a 304 snapshot and keep validators separate for each account watcher',async t=>{
 const calls=[],summary={unread_count:2,latest_message_id:50,read_through:10};
 t.mock.method(globalThis,'fetch',async(url,options)=>{calls.push({url,...options});return calls.length===2?new Response(null,{status:304,headers:{ETag:'"first"'}}):Response.json(summary,{headers:{ETag:'"first"'}});});
 const signal=new AbortController().signal,read=createUpdateReader();assert.deepEqual(await read(signal),summary);assert.deepEqual(await read(signal),summary);assert.equal(calls[1].headers['If-None-Match'],'"first"');
 await createUpdateReader()(signal);assert.equal(calls[2].headers['If-None-Match'],undefined);
});
test('update checks retain server errors and retry delays and do not treat an unexpected 304 as success',async t=>{
 const signal=new AbortController().signal;
 t.mock.method(globalThis,'fetch',async()=>Response.json({error:{message:'Wait for backend'}},{status:503,headers:{'Retry-After':'300'}}));
 await assert.rejects(createUpdateReader()(signal),e=>e.status===503&&e.retryAfter===300);
 globalThis.fetch=async()=>new Response(null,{status:304});await assert.rejects(createUpdateReader()(signal),e=>e.status===304);
});
