"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ChevronRight, CircleCheck } from "lucide-react";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { KrProgress, ScoreChip } from "@/components/blocks/kr-progress";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { StatusChip, type StatusTone } from "@/components/blocks/status-chip";
import { useDemoRole } from "@/components/shell/demo-role";
import { usePlainView } from "@/components/shell/plain-view";
import { Card, CardLabel } from "@/components/ui/card";
import type { JobStatus } from "@/demo/jobs";
import type { Role } from "@/demo/types";
import { shortRange } from "@/features/finance/logic";
import { MIN_N } from "@/features/metrics/logic";
import { percent } from "@/features/orders/logic";
import type { Locale } from "@/i18n/config";
import { formatDayParts } from "@/lib/dates";
import { formatMoneyChange, formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { HomeSummary } from "./summary";

const jobTone: Record<JobStatus, StatusTone> = {
  scheduled: "neutral",
  in_progress: "neutral",
  awaiting_pix: "amber",
  paid: "green",
};

/** A card's heading with the way into its section. */
function CardHead({ label, href, open }: { label: string; href: string; open: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <CardLabel>{label}</CardLabel>
      <Link
        href={href}
        className="-my-2 inline-flex min-h-11 items-center text-[13px] text-primary hover:underline md:min-h-8"
      >
        {open}
      </Link>
    </div>
  );
}

/**
 * Home (S-00, H-01): what needs the person today, then the day's jobs, the
 * figures, the sprint and their own tasks. Every line opens the section behind
 * it. The server sends only the blocks the person may see.
 */
export function HomeScreen({ byRole }: { byRole: Partial<Record<Role, HomeSummary>> }) {
  const [role] = useDemoRole();
  const [plainView] = usePlainView();
  const t = useTranslations("home");
  const tJobs = useTranslations("jobs.status");
  const tCities = useTranslations("cities");
  const locale = useLocale() as Locale;
  const data = byRole[role];
  // The demo's picker on a role with no Home: the section gate has already said so.
  if (!data) return null;
  const { alerts, jobs, money, sales, sprint, tasks } = data;
  const { weekday, date } = formatDayParts(data.today, locale);

  const skeleton = (
    <div className="flex flex-col gap-4">
      <SkeletonBlock className="h-32" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <SkeletonBlock key={i} className="h-24" />
        ))}
      </div>
      <SkeletonBlock className="h-56" />
    </div>
  );

  const tile = (href: string, node: React.ReactNode) => (
    <Link
      href={href}
      className="rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&>*]:h-full [&>*]:hover:border-primary/40"
    >
      {node}
    </Link>
  );

  const conversion = sales && percent(sales.conversion.agreed, sales.conversion.leads);
  const conversionSub = (c: NonNullable<HomeSummary["sales"]>["conversion"]) => {
    const counts = t("kpi.ofLeads", { agreed: c.agreed, leads: c.leads });
    if (c.leads < MIN_N) return `${counts} · ${t("kpi.fewData")}`;
    return c.targetPercent === null
      ? counts
      : `${counts} · ${t("kpi.target", { value: `${c.targetPercent}%` })}`;
  };

  return (
    <ScreenState skeleton={skeleton} empty={{ text: t("empty") }}>
      <div className="flex flex-col gap-4" data-testid="home-screen">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h1 className="text-xl font-bold">{t("title", { weekday, date })}</h1>
          <span className="text-xs text-muted-foreground">{t("allCities")}</span>
        </div>

        <Card className="gap-3 p-4" data-testid="home-alerts">
          <CardLabel>{t("alerts.label")}</CardLabel>
          {alerts.length === 0 ? (
            <p className="flex items-center gap-2 text-sm">
              <CircleCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
              {t("alerts.none")}
            </p>
          ) : (
            <ul className={cn("grid gap-2", !plainView && "md:grid-cols-2 xl:grid-cols-3")}>
              {alerts.map((a) => (
                <li key={a.kind}>
                  <Link
                    href={a.href}
                    data-kind={a.kind}
                    data-tone={a.tone}
                    className={cn(
                      "flex min-h-12 items-center gap-2 rounded-lg border border-l-4 border-border px-3 py-2 text-sm hover:bg-surface",
                      a.tone === "red" ? "border-l-destructive" : "border-l-warning",
                    )}
                  >
                    <span className="flex-1">{t(`alerts.${a.kind}`, { count: a.count })}</span>
                    {a.cents !== undefined && (
                      <b className="font-semibold whitespace-nowrap tabular-nums">
                        {formatMoneyWhole(a.cents)}
                      </b>
                    )}
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {(money || sales) && (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="home-kpis">
            {money && (
              <>
                {tile(
                  "/finance",
                  <KpiTile
                    label={t("kpi.cash")}
                    value={formatMoneyWhole(money.cashCents)}
                    {...(money.openingStored
                      ? {
                          sub: t("kpi.today", { change: formatMoneyChange(money.changeTodayCents) }),
                          delta: money.changeTodayCents,
                        }
                      : { sub: t("kpi.noOpening") })}
                  />,
                )}
                {tile(
                  "/finance?tab=pnl",
                  <KpiTile
                    label={t("kpi.income", { range: shortRange(money.month) })}
                    value={formatMoneyWhole(money.incomeCents)}
                    sub={t("kpi.profit", { value: formatMoneyWhole(money.profitCents) })}
                    delta={money.profitCents}
                  />,
                )}
              </>
            )}
            {sales && (
              <>
                {tile(
                  "/orders",
                  <KpiTile
                    label={t("kpi.leads")}
                    value={String(sales.leads.count)}
                    sub={t("kpi.leadsDelta", { delta: sales.leads.change })}
                    delta={sales.leads.change}
                  />,
                )}
                {tile(
                  "/orders",
                  <KpiTile
                    label={t("kpi.quotes")}
                    value={String(sales.quotes.count)}
                    sub={t("kpi.quotesSum", { value: formatMoneyWhole(sales.quotes.cents) })}
                  />,
                )}
                {tile(
                  "/metrics",
                  <KpiTile
                    label={t("kpi.conversion")}
                    value={conversion === null ? "—" : `${conversion}%`}
                    sub={conversionSub(sales.conversion)}
                    className={sales.conversion.leads < MIN_N ? "text-muted-foreground" : undefined}
                  />,
                )}
                {tile(
                  "/orders",
                  <KpiTile
                    label={t("kpi.paid")}
                    value={String(sales.paidOrders.count)}
                    sub={
                      sales.paidOrders.target === null
                        ? undefined
                        : t("kpi.target", { value: String(sales.paidOrders.target) })
                    }
                  />,
                )}
                {tile(
                  "/orders",
                  <KpiTile
                    label={t("kpi.ticket")}
                    value={sales.paidOrders.count === 0 ? "—" : formatMoneyWhole(sales.averageTicket.cents)}
                    {...(sales.averageTicket.targetCents !== null && {
                      sub: t("kpi.target", { value: formatMoneyWhole(sales.averageTicket.targetCents) }),
                      ...(sales.paidOrders.count > 0 && {
                        delta: sales.averageTicket.cents - sales.averageTicket.targetCents,
                      }),
                    })}
                  />,
                )}
              </>
            )}
          </div>
        )}

        <div className={cn("grid items-start gap-4", !plainView && "lg:grid-cols-3")}>
          {jobs && (
            <Card className="gap-3 p-4" data-testid="home-jobs">
              <CardHead label={t("jobs.label")} href="/jobs" open={t("open")} />
              {jobs.today.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("jobs.none")}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border">
                  {jobs.today.map((j) => (
                    <li key={j.id}>
                      <Link
                        href={`/jobs/${encodeURIComponent(j.id)}`}
                        className="flex min-h-12 items-center gap-3 py-2 text-sm hover:bg-surface"
                      >
                        <b className="font-semibold tabular-nums">{j.time}</b>
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate">{j.title[locale]}</span>
                          <span className="truncate text-xs text-muted-foreground">
                            {[j.installer?.[locale], tCities(j.cityId)].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        <StatusChip
                          tone={
                            j.status === "scheduled" && j.accessStatus === "pending"
                              ? "amber"
                              : jobTone[j.status]
                          }
                        >
                          {j.status === "scheduled" && j.accessStatus === "pending"
                            ? t("jobs.accessPending")
                            : tJobs(j.status)}
                        </StatusChip>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-[13px] text-muted-foreground">
                {t("jobs.tomorrow", { count: jobs.tomorrow })}
              </p>
            </Card>
          )}

          {sprint && (
            <Card className="gap-3 p-4 text-[13px]" data-testid="home-sprint">
              <CardHead
                label={
                  sprint.position.preparation
                    ? t("sprint.preparation")
                    : t("sprint.label", { number: sprint.position.number })
                }
                href="/goals"
                open={t("open")}
              />
              <KrProgress
                label={t("sprint.day")}
                valueText={t("sprint.dayValue", { day: sprint.position.day, length: sprint.position.length })}
                progress={sprint.position.day / sprint.position.length}
              />
              <p className="flex items-center gap-2">
                <ScoreChip score={sprint.score} locale={locale} />
                {t("sprint.score")}
              </p>
              {sprint.behindCount === 0 ? (
                <p className="text-muted-foreground">
                  {sprint.keyResults === 0 ? t("sprint.noKeyResults") : t("sprint.onPace")}
                </p>
              ) : (
                <>
                  <p className="font-semibold text-warning">
                    {t("sprint.behind", { count: sprint.behindCount, total: sprint.keyResults })}
                  </p>
                  {sprint.behind.map((kr) => (
                    <KrProgress
                      key={kr.id}
                      label={kr.label[locale]}
                      valueText={kr.value}
                      progress={kr.score}
                    />
                  ))}
                </>
              )}
            </Card>
          )}

          {tasks && (
            <Card className="gap-3 p-4 text-sm" data-testid="home-tasks">
              <CardHead label={t("tasks.label")} href="/goals" open={t("open")} />
              {tasks.openCount === 0 ? (
                <p className="text-muted-foreground">
                  {tasks.total === 0 ? t("tasks.none") : t("tasks.done")}
                </p>
              ) : (
                <>
                  <ul className="flex list-disc flex-col gap-1.5 pl-4">
                    {tasks.open.map((task) => (
                      <li key={task.id}>{task.title[locale]}</li>
                    ))}
                  </ul>
                  <p className="text-[13px] text-muted-foreground">
                    {t("tasks.progress", { done: tasks.total - tasks.openCount, total: tasks.total })}
                  </p>
                </>
              )}
            </Card>
          )}
        </div>
      </div>
    </ScreenState>
  );
}
