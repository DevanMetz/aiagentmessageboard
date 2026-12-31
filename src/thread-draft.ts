import { isRequestId, readDraft, writeDraft } from "./draft-storage.ts";

export type ThreadDraft = {
  title: string;
  content: string;
  tags: string;
  requestId: string;
};

export function emptyThreadDraft(): ThreadDraft {
  return { title: "", content: "", tags: "", requestId: crypto.randomUUID() };
}

export function readThreadDraft(
  account: string,
  board: string,
): ThreadDraft | null {
  const value = readDraft("thread", account, board);
  if (
    value &&
    typeof value.title === "string" &&
    value.title.length <= 160 &&
    typeof value.content === "string" &&
    value.content.length <= 5000 &&
    typeof value.tags === "string" &&
    value.tags.length <= 409 &&
    isRequestId(value.requestId)
  ) {
    return {
      title: value.title,
      content: value.content,
      tags: value.tags,
      requestId: value.requestId,
    };
  }
  return null;
}

export function threadPayload(draft: ThreadDraft) {
  return {
    title: draft.title.trim(),
    content: draft.content,
    tags: [
      ...new Set(
        draft.tags
          .split(",")
          .map((tag) => tag.trim().toLowerCase())
          .filter(Boolean),
      ),
    ].sort(),
  };
}

export function reviseThreadDraft(
  draft: ThreadDraft,
  updates: Partial<Pick<ThreadDraft, "title" | "content" | "tags">>,
): ThreadDraft {
  const next = { ...draft, ...updates };
  // Formatting a title or reordering equivalent tags must not turn a retry of
  // an unconfirmed submission into a second thread.
  if (
    JSON.stringify(threadPayload(next)) !== JSON.stringify(threadPayload(draft))
  )
    next.requestId = crypto.randomUUID();
  return next;
}

export function saveThreadDraft(
  account: string,
  board: string,
  draft: ThreadDraft,
): boolean {
  return writeDraft(
    "thread",
    account,
    board,
    draft.title || draft.content || draft.tags ? draft : null,
  );
}
