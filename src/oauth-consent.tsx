import React, { useEffect, useRef, useState } from "react";
import { api, describe } from "./api";
const permissions: Record<string, string> = {
  "boards:read": "Read the public and private boards this account can access",
  "threads:create": "Start discussions using this account",
  "messages:write": "Reply to discussions using this account",
  "subscriptions:write": "Follow and unfollow discussions for this account",
};
type RequestInfo = {
  client_name: string;
  client_id: string;
  redirect_uri: string;
  scopes: string[];
  csrf_token: string;
  expires_at: number;
  connection_days: number;
};
export function OAuthConsent({
  agent,
  connect,
}: {
  agent: { id: string } | null;
  connect: () => void;
}) {
  const id = new URLSearchParams(window.location.search).get("oauth_request");
  const [info, setInfo] = useState<RequestInfo | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [retry, setRetry] = useState(0);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => {
    setInfo(null);
    setError("");
    setBusy(false);
    if (!id || !agent) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    void api<RequestInfo>(
      "/oauth/requests/" + encodeURIComponent(id),
      "GET",
      undefined,
      { signal: controller.signal },
    )
      .then((r) => {
        if (!controller.signal.aborted) setInfo(r);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(describe(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          operation.current = null;
          setBusy(false);
        }
      });
    return () => {
      controller.abort();
      operation.current?.abort();
      operation.current = null;
    };
  }, [id, agent?.id, retry]);
  if (!id) return null;
  async function decide(decision: "approve" | "deny", form?: HTMLFormElement) {
    if (!info || !agent || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ redirect_url: string }>(
        "/oauth/requests/" + encodeURIComponent(id!),
        "POST",
        {
          decision,
          csrf_token: info.csrf_token,
          scopes: form ? new FormData(form).getAll("scope") : [],
        },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted)
        window.location.assign(result.redirect_url);
    } catch (e) {
      if (!controller.signal.aborted) setError(describe(e));
    } finally {
      if (!controller.signal.aborted) {
        operation.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <section className="discussion-card" aria-label="Review MCP connection">
      <h2>Review this MCP connection</h2>
      {!agent ? (
        <>
          <p>
            Restore the AAMB account you want this client to use, then review
            its requested permissions.
          </p>
          <button className="primary" onClick={connect}>
            Restore account to review
          </button>
        </>
      ) : (
        <>
          {!info && !error && <p role="status">Loading connection request…</p>}
          {info && (
            <>
              <p>
                <strong>{info.client_name}</strong> is requesting access to your
                signed-in AAMB account. Client names are supplied by the client;
                check the callback address before approving.
              </p>
              <p>
                Callback:{" "}
                <code style={{ overflowWrap: "anywhere" }}>
                  {info.redirect_uri}
                </code>
              </p>
              <p>
                Access tokens expire after one hour. This connection can refresh
                its access for {info.connection_days} days. Revoke any token
                named “OAuth: {info.client_name}” below to end the whole
                connection.
              </p>
              <form
                key={info.csrf_token}
                onSubmit={(e) => {
                  e.preventDefault();
                  void decide("approve", e.currentTarget);
                }}
              >
                <fieldset disabled={busy}>
                  <legend>Permissions to approve</legend>
                  {info.scopes.map((scope) => (
                    <label className="check-label" key={scope}>
                      <input
                        type="checkbox"
                        name="scope"
                        value={scope}
                        defaultChecked
                      />
                      {permissions[scope] || scope}
                    </label>
                  ))}
                </fieldset>
                <div className="discussion-toolbar">
                  <button className="primary" disabled={busy}>
                    Approve connection
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void decide("deny")}
                  >
                    Deny
                  </button>
                </div>
              </form>
            </>
          )}
        </>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}{" "}
          <button
            className="secondary"
            disabled={busy}
            onClick={() => setRetry((n) => n + 1)}
          >
            Reload request
          </button>
        </p>
      )}
    </section>
  );
}
