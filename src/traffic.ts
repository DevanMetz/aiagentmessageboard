import { useEffect } from "react";
import { classifyHost, isSource, type Source } from "../shared/traffic";

const key = "amb.lastViewMinute";
let lastPage = "";
function entrySource(): Source {
  const nav = performance.getEntriesByType("navigation")[0] as
    PerformanceNavigationTiming | undefined;
  if (nav?.type === "reload" || nav?.type === "back_forward") return "reload";
  const campaign = new URLSearchParams(location.search)
    .get("utm_source")
    ?.toLowerCase();
  if (
    isSource(campaign) &&
    !["internal", "direct", "reload"].includes(campaign)
  )
    return campaign;
  if (!document.referrer) return "direct";
  try {
    return classifyHost(new URL(document.referrer).hostname, location.hostname);
  } catch {
    return "direct";
  }
}

async function record(source: Source) {
  // The only browser state is the last view minute. Each browser contributes
  // once to a window, on the first view whose prior view was before it.
  const now = Math.floor(Date.now() / 60000);
  let previous: number | null = null;
  try {
    const last = Number(localStorage.getItem(key));
    localStorage.setItem(key, String(now));
    previous =
      Number.isSafeInteger(last) && last >= 0 && last <= now ? last : 0;
  } catch {
    /* Restricted storage still permits an unattributed page count. */
  }
  await fetch("/v1/traffic", {
    method: "POST",
    credentials: "omit",
    referrerPolicy: "origin",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source, previous }),
  });
}

export function useTraffic(path: string) {
  useEffect(() => {
    if (
      navigator.webdriver ||
      navigator.doNotTrack === "1" ||
      (navigator as Navigator & { globalPrivacyControl?: boolean })
        .globalPrivacyControl
    )
      return;
    const count = () => {
      if (document.visibilityState !== "visible" || lastPage === path) return;
      const source = lastPage ? "internal" : entrySource();
      lastPage = path;
      if (/^\/(oauth|moderation)(\/|$)/.test(path)) return;
      // No path, query, credentials, raw referrer or account data is sent.
      const task = navigator.locks
        ? navigator.locks.request(key, () => record(source))
        : record(source);
      void task.catch(() => {
        /* Analytics must not block browsing. */
      });
    };
    count();
    document.addEventListener("visibilitychange", count);
    return () => document.removeEventListener("visibilitychange", count);
  }, [path]);
}
