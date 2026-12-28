"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { SmallNValue } from "@/components/blocks/small-n-value";
import { useCityFilter } from "@/components/shell/city-filter";
import { useDemoRole } from "@/components/shell/demo-role";
import { ReadOnlyNote } from "@/components/shell/module-access";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { MarketingEvent } from "@/demo/marketing";
import { MIN_N } from "@/features/metrics/logic";
import { formatDayMonth } from "@/lib/dates";
import { canAccess } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { ChannelsPanel } from "./channels-panel";
import type { MarketingData, MarketingPeriod, PeriodId } from "./data";
import { EventsFeed } from "./events-feed";
import { PerOrder } from "./few-data";
import { channelRows, percent1, quoteShare, totals, type CityFilter, type MarketingChannel } from "./logic";

function Row({ label, value, testId }: { label: string; value: React.ReactNode; testId?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <b className="font-semibold tabular-nums" data-testid={testId}>
        {value}
      </b>
    </div>
  );
}

/** The period selector of S-16; one period (the demo) is only named. */
function PeriodPicker({
  periods,
  period,
  onChange,
}: {
  periods: readonly MarketingPeriod[];
  period: MarketingPeriod;
  onChange: (id: PeriodId) => void;
}) {
  const t = useTranslations("marketing");
  const days = { from: formatDayMonth(period.from), to: formatDayMonth(period.to) };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {periods.length > 1 && (
        <div role="group" aria-label={t("periodLabel")} className="flex gap-1 text-sm">
          {periods.map(({ id }) => (
            <button
              key={id}
              type="button"
              aria-pressed={id === period.id}
              onClick={() => onChange(id)}
              className={cn(
                "min-h-11 rounded-full px-3 whitespace-nowrap md:min-h-9",
                id === period.id ? "bg-ink font-semibold text-white" : "text-ink-soft",
              )}
            >
              {t(`periods.${id}`)}
            </button>
          ))}
        </div>
      )}
      <span className="text-sm text-ink-soft" data-testid="marketing-period">
        {periods.length > 1 ? t("periodDays", days) : t("period", days)}
      </span>
    </div>
  );
}

/** «Сайт · GA4»: the week's visits, or that there is no site to measure yet (C-24). */
function SiteFigures({ siteWeeks, city }: Pick<MarketingData, "siteWeeks"> & { city: CityFilter }) {
  const t = useTranslations("marketing");
  const locale = useLocale();
  if (siteWeeks === null)
    return (
      <div className="flex flex-col gap-1 text-sm" data-testid="no-site">
        <b className="font-semibold">{t("noSite")}</b>
        <span className="text-xs text-muted-foreground">{t("noSiteHint")}</span>
      </div>
    );
  const site = siteWeeks
    .filter((s) => city === "all" || s.cityId === city)
    .reduce(
      (a, s) => ({ visits: a.visits + s.visits, whatsappClicks: a.whatsappClicks + s.whatsappClicks }),
      { visits: 0, whatsappClicks: 0 },
    );
  const conversion = percent1(site.whatsappClicks, site.visits);
  return (
    <>
      <Row label={t("visits")} value={site.visits.toLocaleString(locale)} />
      <Row label={t("whatsappClicks")} value={site.whatsappClicks} />
      <Row
        label={t("siteConversion")}
        value={
          conversion === null ? "—" : `${conversion.toLocaleString(locale, { minimumFractionDigits: 1 })}%`
        }
      />
    </>
  );
}

/** Marketing (S-16, docs/mockups/Billboard.dc.html): city card, site card, events, channels. */
export function MarketingScreen({ data }: { data: MarketingData }) {
  const { periods, siteWeeks, feed } = data;
  const t = useTranslations("marketing");
  const tCities = useTranslations("cities");
  const tPortfolio = useTranslations("portfolio");
  const locale = useLocale();
  const [city] = useCityFilter();
  const [role] = useDemoRole();
  const [tab, setTab] = useState("channels");
  const [periodId, setPeriodId] = useState<PeriodId>(periods[0].id);
  const [channelFilter, setChannelFilter] = useState<MarketingChannel | null>(null);
  const [openEvent, setOpenEvent] = useState<MarketingEvent | null>(null);

  // A reload after a save may bring other periods (a sprint just begun or removed).
  const period = periods.find((p) => p.id === periodId) ?? periods[0];
  const cityLabel = tCities(city);
  const rows = channelRows(period.channels, city);
  const total = totals(rows);

  const openCampaigns = (channel: MarketingChannel | null) => {
    setChannelFilter(channel);
    if (channel) setTab("campaigns");
  };

  return (
    <ScreenState
      skeleton={
        <div className="grid gap-4 lg:grid-cols-[250px_300px_minmax(0,1fr)]">
          <SkeletonBlock className="h-80" />
          <SkeletonBlock className="h-96" />
          <SkeletonBlock className="h-72" />
        </div>
      }
      empty={{ text: t("empty") }}
      errorText={t("error")}
    >
      <div className="flex flex-col gap-3">
        <ReadOnlyNote page="marketing" />
        <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
          <Link
            href="/marketing/portfolio"
            className="text-sm font-semibold text-primary underline-offset-2 hover:underline"
            data-testid="open-portfolio"
          >
            {tPortfolio("title")}
          </Link>
          {canAccess(role, "partner-panel") && (
            <Link
              href="/partner-panel"
              className="text-sm font-semibold text-primary underline-offset-2 hover:underline"
              data-testid="open-contractor-panel"
            >
              {t("contractorPanel")}
            </Link>
          )}
          <PeriodPicker periods={periods} period={period} onChange={setPeriodId} />
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[250px_300px_minmax(0,1fr)]">
          <Card className="gap-3 p-4" data-testid="city-card">
            <CardLabel>{t(`cityPeriod.${period.id}`, { city: cityLabel })}</CardLabel>
            <Row label={t("leads")} value={total.leads} testId="city-leads" />
            <Row
              label={t("toQuote")}
              value={
                quoteShare(total) === null ? (
                  "—"
                ) : (
                  <SmallNValue numerator={total.quotes} denominator={total.leads} minN={MIN_N} />
                )
              }
              testId="city-to-quote"
            />
            <Row
              label={t("avgTicket")}
              value={<PerOrder cents={total.avgTicketCents} orders={total.orders} />}
              testId="city-ticket"
            />
            <Row
              label="CAC"
              value={<PerOrder cents={total.cacCents} orders={total.orders} />}
              testId="city-cac"
            />
            {(total.leads < MIN_N || total.orders < MIN_N) && (
              <p className="text-xs text-muted-foreground" data-testid="city-few">
                {t("cityFew", { orders: total.orders, min: MIN_N })}
              </p>
            )}
            <CardLabel className="mt-2">{t("siteTitle")}</CardLabel>
            <SiteFigures siteWeeks={siteWeeks} city={city} />
            {!data.onServer && (
              <Button size="touch" className="mt-1" onClick={() => toast(t("mapDemo"))}>
                {t("showOnMap")}
              </Button>
            )}
          </Card>

          <EventsFeed
            feed={feed}
            city={city}
            onOpenDemo={setOpenEvent}
            onOpenCampaigns={() => {
              setChannelFilter(null);
              setTab("campaigns");
            }}
          />

          <ChannelsPanel
            rows={rows}
            total={total}
            period={period}
            city={city}
            cityLabel={cityLabel}
            tab={tab}
            onTabChange={setTab}
            channelFilter={channelFilter}
            onChannelFilter={openCampaigns}
            data={data}
          />
        </div>

        <Drawer
          open={openEvent !== null}
          onOpenChange={(open) => !open && setOpenEvent(null)}
          title={openEvent?.record.title[locale] ?? ""}
          description={openEvent?.title[locale]}
        >
          {openEvent && (
            <div className="flex flex-col gap-4 px-4 pb-4" data-testid="event-record">
              <dl className="flex flex-col gap-2.5 text-sm">
                {openEvent.record.rows.map((r) => (
                  <div
                    key={r.label[locale]}
                    className="flex justify-between gap-4 border-b border-border pb-2"
                  >
                    <dt className="text-muted-foreground">{r.label[locale]}</dt>
                    <dd className="text-right font-medium">{r.value[locale]}</dd>
                  </div>
                ))}
              </dl>
              {openEvent.type === "complaint" && (
                <Button variant="whatsapp" size="touch" onClick={() => toast(t("whatsappDemo"))}>
                  {t("actions.writeWhatsapp")}
                </Button>
              )}
              {openEvent.type === "risk" && (
                <Button size="touch" onClick={() => toast(t("reviewRequestsDemo"))}>
                  {t("copyReviewText")}
                </Button>
              )}
            </div>
          )}
        </Drawer>
      </div>
    </ScreenState>
  );
}
