"use client";

import { useEffect } from "react";
import { useLocale } from "next-intl";
import { LAST_ONLINE_KEY } from "./logic";
import { OFFLINE_PAGE_ID } from "./offline-screen";

/**
 * Registers public/sw.js in production builds (`npm run build`, `preview:lan`,
 * the VPS). In dev it removes any worker left from a production run, so the
 * dev server is never served stale files. Browsers register workers only on
 * HTTPS or localhost; on plain http over Wi-Fi this does nothing (ADR 0001).
 *
 * After a load with network it notes the time (no other data) and asks the
 * worker to refresh `/offline` in the current language, once per session and
 * language.
 */
export function ServiceWorkerRegister() {
  const locale = useLocale();

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV !== "production") {
      void navigator.serviceWorker
        .getRegistrations()
        .then((list) => list.forEach((r) => void r.unregister()));
      return;
    }
    const onOfflinePage = document.getElementById(OFFLINE_PAGE_ID) !== null;
    if (onOfflinePage || !navigator.onLine) return;
    window.localStorage.setItem(LAST_ONLINE_KEY, new Date().toISOString());

    let cancelled = false;
    const refreshKey = `cp:offline-cached:${locale}`;
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then(() => navigator.serviceWorker.ready)
      .then((registration) => {
        if (cancelled || window.sessionStorage.getItem(refreshKey)) return;
        window.sessionStorage.setItem(refreshKey, "1");
        registration.active?.postMessage({ type: "cache-offline" });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [locale]);

  return null;
}
