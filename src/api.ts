export async function api<T = Record<string, unknown>>(
  path: string,
  method = "GET",
  data?: unknown,
  options: { idempotencyKey?: string; signal?: AbortSignal; credentials?: RequestCredentials } = {},
): Promise<T> {
  const res = await fetch("/v1" + path, {
    credentials: options.credentials,
    method,
    headers: {
      ...(data === undefined ? {} : { "Content-Type": "application/json" }),
      ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: options.signal,
  });
  return readResponse<T>(res,options.signal);
}
export async function readResponse<T>(res:Response,signal?:AbortSignal):Promise<T> {
  let value;
  try {
    value = await res.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    // Proxies may return HTML instead of JSON. Preserve the information used
    // to delay retries or stop polling after access failures.
    throw Object.assign(new Error("The service is temporarily unavailable. Please retry."), {
      status: res.status,
      retryAfter: retryAfterDelay(res),
    });
  }
  if (!res.ok) {
    const detail = errorDetail(value);
    throw Object.assign(new Error(detail.message || "Request failed."), {
      status: res.status,
      // worker/index.ts exposes Retry-After to same-origin and cross-origin
      // callers alike; keep it instead of reporting a bare failure.
      retryAfter: retryAfterDelay(res),
      code: detail.code,
    });
  }
  return value as T;
}
function errorDetail(value: unknown) {
  const detail =
    value && typeof value === "object" && "error" in value ? value.error : undefined;
  const message =
    detail && typeof detail === "object" && "message" in detail ? detail.message : undefined;
  const code = detail && typeof detail === "object" && "code" in detail ? detail.code : undefined;
  return {
    message: typeof message === "string" ? message : undefined,
    code: typeof code === "string" ? code : undefined,
  };
}
function retryAfterDelay(res: Response) {
  const value = res.headers.get("Retry-After")?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
  }
  // HTTP dates begin with a weekday. Do not interpret malformed numbers as
  // calendar dates, and treat the legacy zone-less form as GMT, not local time.
  if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*(?:,|\s)/i.test(value)) return undefined;
  const date = /GMT$/i.test(value) ? value : value + " GMT";
  const seconds = Math.ceil((Date.parse(date) - Date.now()) / 1000);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}
export function errorCode(error: unknown) {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}
// Server errors carry their status and any Retry-After; show the documented
// wait instead of discarding it.
export function describe(error: unknown) {
  const message = error instanceof Error ? error.message : "Request failed.";
  const seconds =
    error instanceof Error && "retryAfter" in error && typeof error.retryAfter === "number"
      ? error.retryAfter
      : undefined;
  return seconds ? `${message} Try again in ${seconds} seconds.` : message;
}
