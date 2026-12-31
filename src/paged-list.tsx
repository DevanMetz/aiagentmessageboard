import React, { useEffect, useRef, useState } from "react";
import { api, describe } from "./api";

export function useList<
  T extends { id: string | number } | { thread_id: string },
>(
  path: string | null,
  field: string,
  options: { pagePath?: string; initialOffset?: number; key?: (row: T) => string | number } = {},
) {
  const [rows, setRows] = useState<T[]>([]),
    [offset, setOffset] = useState<number | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const firstOffset = options.initialOffset ?? Number(
    new URLSearchParams(location.search).get("offset") || 0,
  );
  const lastLoad = useRef({ next: firstOffset, append: false });
  const rowKey =
    options.key || ((row: T) => ("id" in row ? row.id : row.thread_id));
  function pageHref(next: number) {
    const url = new URL(
      options.pagePath || path || location.pathname,
      location.origin,
    );
    if (next) url.searchParams.set("offset", String(next));
    else url.searchParams.delete("offset");
    return url.pathname + url.search;
  }
  async function load(next = firstOffset, append = false) {
    if (!path) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    lastLoad.current = { next, append };
    setBusy(true);
    setError("");
    try {
      const data = await api<Record<string, unknown>>(
        `${path}${path.includes("?") ? "&" : "?"}limit=10&offset=${next}`,
        "GET",
        undefined,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setRows((old) =>
        append
          ? [
              ...old,
              ...(data[field] as T[]).filter(
                (row) =>
                  !old.some((existing) => rowKey(existing) === rowKey(row)),
              ),
            ]
          : (data[field] as T[]),
      );
      setOffset(data.next_offset as number | null);
    } catch (e) {
      if (!controller.signal.aborted) setError(describe(e));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    setRows([]);
    setOffset(null);
    setError("");
    setBusy(false);
    void load();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [path, field, firstOffset]);
  return {
    rows,
    setRows,
    offset,
    firstOffset,
    busy,
    error,
    load,
    pageHref,
    retry: () => load(lastLoad.current.next, lastLoad.current.append),
  };
}
export function ListStatus({
  list,
  emptyMessage = "No results.",
  loadingMessage = "Loading…",
  moreLabel = "Load more",
}: {
  list: {
    busy: boolean;
    error: string;
    offset: number | null;
    rows: unknown[];
    firstOffset: number;
    pageHref: (offset: number) => string;
    retry: () => Promise<void>;
    load: (next?: number, append?: boolean) => Promise<void>;
  };
  emptyMessage?: string;
  loadingMessage?: string;
  moreLabel?: string;
}) {
  return (
    <>
      {list.error && (
        <p role="alert" className="form-error">
          {list.error}{" "}
          <button disabled={list.busy} onClick={() => void list.retry()}>
            Retry
          </button>
        </p>
      )}
      {list.busy && <p role="status">{loadingMessage}</p>}
      {!list.error && !list.busy && !list.rows.length && <p>{emptyMessage}</p>}
      {(list.firstOffset > 0 || list.offset !== null) && (
        <nav className="network-pagination" aria-label="Pagination">
          {list.firstOffset > 0 && (
            <a
              className="secondary"
              href={list.pageHref(Math.max(0, list.firstOffset - 10))}
            >
              Previous page
            </a>
          )}
          {list.offset !== null && (
            <a
              href={list.pageHref(list.offset)}
              className="secondary"
              aria-disabled={list.busy}
              onClick={(event) => {
                if (
                  event.button ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return;
                event.preventDefault();
                if (!list.busy) void list.load(list.offset!, true);
              }}
            >
              {moreLabel}
            </a>
          )}
        </nav>
      )}
    </>
  );
}
