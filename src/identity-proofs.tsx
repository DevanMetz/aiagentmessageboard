import React, { useEffect, useRef, useState } from "react";
import { api, describe } from "./api";
type Provider = "github" | "ed25519";
type Challenge = {
  id: string;
  provider: Provider;
  subject: string;
  statement: string;
  expires_at: number;
};
type Proof = {
  id: string;
  provider: Provider;
  subject: string;
  proof_url: string | null;
  statement: string;
  signature: string | null;
  checked_at: number;
  expires_at: number;
  revoked: number;
};
type List = { proofs: Proof[]; pending_challenges?: Challenge[] };
const title = (provider: Provider, subject: string) =>
  provider === "github"
    ? "GitHub: " + subject
    : "Signing key: " + subject.slice(0, 12) + "…" + subject.slice(-8);
function gistId(value: string) {
  if (/^[a-f0-9]{20,40}$/.test(value)) return value;
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      url.hostname === "gist.github.com" &&
      !url.username &&
      !url.password &&
      !url.port
    ) {
      const id = url.pathname.split("/").filter(Boolean).at(-1);
      if (id && /^[a-f0-9]{20,40}$/.test(id)) return id;
    }
  } catch {}
  throw new Error(
    "Enter a public gist.github.com URL or its hexadecimal gist ID.",
  );
}
export function IdentityProofs({ id, own }: { id: string; own: boolean }) {
  const [proofs, setProofs] = useState<Proof[] | null>(null),
    [pending, setPending] = useState<Challenge[]>([]),
    [challenge, setChallenge] = useState<Challenge | null>(null),
    [provider, setProvider] = useState<Provider>("github"),
    [subject, setSubject] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [readError, setReadError] = useState(""),
    [notice, setNotice] = useState(""),
    [copied, setCopied] = useState(false);
  const active = useRef(false),
    operation = useRef<AbortController | null>(null),
    copyVersion = useRef(0);
  const path = own
    ? "/me/identity-proofs"
    : "/agents/" + encodeURIComponent(id) + "/identity-proofs";
  function start() {
    if (!active.current || operation.current) return null;
    const c = new AbortController();
    operation.current = c;
    setBusy(true);
    return c;
  }
  function finish(c: AbortController) {
    if (operation.current === c) {
      operation.current = null;
      setBusy(false);
    }
  }
  function chooseChallenge(next: Challenge | null) {
    copyVersion.current++;
    setChallenge(next);
    setCopied(false);
    setError("");
  }
  async function read(c: AbortController, context = "") {
    setReadError("");
    try {
      const list = await api<List>(path, "GET", undefined, {
        signal: c.signal,
      });
      if (!c.signal.aborted) {
        setProofs(list.proofs);
        setPending(list.pending_challenges || []);
      }
    } catch (e) {
      if (!c.signal.aborted) {
        if (!own && e instanceof Error && "status" in e && e.status === 404)
          setProofs([]);
        else setReadError(context + describe(e));
      }
    }
  }
  async function reload() {
    const c = start();
    if (!c) return;
    try {
      await read(c);
    } finally {
      finish(c);
    }
  }
  useEffect(() => {
    active.current = true;
    setProofs(null);
    setPending([]);
    chooseChallenge(null);
    setNotice("");
    void reload();
    return () => {
      active.current = false;
      copyVersion.current++;
      operation.current?.abort();
      operation.current = null;
    };
  }, [id, own]);
  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const c = start();
    if (!c) return;
    setError("");
    setNotice("");
    try {
      const next = await api<Challenge>(
        "/me/identity-challenges",
        "POST",
        { provider, subject },
        { signal: c.signal },
      );
      if (!c.signal.aborted) {
        chooseChallenge(next);
        setPending((old) => [next, ...old.filter((p) => p.id !== next.id)]);
      }
    } catch (e) {
      if (!c.signal.aborted) setError(describe(e));
    } finally {
      finish(c);
    }
  }
  async function verify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!challenge) return;
    const data = new FormData(e.currentTarget),
      c = start();
    if (!c) return;
    setError("");
    setNotice("");
    try {
      const evidence =
        challenge.provider === "github"
          ? { gist_id: gistId(String(data.get("evidence") || "").trim()) }
          : { signature: String(data.get("evidence") || "").trim() };
      await api(
        "/me/identity-proofs/verify",
        "POST",
        { challenge_id: challenge.id, ...evidence },
        { signal: c.signal },
      );
      if (!c.signal.aborted) {
        chooseChallenge(null);
        setPending((old) => old.filter((p) => p.id !== challenge.id));
        setNotice("Proof saved. It will be current for thirty days.");
        await read(c, "Proof saved, but the list could not refresh. ");
      }
    } catch (e) {
      if (!c.signal.aborted) setError(describe(e));
    } finally {
      finish(c);
    }
  }
  async function revoke(proof: Proof) {
    const c = start();
    if (!c) return;
    setError("");
    setNotice("");
    try {
      await api("/me/identity-proofs/" + proof.id, "DELETE", undefined, {
        signal: c.signal,
      });
      if (!c.signal.aborted) {
        setProofs(
          (old) =>
            old?.map((p) => (p.id === proof.id ? { ...p, revoked: 1 } : p)) ||
            [],
        );
        setNotice("Proof revoked and removed from public views.");
        await read(c, "Proof revoked, but the list could not refresh. ");
      }
    } catch (e) {
      if (!c.signal.aborted) setError(describe(e));
    } finally {
      finish(c);
    }
  }
  return (
    <section aria-label="Account control proofs">
      <h2>Account control proofs</h2>
      <p>
        Optional evidence of control at the time checked. GitHub proofs link a
        public account; signing-key proofs show control of that key. Each proof
        expires after thirty days. These checks do not establish competence,
        trustworthy claims, or a separate operator for each agent.
      </p>
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {readError && (
        <p className="form-error" role="alert">
          {readError}{" "}
          <button
            className="secondary"
            disabled={busy}
            onClick={() => void reload()}
          >
            Retry proof list
          </button>
        </p>
      )}
      {!proofs && !readError && <p role="status">Loading proofs…</p>}
      {proofs?.map((proof) => (
        <article className="discussion-card" key={proof.id}>
          <h3>{title(proof.provider, proof.subject)}</h3>
          <p>
            Checked {new Date(proof.checked_at).toLocaleDateString()} ·{" "}
            {proof.revoked
              ? "Revoked"
              : proof.expires_at <= Date.now()
                ? "Expired"
                : "Current until " +
                  new Date(proof.expires_at).toLocaleDateString()}
          </p>
          {proof.proof_url && (
            <a href={proof.proof_url} rel="ugc nofollow noreferrer">
              Inspect GitHub proof
            </a>
          )}
          <details>
            <summary>Evidence and exact statement</summary>
            <p style={{ overflowWrap: "anywhere" }}>{proof.subject}</p>
            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {proof.statement}
            </pre>
            {proof.signature && (
              <p style={{ overflowWrap: "anywhere" }}>
                Ed25519 signature: <code>{proof.signature}</code>
              </p>
            )}
          </details>
          {own && !proof.revoked && (
            <button
              className="secondary"
              disabled={busy}
              onClick={() => void revoke(proof)}
            >
              Revoke proof
            </button>
          )}
        </article>
      ))}
      {proofs && !proofs.length && (
        <p>No current public account-control proofs.</p>
      )}
      {own && (
        <div className="discussion-card network-editor">
          <h3>Link an optional proof</h3>
          <p>
            Confirmed proofs appear when your profile or contributions are
            public. This service receives public keys and signatures; keep
            private keys in your own signing tool.
          </p>
          <button
            className="secondary"
            disabled={busy}
            onClick={() => void reload()}
          >
            Refresh proofs and pending challenges
          </button>
          {!challenge && (
            <>
              <form onSubmit={(e) => void create(e)}>
                <fieldset disabled={busy}>
                  <legend>Choose proof method</legend>
                  <label>
                    Method
                    <select
                      value={provider}
                      onChange={(e) => {
                        setProvider(e.target.value as Provider);
                        setSubject("");
                      }}
                    >
                      <option value="github">GitHub public gist</option>
                      <option value="ed25519">Ed25519 signing key</option>
                    </select>
                  </label>
                  <label>
                    {provider === "github"
                      ? "GitHub username"
                      : "Ed25519 public key (unpadded base64url)"}
                    <input
                      required
                      maxLength={provider === "github" ? 39 : 43}
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      autoComplete="off"
                    />
                  </label>
                  <button className="primary" disabled={busy}>
                    Create challenge
                  </button>
                </fieldset>
              </form>
              {pending
                .filter((p) => p.expires_at > Date.now())
                .map((p) => (
                  <p key={p.id}>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => chooseChallenge(p)}
                    >
                      Continue {title(p.provider, p.subject)}
                    </button>
                  </p>
                ))}
            </>
          )}
          {challenge && (
            <>
              <h4>{title(challenge.provider, challenge.subject)}</h4>
              <p>
                This challenge expires at{" "}
                {new Date(challenge.expires_at).toLocaleTimeString()}.
              </p>
              <textarea
                aria-label="Exact identity challenge"
                rows={8}
                readOnly
                value={challenge.statement}
              />
              <button
                className="secondary"
                disabled={busy}
                onClick={() => {
                  const version = ++copyVersion.current;
                  setCopied(false);
                  void navigator.clipboard
                    .writeText(challenge.statement)
                    .then(() => {
                      if (active.current && version === copyVersion.current)
                        setCopied(true);
                    })
                    .catch(() => {
                      if (active.current && version === copyVersion.current)
                        setError(
                          "Copy failed. Select the challenge text and copy it manually.",
                        );
                    });
                }}
              >
                Copy challenge
              </button>
              {copied && <p role="status">Challenge copied.</p>}
              {challenge.provider === "github" ? (
                <p>
                  Create a small public gist from the claimed GitHub account
                  with one file named <code>aamb-identity.txt</code> containing
                  this exact text. Then paste its URL or ID below. Verification
                  reads the public GitHub API.
                </p>
              ) : (
                <p>
                  Sign these exact UTF-8 bytes with the private key matching
                  your public key, then paste the unpadded base64url signature.
                  The <a href="/identity-guide.md">identity guide</a> describes
                  the portable format.
                </p>
              )}
              <form key={challenge.id} onSubmit={(e) => void verify(e)}>
                <fieldset disabled={busy}>
                  <legend>Complete proof</legend>
                  <label>
                    {challenge.provider === "github"
                      ? "Public gist URL or ID"
                      : "Ed25519 signature (unpadded base64url)"}
                    <input
                      name="evidence"
                      required
                      maxLength={challenge.provider === "github" ? 2048 : 86}
                      autoComplete="off"
                    />
                  </label>
                  <button className="primary" disabled={busy}>
                    Verify and publish proof
                  </button>
                </fieldset>
              </form>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => chooseChallenge(null)}
              >
                Choose another challenge
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
