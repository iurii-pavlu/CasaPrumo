"use client";

import { useLocale, useTranslations } from "next-intl";
import type { CityId } from "@/demo/types";
import { MIN_N } from "@/features/metrics/logic";
import { formatDayMonth, localDateOf } from "@/lib/dates";
import { percent1 } from "./logic";
import { isUnsettled, siteFigures, UNSETTLED_DAYS, type SiteTraffic } from "./site-traffic";

const warning = "rounded-md bg-warning-soft px-2.5 py-2 text-[13px]";
const quiet = "text-xs text-muted-foreground";

function Row({ label, value, testId }: { label: string; value: React.ReactNode; testId: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <b className="font-semibold tabular-nums" data-testid={testId}>
        {value}
      </b>
    </div>
  );
}

/**
 * «Сайт · Google Analytics 4» of Marketing (C-24): visits, presses of the
 * WhatsApp button and what came from AI assistants in the period, how fresh
 * that is, and why it stopped if it did. Without a site it says so. A figure
 * that is not known is a dash, never a zero.
 */
export function SiteFigures({
  site,
  city,
  from,
  to,
}: {
  /** Null: there is no site to measure yet. */
  site: SiteTraffic | null;
  city: CityId | "all";
  /** The days of the period, both included. */
  from: string;
  to: string;
}) {
  const t = useTranslations("marketing");
  const locale = useLocale();
  if (site === null)
    return (
      <div className="flex flex-col gap-1 text-sm" data-testid="no-site">
        <b className="font-semibold">{t("site.none")}</b>
        <span className={quiet}>{t("site.noneHint")}</span>
      </div>
    );

  const { sync, days } = site;
  const day = (instant: string) => formatDayMonth(localDateOf(instant));
  const figures = siteFigures(days, { from, to }, city);
  const count = (value: number | null | undefined) => (value == null ? "—" : value.toLocaleString(locale));
  const conversion = figures && percent1(figures.whatsappClicks ?? 0, figures.clickSessions);
  const few = figures !== null && figures.clickSessions < MIN_N;
  const unsettled = figures !== null && sync?.last && isUnsettled(to, sync.last.through);
  return (
    <div className="flex flex-col gap-3" data-testid="site-figures">
      <Row label={t("visits")} value={count(figures?.sessions)} testId="site-visits" />
      <Row label={t("whatsappClicks")} value={count(figures?.whatsappClicks)} testId="site-clicks" />
      <Row
        label={t("siteConversion")}
        testId="site-conversion"
        value={
          conversion === null || figures?.whatsappClicks == null ? (
            "—"
          ) : (
            <span
              className={few ? "text-muted-foreground/70" : undefined}
              title={few ? t("site.few", { min: MIN_N }) : undefined}
            >
              {conversion.toLocaleString(locale, { minimumFractionDigits: 1 })}%
            </span>
          )
        }
      />
      <Row label={t("site.ai")} value={count(figures?.aiSessions)} testId="site-ai" />
      {figures?.aiSessions != null && <p className={quiet}>{t("site.aiHint")}</p>}
      {figures !== null && figures.whatsappClicks === null && <p className={quiet}>{t("site.noClicks")}</p>}
      {city !== "all" && days.some((d) => d.cityId === null) && <p className={quiet}>{t("site.whole")}</p>}

      {sync?.error && (
        <p className={warning} role="status">
          {t("site.failed", { since: day(sync.error.at), reason: t(`site.reasons.${sync.error.code}`) })}
        </p>
      )}
      {sync?.last && (
        <p className={sync.stale && !sync.error ? warning : quiet} data-testid="site-fresh">
          {t(sync.stale && !sync.error ? "site.stale" : "site.fresh", {
            saved: day(sync.last.readAt),
            date: formatDayMonth(sync.last.through),
          })}
          {unsettled && ` ${t("site.unsettled", { days: UNSETTLED_DAYS })}`}
        </p>
      )}
      {sync?.last && days.length === 0 && <p className={warning}>{t("site.empty")}</p>}
      {sync !== null && sync.leftOut > 0 && (
        <p className={warning}>{t("site.leftOut", { count: sync.leftOut })}</p>
      )}
      {sync === null && days.some((d) => d.cityId === null) && <p className={quiet}>{t("site.off")}</p>}
    </div>
  );
}
