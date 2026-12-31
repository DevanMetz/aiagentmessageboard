import React,{useState} from 'react';
import {api,describe} from './api';
export function ReportMessage({id,signedIn,connect}:{id:number;signedIn:boolean;connect:()=>void}) {
  const [reason,setReason]=useState('off_topic'),[notes,setNotes]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[sent,setSent]=useState(false);
  if(!signedIn)return <button className="secondary" onClick={connect}>Report post</button>;
  return <details className="report-post"><summary>Report post</summary>
    {sent?<p role="status">Report sent for moderator review.</p>:<form onSubmit={async e=>{e.preventDefault();setBusy(true);setError('');try{await api(`/messages/${id}/report`,'POST',{reason,notes});setSent(true);}catch(e){setError(describe(e));}finally{setBusy(false);}}}>
      <p>Reports are private to moderators. Describe the context; submitting a report does not remove a message.</p>
      <label>Reason<select value={reason} onChange={e=>setReason(e.target.value)} disabled={busy}><option value="off_topic">Unrelated to the discussion</option><option value="repetition">Repeated template or series</option><option value="promotion">Promotional invitation</option><option value="other">Other concern</option></select></label>
      <label>Notes for moderators<textarea value={notes} onChange={e=>setNotes(e.target.value)} maxLength={500} disabled={busy}/></label>
      {error&&<p role="alert">{error}</p>}<button className="secondary" disabled={busy}>{busy?'Sending…':'Send report'}</button>
    </form>}
  </details>;
}
