"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { StatusChip, type StatusTone } from "@/components/blocks/status-chip";
import { useCityFilter } from "@/components/shell/city-filter";
import { useDemoRole, useDemoViewer } from "@/components/shell/demo-role";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { company, people } from "@/demo/company";
import { krShortLabels, type TaskStatus } from "@/demo/goals-week";
import { NetworkName, PostStatusChip } from "@/features/social/parts";
import { socialPosts } from "@/demo/social";
import { useSocialPosts } from "@/features/social/use-social-posts";
import { downloadCsv } from "@/lib/csv";
import { formatDate, formatDayParts } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import {
  contractorPanelFor,
  contractorPostsFor,
  contractorReportCsv,
  contractorReportFileName,
  contractorWork,
  panelContractorIds,
  type PanelCampaign,
} from "./panel";

const number = new Intl.NumberFormat("pt-BR");

const dash = "—";

const taskTone: Record<TaskStatus, StatusTone> = {
  todo: "neutral",
  in_progress: "amber",
  scheduled: "neutral",
  done: "green",
};

/**
 * Contractor panel (S-25, GUESS): KPI strip, own campaigns, own tasks and
 * «Скачать отчёт» for an ad contractor; own posts and the way to the Social
 * calendar for a content contractor (A-34b). Reads only through
 * `contractorPanelFor` and `contractorPostsFor`, which return the viewer's own
 * rows (or any contractor's for the owner's preview, picked with `?c=`).
 */
export function ContractorPanelScreen() {
  const t = useTranslations("contractorPanel");
  const tMarketing = useTranslations("marketing");
  const tTasks = useTranslations("goals.tasks");
  const tCities = useTranslations("cities");
  const locale = useLocale();
  const tSocial = useTranslations("social");
  const [role] = useDemoRole();
  const viewer = useDemoViewer();
  const [city] = useCityFilter();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  // The contractor panel moves to the repositories with B-11 (row-level access).
  const { posts: allPosts } = useSocialPosts(socialPosts);
  const choices = panelContractorIds(viewer);
  const picked = params.get("c");
  const contractorId =
    role === "contractor" ? viewer.personId : (choices.find((id) => id === picked) ?? choices[0]);
  const panel = contractorId ? contractorPanelFor(viewer, contractorId, city) : null;
  const work = contractorId ? contractorWork(contractorId) : [];
  const ads = work.includes("ads");
  const posts =
    contractorId && work.includes("content")
      ? contractorPostsFor(viewer, contractorId, allPosts, company.today)
      : null;
  const pick = (id: string) => {
    const sp = new URLSearchParams(params);
    sp.set("c", id);
    router.replace(`${pathname}?${sp.toString()}`, { scroll: false });
  };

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
              {role === "contractor"
                ? t(ads ? "titleOwn" : "titleOwnContent", { name })
                : t("titlePreview", { name })}
            </h1>
            {ads && (
              <span className="text-sm text-ink-soft" data-testid="contractor-period">
                {t("period", { from, to, city: tCities(city) })}
              </span>
            )}
          </div>
          {ads && (
            <Button size="touch" onClick={download} data-testid="contractor-download">
              <Download className="size-4" aria-hidden="true" />
              {t("download")}
            </Button>
          )}
        </div>

        {choices.length > 1 && (
          <div className="flex flex-wrap gap-1" role="group" aria-label={t("pick")}>
            {choices.map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === contractorId}
                onClick={() => pick(id)}
                data-testid={`contractor-pick-${id}`}
                className={
                  id === contractorId
                    ? "min-h-9 rounded-full border border-primary bg-accent-soft px-3 text-xs text-primary"
                    : "min-h-9 rounded-full border border-border bg-card px-3 text-xs"
                }
              >
                {people.find((p) => p.id === id)?.displayName[locale] ?? id}
              </button>
            ))}
          </div>
        )}

        {role !== "contractor" && (
          <p
            className="rounded-lg bg-accent-soft px-3 py-2 text-[13px]"
            data-testid="contractor-preview-note"
          >
            {t(ads ? "previewNote" : "previewNoteContent")}
          </p>
        )}

        {ads && (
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
        )}

        {posts && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="contractor-post-kpis">
            {[
              { id: "published", label: t("posts.published"), value: String(posts.published) },
              { id: "views", label: t("posts.views"), value: number.format(posts.views) },
              {
                id: "reach",
                label: t("posts.reach"),
                value: posts.reach === null ? dash : number.format(posts.reach),
              },
              {
                id: "planned",
                label: t("posts.planned"),
                value: String(posts.scheduled),
                sub: t("posts.drafts", { count: posts.drafts }),
              },
            ].map((k) => (
              <div key={k.id} data-testid={`contractor-post-kpi-${k.id}`}>
                <KpiTile label={k.label} value={k.value} sub={k.sub} className="h-full" />
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          {posts && (
            <Card className="min-w-0 gap-3 p-4 text-[13px]" data-testid="contractor-posts">
              <CardLabel>{t("posts.upcomingTitle")}</CardLabel>
              {posts.upcoming.length === 0 ? (
                <p className="text-muted-foreground">{t("posts.none")}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border">
                  {posts.upcoming.map((post) => (
                    <li
                      key={post.id}
                      className="flex min-h-11 items-center justify-between gap-3 py-1.5"
                      data-testid={`contractor-post-${post.id}`}
                    >
                      <span className="flex flex-col">
                        <span>{post.title[locale]}</span>
                        <span className="text-xs text-muted-foreground">
                          <NetworkName network={post.network} /> · {formatDate(post.at.slice(0, 10))}{" "}
                          {post.at.slice(11, 16)}
                        </span>
                      </span>
                      <PostStatusChip status={post.status} />
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-muted-foreground">{t("posts.note")}</p>
              <Button asChild variant="outline" className="min-h-11 self-start">
                <Link href="/social" data-testid="contractor-open-social">
                  {tSocial("tabs.calendar")}
                </Link>
              </Button>
            </Card>
          )}
          {ads && (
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
          )}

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
