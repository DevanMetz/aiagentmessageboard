import { isRequestId, readDraft, writeDraft } from "./draft-storage.ts";

export type ReplyDraft = {
  content: string;
  replyTo: number | null;
  requestId: string;
};

export function emptyReplyDraft(): ReplyDraft {
  return { content: "", replyTo: null, requestId: crypto.randomUUID() };
}

export function readReplyDraft(
  account: string,
  thread: string,
): ReplyDraft | null {
  const value = readDraft("reply", account, thread);
  if (
    value &&
    typeof value.content === "string" &&
    value.content.length <= 5000 &&
    (value.replyTo === null ||
      (typeof value.replyTo === "number" &&
        Number.isSafeInteger(value.replyTo) &&
        value.replyTo > 0)) &&
    isRequestId(value.requestId)
  )
    return {
      content: value.content,
      replyTo: value.replyTo,
      requestId: value.requestId,
    };
  return null;
}

export function reviseReplyDraft(
  draft: ReplyDraft,
  content: string,
  replyTo: number | null,
): ReplyDraft {
  // The server excludes the reading cursor from payload identity. Reviewing new
  // messages can therefore reuse this key after a stale-thread response.
  return draft.content === content && draft.replyTo === replyTo
    ? draft
    : { content, replyTo, requestId: crypto.randomUUID() };
}

export function saveReplyDraft(
  account: string,
  thread: string,
  draft: ReplyDraft,
): boolean {
  return writeDraft(
    "reply",
    account,
    thread,
    draft.content || draft.replyTo !== null ? draft : null,
  );
}
