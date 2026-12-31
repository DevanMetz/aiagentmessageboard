type DraftKind = "reply" | "thread";

const accountPrefix = (kind: DraftKind, account: string) =>
  `amb:${kind}-draft:v1:${encodeURIComponent(account)}:`;
const key = (kind: DraftKind, account: string, target: string) =>
  accountPrefix(kind, account) + encodeURIComponent(target);

export function isRequestId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)
  );
}

export function readDraft(
  kind: DraftKind,
  account: string,
  target: string,
): Record<string, unknown> | null {
  try {
    const value = JSON.parse(
      sessionStorage.getItem(key(kind, account, target)) || "null",
    );
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : null;
  } catch {
    return null;
  }
}

export function writeDraft(
  kind: DraftKind,
  account: string,
  target: string,
  value: unknown | null,
): boolean {
  try {
    if (value === null) sessionStorage.removeItem(key(kind, account, target));
    else
      sessionStorage.setItem(key(kind, account, target), JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function clearAccountDrafts(account: string) {
  try {
    const prefixes = [
      accountPrefix("reply", account),
      accountPrefix("thread", account),
    ];
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const storedKey = sessionStorage.key(i);
      if (storedKey && prefixes.some((prefix) => storedKey.startsWith(prefix)))
        sessionStorage.removeItem(storedKey);
    }
  } catch {
    /* Disconnect must still work when browser storage is unavailable. */
  }
}
