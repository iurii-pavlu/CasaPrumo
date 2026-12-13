"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { StatusChip, type StatusTone } from "@/components/blocks/status-chip";
import { useCityFilter } from "@/components/shell/city-filter";
import { useDemoRole } from "@/components/shell/demo-role";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { people } from "@/demo/company";
import { krShortLabels, type TaskStatus } from "@/demo/goals-week";
import { downloadCsv } from "@/lib/csv";
import { formatDayParts } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import {
  contractorPanelFor,
  contractorReportCsv,
  contractorReportFileName,
  demoViewer,
  panelContractorIds,
  type PanelCampaign,
} from "./panel";

const dash = "—";

const taskTone: Record<TaskStatus, StatusTone> = {
  todo: "neutral",
  in_progress: "amber",
  scheduled: "neutral",
  done: "green",
};

/**
 * Contractor panel (S-25, GUESS): KPI strip, own campaigns, own tasks and
 * «Скачать отчёт». Reads only through `contractorPanelFor`, which returns the
 * viewer's own campaigns (or any contractor's for the owner's preview).
 */
export function ContractorPanelScreen() {
  const t = useTranslations("contractorPanel");
  const tMarketing = useTranslations("marketing");
  const tTasks = useTranslations("goals.tasks");
  const tCities = useTranslations("cities");
  const locale = useLocale();
  const [role] = useDemoRole();
  const [city] = useCityFilter();
  const viewer = demoViewer(role);
  const contractorId = role === "contractor" ? viewer.personId : panelContractorIds(viewer)[0];
  const panel = contractorId ? contractorPanelFor(viewer, contractorId, city) : null;

  if (!panel) {
    return (
      <Card className="p-4" data-testid="contractor-panel-none">
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      </Card>
    );
  }

  const name = people.find((p) => p.id === panel.contractorId)?.displayName[locale] ?? panel.contractorId;
  const money = (cents: number | null) => (cents === null ? dash : formatMoneyWhole(cents));
  const ratio = (value: number | null) =>
    value === null
      ? dash
      : value.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const from = formatDayParts(panel.period.from, locale).date;
  const to = formatDayParts(panel.period.to, locale).date;
  const { kpis } = panel;

  const tiles = [
    { id: "spend", label: t("kpi.spend"), value: money(kpis.spendCents) },
    { id: "leads", label: t("kpi.leads"), value: String(kpis.leads) },
    { id: "quotes", label: t("kpi.quotes"), value: String(kpis.quotes) },
    { id: "orders", label: t("kpi.orders"), value: String(kpis.orders) },
    { id: "revenue", label: t("kpi.revenue"), value: money(kpis.revenueCents) },
    { id: "cac", label: "CAC", value: money(kpis.cacCents) },
    { id: "roas", label: "ROAS", value: ratio(kpis.roas) },
  ];

  const columns: Column<PanelCampaign>[] = [
    { id: "code", header: t("table.code"), cell: (c) => <span className="font-mono text-xs">{c.code}</span> },
    {
      id: "campaign",
      header: t("table.campaign"),
      cell: (c) => (
        <span className="flex flex-col">
          <span>{c.name}</span>
          <span className="text-xs text-muted-foreground">
            {tMarketing(`channels.${c.channel}`)} · {tCities(c.cityId)}
          </span>
        </span>
      ),
    },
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
    { id: "cpl", header: t("table.cpl"), align: "right", cell: (c) => money(c.costPerLeadCents) },
    { id: "quotes", header: t("table.quotes"), align: "right", cell: (c) => c.quotes },
    { id: "orders", header: t("table.orders"), align: "right", cell: (c) => c.orders },
    {
      id: "revenue",
      header: t("table.revenue"),
      align: "right",
      sortValue: (c) => c.revenueCents,
      cell: (c) => money(c.revenueCents),
    },
    { id: "cac", header: "CAC", align: "right", cell: (c) => money(c.cacCents) },
    { id: "roas", header: "ROAS", align: "right", cell: (c) => ratio(c.roas) },
    {
      id: "status",
      header: t("table.status"),
      cell: (c) => (
        <StatusChip tone={c.status === "active" ? "green" : "neutral"}>
          {tMarketing(`campaignStatus.${c.status}`)}
        </StatusChip>
      ),
    },
  ];

  const download = () => {
    const file = contractorReportFileName(panel, city);
    downloadCsv(
      file,
      contractorReportCsv(panel, {
        column: (id) => t(`csv.${id}`),
        channel: (id) => tMarketing(`channels.${id}`),
        city: (id) => tCities(id),
        status: (s) => tMarketing(`campaignStatus.${s}`),
        total: t("table.total"),
      }),
    );
    toast(t("downloaded", { file }));
  };

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-4">
          <SkeletonBlock className="h-24" />
          <SkeletonBlock className="h-72" />
        </div>
      }
      empty={{ text: t("empty") }}
      errorText={t("error")}
    >
      <div className="flex flex-col gap-4" data-testid="contractor-panel">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h1 className="text-lg font-bold" data-testid="contractor-name">
              {role === "contractor" ? t("titleOwn", { name }) : t("titlePreview", { name })}
            </h1>
            <span className="text-sm text-ink-soft" data-testid="contractor-period">
              {t("period", { from, to, city: tCities(city) })}
            </span>
          </div>
          <Button size="touch" onClick={download} data-testid="contractor-download">
            <Download className="size-4" aria-hidden="true" />
            {t("download")}
          </Button>
        </div>

        {role !== "contractor" && (
          <p
            className="rounded-lg bg-accent-soft px-3 py-2 text-[13px]"
            data-testid="contractor-preview-note"
          >
            {t("previewNote")}
          </p>
        )}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7" data-testid="contractor-kpis">
          {tiles.map((k) => (
            <div key={k.id} className="group relative" data-testid={`contractor-kpi-${k.id}`}>
              <KpiTile label={k.label} value={k.value} className="h-full" />
              <DiscussButton
                topic={t("discussKpi", { kpi: k.label, name })}
                className="absolute top-2 right-2 hidden opacity-0 group-hover:opacity-100 focus-visible:opacity-100 md:inline-flex"
              />
            </div>
          ))}
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <Card className="min-w-0 gap-3 p-3 text-[13px]" data-testid="contractor-campaigns">
            <div className="flex items-center justify-between gap-2">
              <CardLabel>{t("campaignsTitle")}</CardLabel>
              <DiscussButton topic={t("discussCampaigns", { name })} />
            </div>
            {panel.campaigns.length === 0 ? (
              <p className="text-muted-foreground">{t("noCampaigns")}</p>
            ) : (
              <div className="overflow-x-auto">
                <DataTable
                  columns={columns}
                  rows={panel.campaigns}
                  rowKey={(c) => c.code}
                  totals={{
                    campaign: t("table.total"),
                    spend: money(kpis.spendCents),
                    leads: kpis.leads,
                    quotes: kpis.quotes,
                    orders: kpis.orders,
                    revenue: money(kpis.revenueCents),
                    cac: money(kpis.cacCents),
                    roas: ratio(kpis.roas),
                  }}
                  footnote={t("footnote")}
                />
              </div>
            )}
          </Card>

          <Card className="gap-3 p-4 text-[13px]" data-testid="contractor-tasks">
            <CardLabel>{t("tasksTitle")}</CardLabel>
            {panel.tasks.length === 0 ? (
              <p className="text-muted-foreground">{t("tasksNone")}</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {panel.tasks.map((task) => (
                  <li
                    key={task.id}
                    className="flex min-h-11 items-center justify-between gap-3 py-1.5"
                    data-testid={`contractor-task-${task.id}`}
                  >
                    <span className="flex flex-col">
                      <span>{task.title[locale]}</span>
                      <span className="text-xs text-muted-foreground">
                        {tTasks("kr", { kr: krShortLabels[task.krId]?.[locale] ?? task.krId })}
                      </span>
                    </span>
                    <StatusChip tone={taskTone[task.status]}>{tTasks(`status.${task.status}`)}</StatusChip>
                  </li>
                ))}
              </ul>
            )}
            {role === "contractor" && (
              <Button asChild variant="outline" className="min-h-11 self-start">
                <Link href="/goals">{t("openGoals")}</Link>
              </Button>
            )}
          </Card>
        </div>
      </div>
    </ScreenState>
  );
}
