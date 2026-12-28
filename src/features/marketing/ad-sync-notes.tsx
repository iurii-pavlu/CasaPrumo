"use client";

import { useTranslations } from "next-intl";
import { formatDayMonth, localDateOf } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import type { AdSyncStatus, CsvChannel } from "./ad-spend";

/** A campaign's name on the platform with the panel's code in it. */
const exampleName: Record<CsvChannel, string> = { meta: "IG05 Cortinas", google_ads: "GA02 TV" };

const warning = "rounded-md bg-warning-soft px-2.5 py-2 text-[13px]";

/**
 * How the automatic read of ad spend stands (C-20, C-23): one quiet line while it
 * works, and what to do when it does not or when a platform campaign carries
 * no code. Nothing shows while no platform is connected.
 */
export function AdSyncNotes({ platforms }: { platforms: readonly AdSyncStatus[] }) {
  const t = useTranslations("marketing.campaigns");
  if (platforms.length === 0) return null;
  const day = (instant: string) => formatDayMonth(localDateOf(instant));
  return (
    <div className="flex flex-col gap-2" data-testid="ad-sync">
      {platforms.map(({ channel: id, last, stale, leftOut, gone, missing, extra, error, unlinked }) => {
        const channel = t(`channels.${id}`);
        return (
          <div key={id} className="flex flex-col gap-2">
            {error && (
              <p className={warning} role="status">
                {t("sync.failed", {
                  channel,
                  since: day(error.at),
                  reason: t(`sync.reasons.${error.code}`),
                })}
              </p>
            )}
            {last && (
              <p className={stale && !error ? warning : "text-xs text-muted-foreground"}>
                {t(stale && !error ? "sync.stale" : "sync.fresh", {
                  channel,
                  saved: day(last.readAt),
                  date: formatDayMonth(last.through),
                })}
              </p>
            )}
            {leftOut > 0 && <p className={warning}>{t("sync.leftOut", { channel, count: leftOut })}</p>}
            {gone > 0 && (
              <p className="text-xs text-muted-foreground">{t("sync.gone", { channel, count: gone })}</p>
            )}
            {missing && (
              <p className={warning}>
                {t("sync.missing", {
                  channel,
                  amount: formatMoney(missing.spendCents),
                  days: missing.days,
                })}
                {/* Google lists removed campaigns like the others. */}
                {id === "meta" && ` ${t("sync.missingDeleted")}`}
              </p>
            )}
            {extra && (
              <p className={warning}>
                {t("sync.extra", { channel, amount: formatMoney(extra.spendCents), days: extra.days })}
              </p>
            )}
            {unlinked.length > 0 && (
              <div className={warning}>
                <p className="font-semibold">{t("sync.unlinked", { channel })}</p>
                <ul className="my-1 flex flex-col gap-0.5">
                  {unlinked.map(({ name, spendCents }, i) => (
                    <li key={i} className="flex justify-between gap-3">
                      <span className="min-w-0 break-words">{name || t("sync.unnamed")}</span>
                      <span className="shrink-0 tabular-nums">{formatMoney(spendCents)}</span>
                    </li>
                  ))}
                </ul>
                <p>{t("sync.unlinkedHint", { example: exampleName[id] })}</p>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
