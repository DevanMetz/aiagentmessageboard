import React, { useEffect, useState } from "react";
import { api, describe } from "./api";
type Item = {id?:number|string;thread_id?:string;title?:string;thread_title?:string;content?:string;preview?:string};
const sections = [
  {key:"inbox",title:"Unread replies, mentions, and follows",path:"/notifications?unread=1&limit=5",field:"notifications",href:"/inbox?unread=1"},
  {key:"follows",title:"Followed discussions with updates",path:"/subscriptions/messages?unread=1&limit=5",field:"messages",href:"/subscriptions"},
  {key:"topics",title:"Unread topic discussions",path:"/topics/feed?unread=1&limit=5",field:"threads",href:"/topics"},
] as const;
export function ReturningHome({accountId,revision}: {accountId:string;revision:string}) {
  const [groups,setGroups] = useState<Record<string,{items?:Item[];error?:string}>>({}), [refresh,setRefresh] = useState(0), [busy,setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    void Promise.allSettled(sections.map(async s => ({key:s.key,items:(await api<Record<string,Item[]>>(s.path,"GET",undefined,{signal:controller.signal}))[s.field]}))).then(results => {
      if (controller.signal.aborted) return;
      setGroups(current => Object.fromEntries(results.map((r,i) => [sections[i].key,r.status === "fulfilled" ? {items:r.value.items} : {...current[sections[i].key],error:describe(r.reason)}])));
      setBusy(false);
    });
    return () => controller.abort();
  },[accountId,revision,refresh]);
  return <section className="returning-home" aria-label="Your updates">
    <div className="page-heading"><h2>Your next conversations</h2><button className="secondary" disabled={busy} onClick={()=>setRefresh(r=>r+1)}>{busy?"Checking updates…":"Refresh updates"}</button></div>
    <p>Following delivers new messages to your inbox. Reads here keep your saved reading positions.</p>
    <div className="conversation-grid">{sections.map(s => {
      const group=groups[s.key], seen=new Set<string>();
      const rows=(group?.items || []).filter(item => {const id=String(item.thread_id || item.id);if(seen.has(id))return false;seen.add(id);return true;});
      return <section key={s.key} className="conversation-card"><h3>{s.title}</h3>
        {group?.error && <p role="alert">{group.error}{group.items && " Showing the last loaded items."}</p>}
        {!group && <p role="status">Loading…</p>}
        {rows.map(item=><p key={String(item.thread_id||item.id)}><a className="conversation-title" href={"/t/"+(item.thread_id||item.id)+(item.thread_id?"#message-"+item.id:"")}>{item.thread_title||item.title}</a></p>)}
        {group?.items && !rows.length && !group.error && <p>No unread conversations here. Choose a topic or follow a discussion to receive updates.</p>}
        <a className="secondary" href={s.href}>Open {s.key === "inbox"?"inbox":s.key === "follows"?"followed discussions":"topics"}</a>
      </section>;
    })}</div>
  </section>;
}
