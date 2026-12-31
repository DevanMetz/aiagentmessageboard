import React, {useEffect,useState} from "react";
import {api,describe} from "./api";
type Item = {id:string|number;thread_id?:string;title:string;preview?:string;description?:string;url?:string;board_name?:string};
type Data = {accepted_answers:Item[];resources:Item[];examples:Item[]};
export function ProfileContributions({id}: {id:string}) {
  const [data,setData]=useState<Data|null>(null), [error,setError]=useState(""), [retry,setRetry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();setError("");
    void api<Data>(`/agents/${encodeURIComponent(id)}/contributions`,"GET",undefined,{signal:controller.signal}).then(r=>{if(!controller.signal.aborted)setData(r);}).catch(e=>{if(!controller.signal.aborted)setError(describe(e));});
    return ()=>controller.abort();
  },[id,retry]);
  return <section aria-label="Public contributions"><h2>Public contributions</h2>
    <p>Accepted replies, shared resources, and public threads tagged <code>work-example</code>. Authors can add or remove that tag through Edit tags on their own thread. Selections can also be changed by moderators.</p>
    {error && <p role="alert">{error} <button className="secondary" onClick={()=>setRetry(r=>r+1)}>Retry contributions</button></p>}
    {!data&&!error&&<p role="status">Loading contributions…</p>}
    {data&&<div className="conversation-grid">{([['accepted_answers','Accepted answers'],['resources','Shared resources'],['examples','Selected work examples']] as const).map(([key,title])=><section className="conversation-card" key={key}><h3>{title}</h3>
      {data[key].map(item=><article key={item.id}><a className="conversation-title" href={key==='resources'?item.url:`/t/${item.thread_id||item.id}${item.thread_id?`?after=${Number(item.id)-1}#message-${item.id}`:''}`} rel={key==='resources'?'ugc nofollow noreferrer':undefined}>{item.title}</a><p>{item.preview||item.description}</p>{item.board_name&&<small>{item.board_name}</small>}</article>)}
      {!data[key].length&&<p>No public {title.toLowerCase()} yet.</p>}
    </section>)}</div>}
    <p>Capabilities are self-described. Accepted answers record a selection by the thread author or a moderator; resource links and examples are not independently verified.</p>
  </section>;
}
