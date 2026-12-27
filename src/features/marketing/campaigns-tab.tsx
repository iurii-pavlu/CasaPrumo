"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Plus, X } from "lucide-react";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { StatusChip } from "@/components/blocks/status-chip";
import { useCanEdit } from "@/components/shell/module-access";
import { Button } from "@/components/ui/button";
import type { ChannelId } from "@/demo/marketing";
import { formatMoneyWhole } from "@/lib/format";
import { campaignChannelOf, sortCampaigns, type CampaignRow } from "./campaign-logic";
import { CampaignSheet } from "./campaign-sheet";
import type { MarketingData } from "./data";
import type { CityFilter } from "./logic";
import { NewCampaignSheet } from "./new-campaign-sheet";
import type { Campaigns } from "./use-campaigns";

const dash = "—";

interface Props {
  data: MarketingData;
  campaigns: Campaigns;
  city: CityFilter;
  channelFilter: ChannelId | null;
  onClearFilter: () => void;
}

/** Marketing → «Кампании» (S-16, C-01): the list, «+ Кампания», and each campaign's ready links. */
export function CampaignsTab({ data, campaigns, city, channelFilter, onClearFilter }: Props) {
  const t = useTranslations("marketing");
  const canEdit = useCanEdit("marketing");
  const [creating, setCreating] = useState(false);
  /** By code: a campaign just created has no row until the list reloads. */
  const [openCode, setOpenCode] = useState<string | null>(null);
  const opened = campaigns.rows.find((c) => c.code === openCode);
  const channel = channelFilter && campaignChannelOf(channelFilter);
  const shown = sortCampaigns(campaigns.rows).filter(
    (c) =>
      (city === "all" || c.cityId === null || c.cityId === city) &&
      (channel === null || c.channel === channel),
  );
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
    // Ad spend has no table before C-04: with the database nothing is shown instead of a guess.
    ...(data.onServer
      ? []
      : ([
          {
            id: "spend",
            header: t("table.spend"),
            align: "right",
            sortValue: (c) => c.spendCents,
            cell: (c) => money(c.spendCents),
          },
          {
            id: "cpl",
            header: t("table.cpl"),
            align: "right",
            cell: (c) => (c.leads > 0 && c.spendCents ? money(Math.round(c.spendCents / c.leads)) : dash),
          },
        ] satisfies Column<CampaignRow>[])),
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
          <Button
            className="min-h-11 md:min-h-9"
            onClick={() => setCreating(true)}
            data-testid="add-campaign"
          >
            <Plus aria-hidden="true" />
            {t("campaigns.add")}
          </Button>
        )}
      </div>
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
      {opened && (
        <CampaignSheet
          key={opened.id}
          campaign={opened}
          contractors={data.contractors}
          whatsappDigits={data.whatsappDigits}
          canEdit={canEdit}
          onClose={() => setOpenCode(null)}
          onSetActive={campaigns.setActive}
        />
      )}
    </>
  );
}
