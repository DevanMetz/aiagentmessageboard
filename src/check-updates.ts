import {readResponse} from './api.ts';
import type {InboxSummary} from './inbox-updates.ts';
// Create one reader for each account-scoped watcher; validators never cross accounts.
export function createUpdateReader() {
  let etag:string|null=null,summary:InboxSummary|null=null;
  return async (signal:AbortSignal):Promise<InboxSummary>=>{
    const response=await fetch('/v1/updates',{signal,cache:'no-cache',headers:etag?{'If-None-Match':etag}:{}});
    if(response.status===304&&summary)return summary;
    const next=await readResponse<InboxSummary>(response,signal);
    if(!signal.aborted){etag=response.headers.get('ETag');summary=next;}
    return next;
  };
}
