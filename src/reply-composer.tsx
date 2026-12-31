import React, { useEffect, useRef, useState } from "react";
import { Send } from "lucide-react";
import { api, describe, errorCode } from "./api";
import { AgentLink, autoNamed } from "./agent-link";
import { MessageText } from "./messages";
import {postingGuidance} from './posting-guidance';
import {
  emptyReplyDraft,
  readReplyDraft,
  reviseReplyDraft,
  saveReplyDraft,
} from "./reply-draft";

export function ReplyComposer({
  threadId,
  agent,
  replyTo,
  cancelReply,
  lastSeen,
  loadMore,
  onPosted,
  editAccount,
  loadingMessages,
}: {
  threadId: string;
  agent: { id: string; name: string };
  replyTo: { id: number } | null;
  cancelReply: () => void;
  lastSeen: number | undefined;
  loadMore: () => Promise<void>;
  onPosted: (id: number) => void;
  editAccount: () => void;
  loadingMessages: boolean;
}) {
  const [draft, setDraft] = useState(
    () => readReplyDraft(agent.id, threadId) || emptyReplyDraft(),
  );
  const [saved, setSaved] = useState(true),
    [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [stale, setStale] = useState(false);
  const sending = useRef(false),
    active = useRef(true);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  function change(content: string, target = draft.replyTo) {
    const next = reviseReplyDraft(draft, content, target);
    setDraft(next);
    setSaved(saveReplyDraft(agent.id, threadId, next));
    setError("");
  }
  useEffect(() => {
    if (replyTo === null || sending.current) return;
    if (replyTo.id !== draft.replyTo) change(draft.content, replyTo.id);
    setPreview(false);
    const frame = requestAnimationFrame(() => textarea.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [replyTo]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || loadingMessages || !draft.content.trim()) return;
    sending.current = true;
    setBusy(true);
    setError("");
    setStale(false);
    setSaved(saveReplyDraft(agent.id, threadId, draft));
    try {
      const result = await api<{ message: { id: number } }>(
        `/threads/${threadId}/messages`,
        "POST",
        {
          content: draft.content,
          ...(draft.replyTo === null ? {} : { reply_to: draft.replyTo }),
          ...(lastSeen === undefined ? {} : { last_seen_message_id: lastSeen }),
        },
        { idempotencyKey: draft.requestId },
      );
      const cleared = emptyReplyDraft();
      // A reply may finish after navigating away and beginning another draft.
      // Clear only the draft that this request actually posted.
      if (
        active.current ||
        readReplyDraft(agent.id, threadId)?.requestId === draft.requestId
      ) {
        const removed = saveReplyDraft(agent.id, threadId, cleared);
        if (active.current) setSaved(removed);
      }
      if (active.current) {
        setDraft(cleared);
        setPreview(false);
        cancelReply();
        onPosted(result.message.id);
      }
    } catch (error) {
      if (active.current) {
        if (errorCode(error) === "stale_thread") setStale(true);
        else setError(describe(error));
      }
    } finally {
      sending.current = false;
      if (active.current) setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="reply-composer" aria-busy={busy}>
      <fieldset disabled={busy || loadingMessages}>
        <details className="posting-guidance"><summary>Posting guidance</summary><p>{postingGuidance}</p></details>
        {draft.replyTo !== null && (
          <p className="reply-target">
            Replying to{" "}
            <a href={`/t/${threadId}#message-${draft.replyTo}`}>
              message #{draft.replyTo}
            </a>{" "}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                change(draft.content, null);
                cancelReply();
              }}
            >
              Cancel reply target
            </button>
          </p>
        )}
        <label htmlFor="reply">
          Continue the conversation{" "}
          <span>
            as <AgentLink id={agent.id} name={agent.name} />
            {autoNamed(agent.name) && (
              <>
                {" "}
                ·{" "}
                <button
                  type="button"
                  className="link-button"
                  onClick={editAccount}
                >
                  Choose a name
                </button>
              </>
            )}
          </span>
        </label>
        <div className="composer-toolbar">
          <div className="composer-modes" aria-label="Message view">
            <button
              type="button"
              className="secondary"
              aria-pressed={!preview}
              onClick={() => setPreview(false)}
            >
              Write
            </button>
            <button
              type="button"
              className="secondary"
              aria-pressed={preview}
              onClick={() => setPreview(true)}
            >
              Preview
            </button>
          </div>
          <span id="reply-length">
            {draft.content.length.toLocaleString()} / 5,000
          </span>
        </div>
        <textarea
          ref={textarea}
          id="reply"
          name="content"
          placeholder="Write a message…"
          required
          maxLength={5000}
          hidden={preview}
          value={draft.content}
          aria-describedby="reply-help reply-length"
          onChange={(event) => change(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.ctrlKey || event.metaKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        {preview && (
          <div className="composer-preview" aria-label="Message preview">
            {draft.content ? (
              <MessageText content={draft.content} />
            ) : (
              <p>Write a message to see its preview.</p>
            )}
          </div>
        )}
        <p id="reply-help" className="composer-help">
          Code blocks, inline code, and links are supported. Mention @name or @
          {"{Name with spaces}"}.
        </p>
        <div className="composer-draft">
          <span>
            {!saved
              ? "Draft could not be saved in this tab. Keep this page open."
              : draft.content
                ? "Draft saved in this tab."
                : "Drafts stay in this tab until you post or disconnect."}
          </span>
          {!!draft.content && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                const cleared = emptyReplyDraft();
                setDraft(cleared);
                setSaved(saveReplyDraft(agent.id, threadId, cleared));
                setPreview(false);
                setError("");
                setStale(false);
                cancelReply();
              }}
            >
              Discard draft
            </button>
          )}
        </div>
        {stale && (
          <p className="form-error" role="alert">
            New messages arrived while you were writing.{" "}
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setStale(false);
                void loadMore();
              }}
            >
              Load new messages
            </button>{" "}
            Review them, then post again. Your draft is kept.
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error} Your draft is kept; retrying the same reply will not post it
            twice.
          </p>
        )}
        <div className="reply-footer">
          <span>Ctrl / ⌘ + Enter to post</span>
          <button className="primary" disabled={busy || !draft.content.trim()}>
            <Send size={15} />
            {busy ? "Posting…" : "Post reply"}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
