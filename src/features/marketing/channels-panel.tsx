"use client";

import { useLocale, useTranslations } from "next-intl";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { SmallNValue } from "@/components/blocks/small-n-value";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { socialWeek } from "@/demo/marketing";
import { MIN_N } from "@/features/metrics/logic";
import { formatDayMonth, localDateOf } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import { campaignChannelOf, hasCampaigns } from "./campaign-logic";
import { CampaignsTab } from "./campaigns-tab";
import type { MarketingData, MarketingPeriod } from "./data";
import {
  lateSpend,
  quoteShare,
  ratiosOf,
  type ChannelRow,
  type ChannelTotals,
  type CityFilter,
  type MarketingChannel,
} from "./logic";
import { useCampaigns } from "./use-campaigns";

const dash = "—";
/** Fewer than MIN_N leads or orders behind a figure (docs/BACKEND.md §20.1). */
const grey = "text-muted-foreground";

interface Props {
  rows: ChannelRow[];
  total: ChannelTotals;
  period: MarketingPeriod;
  city: CityFilter;
  cityLabel: string;
  tab: string;
  onTabChange: (tab: string) => void;
  channelFilter: MarketingChannel | null;
  onChannelFilter: (channel: MarketingChannel | null) => void;
  data: MarketingData;
}

/** Right column of S-16: Каналы · Кампании · Соцсети. A channel opens its campaigns. */
export function ChannelsPanel(props: Props) {
  const { rows, total, period, city, cityLabel, tab, onTabChange, channelFilter, onChannelFilter, data } =
    props;
  // Held here, above the tabs: a closed tab forgets its state, the demo's new campaign must not go with it.
  const campaigns = useCampaigns(data);
  const t = useTranslations("marketing");
  const locale = useLocale();
  const money = (cents: number | null) => (cents === null ? dash : formatMoneyWhole(cents));
  const ratio = (value: number | null) =>
    value === null
      ? dash
      : value.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  /** The share of leads with a quote; only the counts when more quotes were sent than leads came. */
  const toQuote = (r: Pick<ChannelRow, "quotes" | "leads">) => {
    if (quoteShare(r) !== null)
      return <SmallNValue numerator={r.quotes} denominator={r.leads} minN={MIN_N} stacked />;
    return r.quotes > 0 ? <span className={grey}>{t("quotesOnly", { count: r.quotes })}</span> : dash;
  };
  /** Spend, with what is not in it: days not entered yet, and campaigns of every city. */
  const spend = (r: Pick<ChannelRow, "spendCents" | "sharedSpendCents" | "spendThrough">) => {
    const late = lateSpend(r.spendThrough, period.to, localDateOf(new Date()));
    return (
      <span className="flex flex-col items-end">
        {money(r.spendCents)}
        {data.onServer && late && (
          <span className="text-xs text-warning">{t("spendLate", { date: formatDayMonth(late) })}</span>
        )}
        {r.sharedSpendCents > 0 && (
          <span className="text-xs whitespace-normal text-muted-foreground">
            {t("sharedSpend", { amount: formatMoneyWhole(r.sharedSpendCents) })}
          </span>
        )}
      </span>
    );
  };
  const drillsDown = (channel: MarketingChannel) =>
    hasCampaigns(channel) && campaigns.rows.some((c) => c.channel === campaignChannelOf(channel));

  const channelColumns: Column<ChannelRow>[] = [
    {
      id: "channel",
      header: t("table.channel"),
      cell: (r) =>
        drillsDown(r.channel) ? (
          <button
            type="button"
            className="min-w-36 text-left font-medium whitespace-normal underline-offset-2 hover:underline"
            onClick={() => onChannelFilter(r.channel)}
          >
            {t(`channels.${r.channel}`)}
          </button>
        ) : (
          <span className="inline-block min-w-36 font-medium whitespace-normal">
            {t(`channels.${r.channel}`)}
          </span>
        ),
    },
    {
      id: "spend",
      header: t("table.spend"),
      align: "right",
      sortValue: (r) => r.spendCents,
      cell: spend,
    },
    {
      id: "leads",
      header: t("table.leads"),
      align: "right",
      sortValue: (r) => r.leads,
      cell: (r) => r.leads,
    },
    {
      id: "quotes",
      header: t("table.toQuote"),
      align: "right",
      cell: toQuote,
    },
    {
      id: "orders",
      header: t("table.orders"),
      align: "right",
      sortValue: (r) => r.orders,
      cell: (r) => r.orders,
    },
    {
      id: "revenue",
      header: t("table.revenue"),
      align: "right",
      sortValue: (r) => r.revenueCents,
      cell: (r) => money(r.revenueCents),
    },
    {
      id: "cac",
      header: "CAC",
      align: "right",
      cell: (r) => <span className={cn(r.orders < MIN_N && grey)}>{money(ratiosOf(r).cacCents)}</span>,
    },
    {
      id: "roas",
      header: "ROAS",
      align: "right",
      cell: (r) => {
        const value = ratiosOf(r).roas;
        return (
          <span className={cn(value === 0 ? "text-destructive" : r.orders < MIN_N && grey)}>
            {ratio(value)}
          </span>
        );
      },
    },
  ];

  type SocialRow = (typeof socialWeek)[number];
  const socialColumns: Column<SocialRow>[] = [
    {
      id: "network",
      header: t("table.network"),
      cell: (s) => <span className="font-medium">{t(`social.${s.network}`)}</span>,
    },
    { id: "posts", header: t("table.posts"), align: "right", cell: (s) => s.posts },
    {
      id: "reach",
      header: t("table.reach"),
      align: "right",
      sortValue: (s) => s.reach,
      cell: (s) => s.reach.toLocaleString(locale),
    },
    { id: "visits", header: t("table.profileVisits"), align: "right", cell: (s) => s.profileVisits },
    {
      id: "dialogs",
      header: t("table.dialogs"),
      align: "right",
      sortValue: (s) => s.dialogs,
      cell: (s) => s.dialogs,
    },
  ];

  return (
    <Tabs
      value={tab}
      onValueChange={onTabChange}
      className="min-w-0 gap-3 rounded-xl border border-border bg-card p-3 text-[13px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabsList>
          <TabsTrigger value="channels">{t("tabs.channels")}</TabsTrigger>
          <TabsTrigger value="campaigns">{t("tabs.campaigns")}</TabsTrigger>
          <TabsTrigger value="social">{t("tabs.social")}</TabsTrigger>
        </TabsList>
        <DiscussButton topic={t("discussChannels", { city: cityLabel })} />
      </div>

      <TabsContent value="channels" className="overflow-x-auto" data-testid="channels-table">
        <DataTable
          columns={channelColumns}
          rows={rows}
          rowKey={(r) => r.channel}
          totals={{
            channel: (
              <span className="inline-block min-w-36 whitespace-normal">
                {t("table.total", { city: cityLabel })}
              </span>
            ),
            spend: spend(total),
            leads: total.leads,
            quotes: toQuote(total),
            orders: total.orders,
            revenue: money(total.revenueCents),
            cac: money(total.cacCents),
            roas: ratio(total.roas),
          }}
          footnote={[
            t(data.onServer ? "footnoteLive" : "footnote", { min: MIN_N }),
            total.sharedSpendCents > 0 && t("sharedNote"),
          ]
            .filter(Boolean)
            .join(" ")}
        />
      </TabsContent>

      <TabsContent
        value="campaigns"
        className="flex flex-col gap-2 overflow-x-auto"
        data-testid="campaigns-table"
      >
        <CampaignsTab
          data={data}
          campaigns={campaigns}
          period={period}
          city={city}
          channelFilter={channelFilter}
          onClearFilter={() => onChannelFilter(null)}
        />
      </TabsContent>

      <TabsContent value="social" className="overflow-x-auto" data-testid="social-table">
        {data.socialWeek === null ? (
          <p className="py-6 text-center text-muted-foreground">{t("noSocial")}</p>
        ) : (
          <DataTable
            columns={socialColumns}
            rows={data.socialWeek}
            rowKey={(s) => s.network}
            footnote={t("socialNote")}
          />
        )}
      </TabsContent>
    </Tabs>
  );
}
