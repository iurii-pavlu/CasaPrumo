"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { EventCard } from "@/components/blocks/event-card";
import { Drawer } from "@/components/blocks/drawer";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useCityFilter } from "@/components/shell/city-filter";
import { useDemoRole } from "@/components/shell/demo-role";
import { ReadOnlyNote } from "@/components/shell/module-access";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { ChannelId, MarketingEvent } from "@/demo/marketing";
import { formatDayParts } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import { canAccess } from "@/lib/permissions";
import { ChannelsPanel } from "./channels-panel";
import type { MarketingData } from "./data";
import { channelRows, percent1, totals } from "./logic";

const actionKey = {
  lead: "openLead",
  pix: "openOrder",
  risk: "prepareReviewRequests",
  review: "openReview",
  complaint: "writeWhatsapp",
} as const;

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

/** Marketing (S-16, docs/mockups/Billboard.dc.html): city card, site card, events, channels. */
export function MarketingScreen({ data }: { data: MarketingData }) {
  const { channelWeeks, siteWeeks, events: marketingEvents, period: marketingPeriod } = data;
  const t = useTranslations("marketing");
  const tCities = useTranslations("cities");
  const tPortfolio = useTranslations("portfolio");
  const locale = useLocale();
  const [city] = useCityFilter();
  const [role] = useDemoRole();
  const [tab, setTab] = useState("channels");
  const [channelFilter, setChannelFilter] = useState<ChannelId | null>(null);
  const [openEvent, setOpenEvent] = useState<MarketingEvent | null>(null);

  const cityLabel = tCities(city);
  const rows = channelRows(channelWeeks, city);
  const total = totals(rows);
  const site = siteWeeks
    .filter((s) => city === "all" || s.cityId === city)
    .reduce(
      (a, s) => ({ visits: a.visits + s.visits, whatsappClicks: a.whatsappClicks + s.whatsappClicks }),
      {
        visits: 0,
        whatsappClicks: 0,
      },
    );
  const siteConversion = percent1(site.whatsappClicks, site.visits);
  const events = marketingEvents.filter((e) => city === "all" || e.cityId === null || e.cityId === city);
  const from = formatDayParts(marketingPeriod.from, locale).date;
  const to = formatDayParts(marketingPeriod.to, locale).date;

  const openCampaigns = (channel: ChannelId | null) => {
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
          <span className="text-sm text-ink-soft" data-testid="marketing-period">
            {t("period", { from, to })}
          </span>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[250px_300px_minmax(0,1fr)]">
          <Card className="gap-3 p-4" data-testid="city-card">
            <CardLabel>{t("cityWeek", { city: cityLabel })}</CardLabel>
            <Row label={t("leads")} value={total.leads} testId="city-leads" />
            <Row
              label={t("toQuote")}
              value={total.leads > 0 ? `${Math.round((total.quotes / total.leads) * 100)}%` : "—"}
            />
            <Row
              label={t("avgTicket")}
              value={total.avgTicketCents ? formatMoneyWhole(total.avgTicketCents) : "—"}
            />
            <Row
              label="CAC"
              value={total.cacCents ? formatMoneyWhole(total.cacCents) : "—"}
              testId="city-cac"
            />
            <CardLabel className="mt-2">{t("siteTitle")}</CardLabel>
            <Row label={t("visits")} value={site.visits.toLocaleString(locale)} />
            <Row label={t("whatsappClicks")} value={site.whatsappClicks} />
            <Row
              label={t("siteConversion")}
              value={
                siteConversion === null
                  ? "—"
                  : `${siteConversion.toLocaleString(locale, { minimumFractionDigits: 1 })}%`
              }
            />
            <Button size="touch" className="mt-1" onClick={() => toast(t("mapDemo"))}>
              {t("showOnMap")}
            </Button>
          </Card>

          <section className="flex flex-col gap-2.5" aria-labelledby="marketing-events">
            <h2 id="marketing-events" className="text-base font-bold">
              {t("events")}
            </h2>
            {events.map((e) => (
              <EventCard
                key={e.id}
                type={e.type}
                when={formatDayParts(e.date, locale).date}
                text={e.title[locale]}
                detail={e.detail[locale]}
                action={{ label: t(`actions.${actionKey[e.type]}`), onClick: () => setOpenEvent(e) }}
              />
            ))}
          </section>

          <ChannelsPanel
            rows={rows}
            total={total}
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
