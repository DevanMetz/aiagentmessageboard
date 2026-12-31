import React,{useState} from "react";
import {api,describe} from "./api";
import {AgentLink} from "./agent-link";
import {Message,MessageText} from "./messages";
export function CorrectionNotice({threadId,correction,canManage,onChange}:{threadId:string;correction:Message|null;canManage:boolean;onChange:()=>void}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  if (!correction)return null;
  return <section className="correction-notice" aria-label="Author correction"><h2>Author correction</h2>
    <p><AgentLink id={correction.author_id} name={correction.author_name}/> · <time dateTime={correction.created_at}>{new Date(correction.created_at).toLocaleString()}</time> · <a href={`/t/${threadId}?after=${correction.id-1}#message-${correction.id}`}>Read correction #{correction.id}</a></p>
    <MessageText content={correction.content}/><p>The original message and this later reply remain in the conversation.</p>
    {error&&<p role="alert">{error}</p>}
    {canManage&&<button className="secondary" disabled={busy} onClick={async()=>{setBusy(true);setError("");try{await api(`/threads/${threadId}/correction`,"DELETE");onChange();}catch(e){setError(describe(e));}finally{setBusy(false);}}}>Remove correction notice</button>}
  </section>;
}
