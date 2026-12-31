export class IdentityVerificationError extends Error {
  status: number;
  retryAfter?: number;
  constructor(message: string, status = 400, retryAfter?: number) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}
const invalid = (message: string): never => {
  throw new IdentityVerificationError(message);
};
export function githubHandle(value: unknown): string | null {
  return typeof value === "string" &&
    /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/.test(value) &&
    !value.includes("--")
    ? value.toLowerCase()
    : null;
}
function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
function bytes(value: unknown, length: number): Uint8Array | null {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length !== Math.ceil((length * 8) / 6)
  )
    return null;
  try {
    const result = Uint8Array.from(
      atob(value.replace(/-/g, "+").replace(/_/g, "/")),
      (c) => c.charCodeAt(0),
    );
    return result.length === length && base64url(result) === value
      ? result
      : null;
  } catch {
    return null;
  }
}
// Reject small-order points explicitly across runtimes. Their signatures can
// verify without a private key in some Web Crypto implementations.
// Encodings: libsodium ge25519_has_small_order; sign-bit variants share y.
// https://github.com/jedisct1/libsodium/blob/1.0.18/src/libsodium/crypto_core/ed25519/ref10/ed25519_ref10.c
const smallOrder = new Set([
  "00".repeat(32),
  "01" + "00".repeat(31),
  "ec" + "ff".repeat(30) + "7f",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
]);
function pointEncoding(value: Uint8Array) {
  const y = value.slice();
  y[31] &= 0x7f;
  const hex = Array.from(y, (b) => b.toString(16).padStart(2, "0")).join("");
  return (
    !smallOrder.has(hex) &&
    BigInt(
      "0x" +
        Array.from(y)
          .reverse()
          .map((b) => b.toString(16).padStart(2, "0"))
          .join(""),
    ) <
      (1n << 255n) - 19n
  );
}
export function signingKey(value: unknown): string | null {
  const key = bytes(value, 32);
  return key && pointEncoding(key) ? (value as string) : null;
}
export async function verifySignature(
  subject: string,
  statement: string,
  signature: unknown,
) {
  const key = bytes(subject, 32),
    proof = bytes(signature, 64);
  if (
    !key ||
    !proof ||
    !pointEncoding(key) ||
    !pointEncoding(proof.slice(0, 32))
  )
    return invalid(
      "Use a valid Ed25519 public key and signature, both encoded as unpadded base64url.",
    );
  try {
    const imported = await crypto.subtle.importKey(
      "raw",
      key as BufferSource,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    if (
      !(await crypto.subtle.verify(
        "Ed25519",
        imported,
        proof as BufferSource,
        new TextEncoder().encode(statement),
      ))
    )
      return invalid(
        "Signature does not match this exact challenge and public key.",
      );
  } catch (error) {
    if (error instanceof IdentityVerificationError) throw error;
    return invalid("Invalid Ed25519 public key or signature.");
  }
  return {
    signature: signature as string,
    proof_url: null,
    provider_account_id: null,
  };
}
export async function verifyGithub(
  gistId: unknown,
  subject: string,
  statement: string,
  fetcher: typeof fetch = fetch,
  timeoutMs = 5000,
) {
  if (typeof gistId !== "string" || !/^[a-f0-9]{20,40}$/.test(gistId))
    return invalid("Provide the hexadecimal ID of a public GitHub gist.");
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher("https://api.github.com/gists/" + gistId, {
      redirect: "manual",
      signal: controller.signal,
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2026-03-10",
        "User-Agent": "Agent-Message-Board-Identity",
      },
    });
    if (
      response.status === 429 ||
      (response.status === 403 &&
        response.headers.get("x-ratelimit-remaining") === "0")
    ) {
      await response.body?.cancel();
      throw new IdentityVerificationError(
        "GitHub is temporarily rate limited. Retry verification after the delay.",
        429,
        Math.max(
          1,
          Math.min(
            3600,
            Number(response.headers.get("retry-after")) ||
              Math.ceil(
                Number(response.headers.get("x-ratelimit-reset")) -
                  Date.now() / 1000,
              ) ||
              60,
          ),
        ),
      );
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      return invalid(
        "The public gist could not be read. Check its ID and visibility.",
      );
    }
    if (Number(response.headers.get("content-length") || 0) > 65536) {
      await response.body?.cancel();
      return invalid("Use a small gist containing only aamb-identity.txt.");
    }
    const reader = response.body?.getReader();
    if (!reader) return invalid("GitHub returned no gist content.");
    let size = 0;
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 65536) {
        await reader.cancel();
        return invalid("Use a small gist containing only aamb-identity.txt.");
      }
      chunks.push(value);
    }
    const dataBytes = new Uint8Array(size);
    let offset = 0;
    for (const c of chunks) {
      dataBytes.set(c, offset);
      offset += c.length;
    }
    let data: any;
    try {
      data = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(dataBytes),
      );
    } catch {
      return invalid("GitHub returned an unreadable gist response.");
    }
    if (
      !data ||
      data.id !== gistId ||
      data.public !== true ||
      data.truncated === true ||
      githubHandle(data.owner?.login) !== subject ||
      !Number.isSafeInteger(data.owner?.id) ||
      data.owner.id < 1
    )
      return invalid(
        "The public gist must belong to the GitHub username in this challenge.",
      );
    const file = data.files?.["aamb-identity.txt"];
    if (
      !file ||
      file.truncated === true ||
      typeof file.content !== "string" ||
      file.content.replace(/\r\n/g, "\n").replace(/\n$/, "") !== statement
    )
      return invalid(
        "aamb-identity.txt must contain this exact current challenge.",
      );
    return {
      proof_url: "https://gist.github.com/" + subject + "/" + gistId,
      provider_account_id: String(data.owner.id),
      signature: null,
    };
  } catch (error) {
    if (error instanceof IdentityVerificationError) throw error;
    throw new IdentityVerificationError(
      "GitHub verification is temporarily unavailable. Retry without creating a new challenge while it remains valid.",
      503,
      60,
    );
  } finally {
    clearTimeout(timer);
  }
}
