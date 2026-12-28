"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Plus, Upload, X } from "lucide-react";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { StatusChip } from "@/components/blocks/status-chip";
import { useCanEdit } from "@/components/shell/module-access";
import { Button } from "@/components/ui/button";
import { formatDayMonth, localDateOf } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import { costPerLead, spendFreshness, type SpendDay } from "./ad-spend";
import { campaignChannelOf, sortCampaigns, type CampaignRow } from "./campaign-logic";
import { CampaignSheet } from "./campaign-sheet";
import type { MarketingData, MarketingPeriod } from "./data";
import { ImportSpendSheet } from "./import-spend-sheet";
import { noFigures, type CityFilter, type MarketingChannel } from "./logic";
import { NewCampaignSheet } from "./new-campaign-sheet";
import { SpendSheet } from "./spend-sheet";
import type { Campaigns } from "./use-campaigns";

const dash = "—";

interface Props {
  data: MarketingData;
  campaigns: Campaigns;
  period: MarketingPeriod;
  city: CityFilter;
  channelFilter: MarketingChannel | null;
  onClearFilter: () => void;
}

/**
 * Marketing → «Кампании» (S-16, C-01, C-04, C-12): the list, «+ Кампания», each
 * campaign's figures of the period and ready links, and its ad spend, typed or from a CSV.
 */
export function CampaignsTab({ data, campaigns, period, city, channelFilter, onClearFilter }: Props) {
  const t = useTranslations("marketing");
  const canEdit = useCanEdit("marketing");
  const [creating, setCreating] = useState(false);
  /** By code: a campaign just created has no row until the list reloads. */
  const [openCode, setOpenCode] = useState<string | null>(null);
  /** «Внести расход» («new») or a saved day to correct; the campaign's sheet waits under it. */
  const [spending, setSpending] = useState<"new" | Pick<SpendDay, "campaignId" | "date"> | null>(null);
  const [importing, setImporting] = useState(false);
  const opened = campaigns.rows.find((c) => c.code === openCode);
  const channel = channelFilter && campaignChannelOf(channelFilter);
  const shown = sortCampaigns(campaigns.rows).filter(
    (c) =>
      (city === "all" || c.cityId === null || c.cityId === city) &&
      (channel === null || c.channel === channel),
  );
  const fresh = spendFreshness(campaigns.rows);
  const money = (cents: number | null) => (cents === null ? dash : formatMoneyWhole(cents));

  const columns: Column<CampaignRow>[] = [
    {
      id: "campaign",
      header: t("table.campaign"),
      cell: (c) => (
        <button
          type="button"
          onClick={() => setOpenCode(c.code)}
          className="flex min-h-11 min-w-44 flex-col justify-center text-left whitespace-normal md:min-h-9"
          aria-label={t("campaigns.openLinks", { code: c.code })}
        >
          <span className="font-mono text-xs font-semibold text-primary underline underline-offset-2">
            {c.code}
          </span>
          <span>{c.name}</span>
        </button>
      ),
    },
    { id: "channel", header: t("table.channel"), cell: (c) => t(`campaigns.channels.${c.channel}`) },
    {
      id: "leads",
      header: data.onServer ? t("campaigns.leadsTotal") : t("table.leads"),
      align: "right",
      sortValue: (c) => c.leads,
      cell: (c) => c.leads,
    },
    {
      id: "spend",
      header: data.onServer ? t("campaigns.spendTotal") : t("table.spend"),
      align: "right",
      sortValue: (c) => c.spendCents,
      cell: (c) => money(c.spendCents),
    },
    {
      id: "cpl",
      header: t("table.cpl"),
      align: "right",
      cell: (c) => money(costPerLead(c.spendCents, c.leads)),
    },
    {
      id: "status",
      header: t("table.status"),
      cell: (c) => (
        <StatusChip tone={c.active ? "green" : "neutral"}>
          {t(c.active ? "campaignStatus.active" : "campaigns.statusClosed")}
        </StatusChip>
      ),
    },
  ];

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {channelFilter ? (
          <button
            type="button"
            onClick={onClearFilter}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-border-strong px-3 text-xs"
          >
            {t("channelFilter", { channel: t(`channels.${channelFilter}`) })}
            <X className="size-3.5" aria-label={t("clearFilter")} />
          </button>
        ) : (
          <span />
        )}
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            {campaigns.rows.length > 0 && (
              <>
                <Button
                  variant="outline"
                  className="min-h-11 md:min-h-9"
                  onClick={() => setImporting(true)}
                  data-testid="import-spend-open"
                >
                  <Upload aria-hidden="true" />
                  {t("campaigns.import.open")}
                </Button>
                <Button
                  variant="outline"
                  className="min-h-11 md:min-h-9"
                  onClick={() => setSpending("new")}
                  data-testid="add-spend"
                >
                  {t("campaigns.spend.add")}
                </Button>
              </>
            )}
            <Button
              className="min-h-11 md:min-h-9"
              onClick={() => setCreating(true)}
              data-testid="add-campaign"
            >
              <Plus aria-hidden="true" />
              {t("campaigns.add")}
            </Button>
          </div>
        )}
      </div>
      {fresh.length > 0 && (
        <ul
          className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
          data-testid="spend-fresh"
        >
          {fresh.map(({ channel: id, last }) => (
            <li key={id}>
              {t("campaigns.spend.fresh", {
                channel: t(`campaigns.channels.${id}`),
                source: t(`campaigns.spend.source.${last.source}`),
                saved: formatDayMonth(localDateOf(last.savedAt)),
                date: formatDayMonth(last.date),
              })}
            </li>
          ))}
        </ul>
      )}
      {shown.length === 0 ? (
        <p className="py-6 text-center text-muted-foreground" data-testid="campaigns-empty">
          {t("campaigns.empty")}
        </p>
      ) : (
        <DataTable columns={columns} rows={shown} rowKey={(c) => c.id} footnote={t("campaignsNote")} />
      )}
      {creating && (
        <NewCampaignSheet
          onClose={() => setCreating(false)}
          takenCodes={campaigns.rows.map((c) => c.code)}
          defaultCityId={city}
          contractors={data.contractors}
          onCreate={campaigns.create}
          onCreated={(code) => {
            setCreating(false);
            setOpenCode(code);
          }}
        />
      )}
      {importing && <ImportSpendSheet campaigns={campaigns} onClose={() => setImporting(false)} />}
      {spending && (
        <SpendSheet
          campaigns={campaigns.rows}
          days={campaigns.days}
          day={spending === "new" ? null : spending}
          onSave={campaigns.saveSpend}
          onClose={() => setSpending(null)}
        />
      )}
      {opened && !spending && (
        <CampaignSheet
          key={opened.id}
          campaign={opened}
          period={period}
          figures={{
            ...(period.campaigns[opened.code] ?? noFigures),
            // The demo keeps a day typed on this page in the campaign's own total.
            ...(!data.onServer && { spendCents: opened.spendCents }),
          }}
          contractors={data.contractors}
          whatsappDigits={data.whatsappDigits}
          days={campaigns.days.filter((d) => d.campaignId === opened.id)}
          onCorrect={setSpending}
          canEdit={canEdit}
          onClose={() => setOpenCode(null)}
          onSetActive={campaigns.setActive}
        />
      )}
    </>
  );
}
