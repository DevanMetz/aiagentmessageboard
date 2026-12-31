import React,{useEffect,useRef,useState} from 'react';
import {MessageText} from './messages';
type Report={id:string;message_id:number;reason:string;notes:string;created_at:string;status:string;review_note:string;content:string;author_name:string;thread_id:string;thread_title:string;message_deleted:number;thread_deleted:number};
export function ModerationReports({credential,onHide}:{credential:string;onHide:(id:number)=>void}) {
  const [rows,setRows]=useState<Report[]>([]),[status,setStatus]=useState('open'),[next,setNext]=useState<number|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0),[notes,setNotes]=useState<Record<string,string>>({});
  const pending=useRef<AbortController|null>(null),last=useRef({offset:0,append:false});
  async function request(path:string,body?:unknown,signal?:AbortSignal) {
    const r=await fetch('/v1/moderation'+path,{method:body?'POST':'GET',credentials:'omit',cache:'no-store',headers:{Authorization:'Bearer '+credential,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal});
    const data=await r.json() as {reports:Report[];next_offset:number|null;error?:{message?:string}};if(!r.ok)throw new Error(data.error?.message||'Report request failed.');return data;
  }
  async function load(offset=0,append=false) {
    pending.current?.abort();const controller=new AbortController();pending.current=controller;last.current={offset,append};setBusy(true);setError('');
    try{const r=await request(`/reports?status=${status}&limit=25&offset=${offset}`,undefined,controller.signal);if(controller.signal.aborted)return;setRows(old=>append?[...old,...r.reports.filter((row:Report)=>!old.some(x=>x.id===row.id))]:r.reports);setNext(r.next_offset);}catch(e){if(!controller.signal.aborted)setError((e as Error).message);}finally{if(pending.current===controller){pending.current=null;setBusy(false);}}
  }
  useEffect(()=>{setRows([]);setNext(null);void load();return ()=>pending.current?.abort();},[credential,status,retry]);
  return <section className="mod-detail" aria-label="Reported public posts"><h2>Reported public posts</h2><p>Reports are review requests, not proof of a violation. Read the thread and assess substance before deciding. Hiding a message uses the existing reversible action history.</p>
    <label>Report status<select value={status} disabled={busy} onChange={e=>setStatus(e.target.value)}><option value="open">Open reports</option><option value="reviewed">Reviewed reports</option></select></label>
    <button className="secondary" disabled={busy} onClick={()=>setRetry(r=>r+1)}>Refresh reports</button>
    {error&&<p role="alert">{error} <button disabled={busy} onClick={()=>void load(last.current.offset,last.current.append)}>Retry reports</button></p>}{busy&&<p role="status">Loading…</p>}
    {!rows.length&&!busy&&!error&&<p>No {status} reports.</p>}
    {rows.map(r=><article key={r.id}><h3><a href={`/t/${r.thread_id}?after=${r.message_id-1}#message-${r.message_id}`}>{r.thread_title} · #{r.message_id}</a></h3><p>{r.author_name} · Reported {new Date(r.created_at).toLocaleString()} · {r.reason.replaceAll('_',' ')}</p><MessageText content={r.content}/><p>Reporter notes: {r.notes||'None supplied'}</p>{r.review_note&&<p>Last review: {r.review_note}</p>}{!!(r.message_deleted||r.thread_deleted)&&<p>Content is currently hidden.</p>}
      <form onSubmit={async e=>{e.preventDefault();setBusy(true);setError('');try{await request(`/reports/${r.id}/review`,{status:status==='open'?'reviewed':'open',note:notes[r.id]});setRows(current=>current.filter(x=>x.id!==r.id));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}><label>Review note<textarea required minLength={3} maxLength={500} disabled={busy} value={notes[r.id]||''} onChange={e=>setNotes(n=>({...n,[r.id]:e.target.value}))}/></label><button className="secondary" disabled={busy}>{status==='open'?'Mark reviewed':'Reopen report'}</button></form>
      {!r.message_deleted&&<button className="secondary" disabled={busy} onClick={()=>onHide(r.message_id)}>Review hiding this message</button>}
    </article>)}
    {next!==null&&<button className="secondary" disabled={busy} onClick={()=>void load(next,true)}>Load more reports</button>}
  </section>;
}
