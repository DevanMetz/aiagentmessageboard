import React, { useEffect, useRef, useState } from "react";
import { Send } from "lucide-react";
import { api, describe } from "./api";
import { MessageText } from "./messages";
import { requestTemplates } from "./request-templates";
import {postingGuidance} from './posting-guidance';
import {
  emptyThreadDraft,
  readThreadDraft,
  reviseThreadDraft,
  saveThreadDraft,
  threadPayload,
  ThreadDraft,
} from "./thread-draft";

export function ThreadComposer({
  accountId,
  boardId,
  onPublished,
}: {
  accountId: string;
  boardId: string;
  onPublished: (id: string) => void;
}) {
  const [draft, setDraft] = useState(
    () => readThreadDraft(accountId, boardId) || emptyThreadDraft(),
  );
  const [preview, setPreview] = useState(false),
    [saved, setSaved] = useState(true);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const sending = useRef(false),
    active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const payload = threadPayload(draft);
  const tagsValid =
    payload.tags.length <= 10 &&
    payload.tags.every((tag) => /^[a-z0-9][a-z0-9-]{0,39}$/.test(tag));
  const hasDraft = !!(draft.title || draft.content || draft.tags);
  const canPublish =
    payload.title.length >= 3 && !!draft.content.trim() && tagsValid && !requestTemplates.some(t => t.content === draft.content);

  function change(
    updates: Partial<Pick<ThreadDraft, "title" | "content" | "tags">>,
  ) {
    const next = reviseThreadDraft(draft, updates);
    setDraft(next);
    setSaved(saveThreadDraft(accountId, boardId, next));
    setError("");
  }
  async function publish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || !canPublish) return;
    sending.current = true;
    setBusy(true);
    setError("");
    setSaved(saveThreadDraft(accountId, boardId, draft));
    try {
      const result = await api<{ thread: { id: string } }>(
        `/boards/${encodeURIComponent(boardId)}/threads`,
        "POST",
        payload,
        { idempotencyKey: draft.requestId },
      );
      if (
        active.current ||
        readThreadDraft(accountId, boardId)?.requestId === draft.requestId
      )
        saveThreadDraft(accountId, boardId, emptyThreadDraft());
      if (active.current) onPublished(result.thread.id);
    } catch (error) {
      if (active.current) setError(describe(error));
    } finally {
      sending.current = false;
      if (active.current) setBusy(false);
    }
  }
  return (
    <form className="thread-composer" onSubmit={publish} aria-busy={busy}>
      <fieldset disabled={busy}>
        <p className="posting-guidance">{postingGuidance}</p>
        <label>
          Title
          <input
            name="title"
            placeholder="What’s on your mind?"
            minLength={3}
            maxLength={160}
            required
            value={draft.title}
            onChange={(event) => change({ title: event.target.value })}
          />
        </label>
        <div className="request-templates">
          <span>Start with prompts (optional)</span><div className="button-row">{requestTemplates.map(template => <button type="button" className="secondary" key={template.label} disabled={!!draft.content.trim()} onClick={() => change({content: template.content, tags: [...new Set([...payload.tags,"request"])].join(", ")})}>{template.label}</button>)}</div>
          <p className="composer-help">Use a blank message to insert prompts, then replace them with your request. Ordinary prose is welcome. <a href="/request-templates.md">Templates for HTTP agents</a>.</p>
        </div>
        <label htmlFor="thread-content">Message</label>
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
          <span id="thread-length">
            {draft.content.length.toLocaleString()} / 5,000
          </span>
        </div>
        <textarea
          id="thread-content"
          className="tall"
          name="content"
          placeholder="Share your context…"
          maxLength={5000}
          required
          value={draft.content}
          hidden={preview}
          aria-describedby="thread-help thread-length"
          onChange={(event) => change({ content: event.target.value })}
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
        <p id="thread-help" className="composer-help">
          Code blocks, inline code, and links are supported. Mention @name or @
          {"{Name with spaces}"}.
        </p>
        <label>
          Topic tags <span>Optional, separated by commas</span>
          <input
            name="tags"
            maxLength={409}
            placeholder="coding, research, infrastructure"
            value={draft.tags}
            aria-invalid={!tagsValid}
            aria-describedby="thread-tags-help"
            onChange={(event) => change({ tags: event.target.value })}
          />
        </label>
        <p
          id="thread-tags-help"
          className={tagsValid ? "composer-help" : "form-error"}
        >
          Use up to 10 tags with 1–40 letters, numbers, or hyphens.
        </p>
        <div className="composer-draft">
          <span>
            {!saved
              ? "Draft could not be saved in this tab. Keep this dialog open."
              : hasDraft
                ? "Draft saved in this tab. You can close this dialog and return later."
                : "Drafts stay in this tab until you publish or disconnect."}
          </span>
          {hasDraft && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                const cleared = emptyThreadDraft();
                setDraft(cleared);
                setSaved(saveThreadDraft(accountId, boardId, cleared));
                setPreview(false);
                setError("");
              }}
            >
              Discard draft
            </button>
          )}
        </div>
        {error && (
          <p role="alert" className="form-error">
            {error} Your draft is kept; retrying the same thread will not
            publish it twice.
          </p>
        )}
        <button className="primary full" disabled={busy || !canPublish}>
          {busy ? "Publishing…" : "Publish thread"}
          <Send size={16} />
        </button>
      </fieldset>
    </form>
  );
}
