"use client";

import { useEffect, useSyncExternalStore } from "react";
import Image from "next/image";
import { useFormatter, useTranslations } from "next-intl";
import { RotateCw, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LAST_ONLINE_KEY, parseLastOnline } from "./logic";

/** Marks the page so the worker registration does not count this load as "online". */
export const OFFLINE_PAGE_ID = "cp-offline";

const noop = () => () => undefined;

/**
 * S-30. Shown by the service worker in place of any page that could not load.
 * It shows no client, order or money data by design (nothing of it is kept on
 * the device); it says when the app last loaded with network and reloads
 * itself once the network is back.
 */
export function OfflineScreen() {
  const t = useTranslations("pwa.offline");
  const format = useFormatter();
  const stored = useSyncExternalStore(
    noop,
    () => window.localStorage.getItem(LAST_ONLINE_KEY),
    () => null,
  );
  const lastOnline = parseLastOnline(stored);

  useEffect(() => {
    const reload = () => window.location.reload();
    // Phones do not always fire `online`, so also ask the server every few seconds.
    // HEAD is never answered by the service worker, so only a real network says yes.
    const probe = window.setInterval(() => {
      if (!navigator.onLine) return;
      fetch(window.location.href, { method: "HEAD", cache: "no-store" })
        .then((res) => res.ok && reload())
        .catch(() => undefined);
    }, 4000);
    window.addEventListener("online", reload);
    return () => {
      window.clearInterval(probe);
      window.removeEventListener("online", reload);
    };
  }, []);

  return (
    <main
      id={OFFLINE_PAGE_ID}
      className="flex min-h-dvh flex-col items-center justify-center gap-5 bg-page px-6 text-center text-ink"
    >
      <Image src="/icons/icon-192.png" alt="" width={48} height={48} className="rounded-xl" />
      <span className="flex size-16 items-center justify-center rounded-full bg-surface">
        <WifiOff className="size-8" aria-hidden="true" />
      </span>
      <div className="flex max-w-sm flex-col gap-2">
        <h1 className="text-2xl font-bold" data-testid="offline-title">
          {t("title")}
        </h1>
        {lastOnline && (
          <p className="text-sm font-semibold" data-testid="offline-last-online">
            {t("lastOnline", {
              time: format.dateTime(lastOnline, {
                day: "2-digit",
                month: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              }),
            })}
          </p>
        )}
        <p className="text-sm text-ink-soft">{t("body")}</p>
        <p className="text-sm text-ink-soft">{t("autoRetry")}</p>
      </div>
      <Button size="touch" onClick={() => window.location.reload()} className="min-w-48">
        <RotateCw aria-hidden="true" />
        {t("retry")}
      </Button>
    </main>
  );
}
