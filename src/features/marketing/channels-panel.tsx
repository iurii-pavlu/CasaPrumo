"use client";

import { useLocale, useTranslations } from "next-intl";
import { X } from "lucide-react";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { SmallNValue } from "@/components/blocks/small-n-value";
import { StatusChip } from "@/components/blocks/status-chip";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Campaign, ChannelId } from "@/demo/marketing";
import { formatMoneyWhole } from "@/lib/format";
import type { MarketingData } from "./data";
import { cac, roas, type ChannelRow, type ChannelTotals, type CityFilter } from "./logic";

/** Percentages below this many leads are greyed (docs/BACKEND.md min_n, demo value). */
const MIN_N = 5;
const dash = "—";

interface Props {
  rows: ChannelRow[];
  total: ChannelTotals;
  city: CityFilter;
  cityLabel: string;
  tab: string;
  onTabChange: (tab: string) => void;
  channelFilter: ChannelId | null;
  onChannelFilter: (channel: ChannelId | null) => void;
  campaigns: readonly Campaign[];
  socialWeek: MarketingData["socialWeek"];
}

/** Right column of S-16: Каналы · Кампании · Соцсети. A channel opens its campaigns. */
export function ChannelsPanel(props: Props) {
  const {
    rows,
    total,
    city,
    cityLabel,
    tab,
    onTabChange,
    channelFilter,
    onChannelFilter,
    campaigns,
    socialWeek,
  } = props;
  const t = useTranslations("marketing");
  const locale = useLocale();
  const money = (cents: number | null) => (cents === null ? dash : formatMoneyWhole(cents));
  const ratio = (value: number | null) =>
    value === null
      ? dash
      : value.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  const channelColumns: Column<ChannelRow>[] = [
    {
      id: "channel",
      header: t("table.channel"),
      cell: (r) =>
        r.spendCents !== null ? (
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
      cell: (r) => money(r.spendCents),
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
      cell: (r) =>
        r.leads > 0 ? <SmallNValue numerator={r.quotes} denominator={r.leads} minN={MIN_N} stacked /> : dash,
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
    { id: "cac", header: "CAC", align: "right", cell: (r) => money(cac(r.spendCents, r.orders)) },
    {
      id: "roas",
      header: "ROAS",
      align: "right",
      cell: (r) => {
        const value = roas(r.revenueCents, r.spendCents);
        return <span className={value === 0 ? "text-destructive" : undefined}>{ratio(value)}</span>;
      },
    },
  ];

  const shownCampaigns = campaigns.filter(
    (c) => (city === "all" || c.cityId === city) && (channelFilter === null || c.channel === channelFilter),
  );
  const campaignColumns: Column<Campaign>[] = [
    { id: "code", header: t("table.code"), cell: (c) => <span className="font-mono text-xs">{c.code}</span> },
    { id: "campaign", header: t("table.campaign"), cell: (c) => c.name },
    { id: "channel", header: t("table.channel"), cell: (c) => t(`channels.${c.channel}`) },
    {
      id: "spend",
      header: t("table.spend"),
      align: "right",
      sortValue: (c) => c.spendCents,
      cell: (c) => money(c.spendCents),
    },
    {
      id: "leads",
      header: t("table.leads"),
      align: "right",
      sortValue: (c) => c.leads,
      cell: (c) => c.leads,
    },
    {
      id: "cpl",
      header: t("table.cpl"),
      align: "right",
      cell: (c) => (c.leads > 0 ? money(Math.round(c.spendCents / c.leads)) : dash),
    },
    {
      id: "status",
      header: t("table.status"),
      cell: (c) => (
        <StatusChip tone={c.status === "active" ? "green" : "neutral"}>
          {t(`campaignStatus.${c.status}`)}
        </StatusChip>
      ),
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
            spend: money(total.spendCents),
            leads: total.leads,
            quotes: <SmallNValue numerator={total.quotes} denominator={total.leads} minN={MIN_N} stacked />,
            orders: total.orders,
            revenue: money(total.revenueCents),
            cac: money(total.cacCents),
            roas: ratio(total.roas),
          }}
          footnote={t("footnote")}
        />
      </TabsContent>

      <TabsContent
        value="campaigns"
        className="flex flex-col gap-2 overflow-x-auto"
        data-testid="campaigns-table"
      >
        {channelFilter && (
          <button
            type="button"
            onClick={() => onChannelFilter(null)}
            className="inline-flex min-h-8 items-center gap-1.5 self-start rounded-full border border-border-strong px-3 text-xs"
          >
            {t("channelFilter", { channel: t(`channels.${channelFilter}`) })}
            <X className="size-3.5" aria-label={t("clearFilter")} />
          </button>
        )}
        <DataTable
          columns={campaignColumns}
          rows={shownCampaigns}
          rowKey={(c) => c.code}
          footnote={t("campaignsNote")}
        />
      </TabsContent>

      <TabsContent value="social" className="overflow-x-auto" data-testid="social-table">
        <DataTable
          columns={socialColumns}
          rows={socialWeek}
          rowKey={(s) => s.network}
          footnote={t("socialNote")}
        />
      </TabsContent>
    </Tabs>
  );
}
