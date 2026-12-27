"use client";

import { useLocale, useTranslations } from "next-intl";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { SmallNValue } from "@/components/blocks/small-n-value";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ChannelId } from "@/demo/marketing";
import { formatMoneyWhole } from "@/lib/format";
import { CampaignsTab } from "./campaigns-tab";
import type { MarketingData } from "./data";
import { cac, roas, type ChannelRow, type ChannelTotals, type CityFilter } from "./logic";
import { useCampaigns } from "./use-campaigns";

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
  data: MarketingData;
}

/** Right column of S-16: Каналы · Кампании · Соцсети. A channel opens its campaigns. */
export function ChannelsPanel(props: Props) {
  const { rows, total, city, cityLabel, tab, onTabChange, channelFilter, onChannelFilter, data } = props;
  const { socialWeek } = data;
  // Held here, above the tabs: a closed tab forgets its state, the demo's new campaign must not go with it.
  const campaigns = useCampaigns(data);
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
        <CampaignsTab
          data={data}
          campaigns={campaigns}
          city={city}
          channelFilter={channelFilter}
          onClearFilter={() => onChannelFilter(null)}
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
