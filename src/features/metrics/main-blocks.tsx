"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { useChat } from "@/components/shell/chat-context";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { LeadingId, MetricsChannel } from "@/demo/metrics";
import { formatDayMonth } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import { How, type HowMetric } from "./how-counted";
import { useMetricsData } from "./metrics-context";
import { biggestLoss, cacCents, funnelRows, MIN_N, pct, type FunnelStep } from "./logic";

const dash = "—";

/** Open alerts: owner thresholds (sent to Telegram) and AI anomalies. */
export function AlertsCard({ onCreateExperiment }: { onCreateExperiment: () => void }) {
  const t = useTranslations("metrics.alerts");
  const { alerts: metricsAlerts } = useMetricsData();
  const locale = useLocale();
  const { discuss } = useChat();
  return (
    <Card className="gap-3 p-4" data-testid="alerts">
      <div className="flex items-center justify-between">
        <CardLabel>{t("title", { count: metricsAlerts.length })}</CardLabel>
        <Link href="/metrics?tab=alerts" className="text-sm font-semibold text-primary">
          {t("thresholds")}
        </Link>
      </div>
      {metricsAlerts.map((a) => (
        <article
          key={a.id}
          className={cn(
            "flex flex-col gap-1.5 rounded-xl border p-3 text-[13px]",
            a.kind === "threshold" ? "border-[#F1B4AE] bg-[#FDF3F2]" : "border-[#EBC57A] bg-[#FFF8EA]",
          )}
        >
          <span
            className={cn(
              "text-[11px] font-semibold tracking-[0.06em] uppercase",
              a.kind === "threshold" ? "text-destructive" : "text-warning",
            )}
          >
            {t(`kind.${a.kind}`)}
          </span>
          <b className="text-sm">{a.title[locale]}</b>
          <p className="text-ink-soft">{a.detail[locale]}</p>
          <div className="flex flex-wrap gap-2 pt-1">
            {a.actions.map((action) =>
              action === "openCampaign" ? (
                <Button key={action} asChild variant="outline" size="sm" className="bg-card">
                  <Link href="/marketing">{t("openCampaign")}</Link>
                </Button>
              ) : (
                <Button
                  key={action}
                  variant="outline"
                  size="sm"
                  className="bg-card"
                  onClick={() => (action === "discuss" ? discuss(a.title[locale]) : onCreateExperiment())}
                >
                  {t(action)}
                </Button>
              ),
            )}
          </div>
        </article>
      ))}
    </Card>
  );
}

const barColours = ["#C9B1D9", "#B58BCB", "#A56BBD", "#94479F", "#7E2F84", "#5E1F63"];

/** What each step and its share are counted as (C-11). */
const howStep: Record<FunnelStep, readonly HowMetric[]> = {
  dialogs: ["dialogs_started"],
  leads: ["leads", "dialog_to_lead_rate"],
  quotes: ["quotes_sent", "lead_to_quote_rate"],
  agreed: ["quotes_agreed", "lead_to_agreed_quote"],
  paid: ["orders_paid", "agreed_to_paid_rate"],
  reviews: ["reviews_5star", "review_rate"],
};

/** 7-day funnel from the first message to the review, with the biggest loss. */
export function FunnelCard() {
  const t = useTranslations("metrics.funnel");
  const { funnel } = useMetricsData();
  const rows = funnelRows(funnel);
  const loss = biggestLoss(funnel);
  return (
    <Card className="gap-3 p-5" data-testid="funnel">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <CardLabel>{t("title")}</CardLabel>
        <span className="text-xs text-muted-foreground">{t("subtitle")}</span>
      </div>
      <ol className="flex flex-col gap-2.5">
        {rows.map((r, i) => (
          <li
            key={r.step}
            className="grid grid-cols-[minmax(0,1fr)_2.5rem] items-center gap-x-3 gap-y-1 text-sm md:grid-cols-[13rem_minmax(0,1fr)_2.5rem_9rem]"
          >
            <span className="flex items-center gap-2 md:order-1">
              {t(`steps.${r.step}`)}
              <How of={howStep[r.step]} place="funnel" />
            </span>
            <span className="text-right font-semibold tabular-nums md:order-3">{r.value}</span>
            <span className="col-span-2 h-4 rounded-full bg-[#EEF1F4] md:order-2 md:col-span-1">
              <span
                className="block h-4 rounded-full"
                style={{ width: `${Math.max(r.share * 100, 4)}%`, background: barColours[i] }}
              />
            </span>
            <span
              className={cn(
                "col-span-2 text-xs md:order-4 md:col-span-1",
                r.few ? "text-muted-foreground" : "text-ink",
              )}
              data-few={(r.few && r.percent !== null) || undefined}
            >
              {r.from && r.from !== "reviews" && r.percent !== null
                ? `${t(`of.${r.from}`, { percent: r.percent })}${r.few ? ` · ${t("fewData")}` : ""}`
                : ""}
            </span>
          </li>
        ))}
      </ol>
      <p className="border-t border-border pt-2 text-[13px] text-ink-soft" data-testid="funnel-loss">
        {t("biggestLoss", {
          from: t(`stepShort.${loss.from}`),
          to: t(`stepShort.${loss.to}`),
          lost: loss.lost,
          of: loss.of,
        })}
      </p>
    </Card>
  );
}

const howLeading: Record<LeadingId, HowMetric> = {
  firstReply: "first_reply_minutes",
  quoteWithinHour: "quote_within_hour_rate",
  botToWhatsapp: "bot_completion_rate",
  installerLoad: "installer_load_rate",
  punctuality: "jobs_on_time_rate",
  warrantyRedo: "rework_rate",
};

/** Six leading indicators. */
export function LeadingCard() {
  const t = useTranslations("metrics.leading");
  const { leading: leadingIndicators } = useMetricsData();
  const fewCases = (total: number | undefined) => total !== undefined && total < MIN_N;
  return (
    <Card className="gap-0 p-4" data-testid="leading">
      <CardLabel className="pb-2">{t("title")}</CardLabel>
      {leadingIndicators.map((l) => (
        <div key={l.id} className="flex items-start justify-between gap-3 border-t border-border py-2.5">
          <div className="flex flex-col">
            <span className="flex items-center gap-2 text-sm">
              {t(`${l.id}.label`)}
              <How of={howLeading[l.id]} place="leading" />
            </span>
            <span className="text-xs text-muted-foreground">
              {t(`${l.id}.sub`, l.values)}
              {fewCases(l.values.total) && ` · ${t("fewData")}`}
            </span>
          </div>
          <b
            className={cn(
              "text-sm tabular-nums",
              fewCases(l.values.total)
                ? "text-muted-foreground"
                : l.tone === "good"
                  ? "text-success"
                  : "text-warning",
            )}
          >
            {t(`${l.id}.value`, l.values)}
          </b>
        </div>
      ))}
    </Card>
  );
}

/**
 * Channels for 7 days, all cities. A CAC on fewer than MIN_N paid orders and a
 * share of fewer than MIN_N leads are grey (BACKEND §20.1); a CAC above the
 * owner's limit is red.
 */
export function ChannelsCard() {
  const t = useTranslations("metrics.channels");
  const tShort = useTranslations("metrics.channelsLong");
  const { channels: metricsChannels, cacLimitsCents } = useMetricsData();
  const money = (cents: number | null) => (cents === null ? dash : formatMoneyWhole(cents));
  const grey = "text-muted-foreground";
  const cac = (c: Pick<MetricsChannel, "spendCents" | "paid">, limit?: number) => {
    const value = cacCents(c);
    return (
      <span
        className={cn(
          value !== null &&
            (c.paid < MIN_N
              ? grey
              : limit !== undefined && value > limit && "font-semibold text-destructive"),
        )}
      >
        {money(value)}
      </span>
    );
  };
  const total = metricsChannels.reduce(
    (a, c) => ({
      spendCents: c.spendCents === null ? a.spendCents : (a.spendCents ?? 0) + c.spendCents,
      dialogs: a.dialogs + c.dialogs,
      leads: a.leads + c.leads,
      agreed: a.agreed + c.agreed,
      paid: a.paid + c.paid,
      revenueCents: a.revenueCents + c.revenueCents,
    }),
    { spendCents: null as number | null, dialogs: 0, leads: 0, agreed: 0, paid: 0, revenueCents: 0 },
  );
  const share = (agreed: number, leads: number) => {
    const p = pct(agreed, leads);
    return p === null ? dash : <span className={cn(leads < MIN_N && grey)}>{p}%</span>;
  };

  const how = (of: HowMetric) => <How of={of} place="channels" dense />;

  const columns: Column<MetricsChannel>[] = [
    {
      id: "channel",
      header: t("channel"),
      cell: (c) => (
        <span className="inline-block min-w-44 font-medium whitespace-normal">{tShort(c.channel)}</span>
      ),
    },
    {
      id: "spend",
      header: t("spend"),
      headerAction: how("ad_spend"),
      align: "right",
      sortValue: (c) => c.spendCents,
      cell: (c) => (
        <span className="flex flex-col items-end">
          {money(c.spendCents)}
          {c.spendLate && (
            <span className="text-xs text-warning">
              {t("spendLate", { date: formatDayMonth(c.spendLate) })}
            </span>
          )}
        </span>
      ),
    },
    {
      id: "dialogs",
      header: t("dialogs"),
      headerAction: how("dialogs_started"),
      align: "right",
      sortValue: (c) => c.dialogs,
      cell: (c) => c.dialogs,
    },
    {
      id: "leads",
      header: t("leads"),
      headerAction: how("leads"),
      align: "right",
      sortValue: (c) => c.leads,
      cell: (c) => c.leads,
    },
    {
      id: "agreed",
      header: t("agreed"),
      headerAction: how("quotes_agreed"),
      align: "right",
      sortValue: (c) => c.agreed,
      cell: (c) => c.agreed,
    },
    {
      id: "share",
      header: t("share"),
      headerAction: how("lead_to_agreed_quote"),
      align: "right",
      sortValue: (c) => pct(c.agreed, c.leads),
      cell: (c) => share(c.agreed, c.leads),
    },
    {
      id: "paid",
      header: t("paid"),
      headerAction: how("orders_paid"),
      align: "right",
      sortValue: (c) => c.paid,
      cell: (c) => c.paid,
    },
    {
      id: "revenue",
      header: t("revenue"),
      headerAction: how("revenue"),
      align: "right",
      sortValue: (c) => c.revenueCents,
      cell: (c) => money(c.revenueCents),
    },
    {
      id: "cac",
      header: "CAC",
      headerAction: how("cac"),
      align: "right",
      sortValue: (c) => cacCents(c),
      cell: (c) => cac(c, cacLimitsCents[c.channel]),
    },
  ];

  return (
    <Card className="min-w-0 gap-2 p-4" data-testid="metrics-channels">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-bold">{t("title")}</h2>
        <span className="text-xs text-muted-foreground">{t("formula")}</span>
      </div>
      <div className="overflow-x-auto text-[13px]">
        <DataTable
          columns={columns}
          rows={metricsChannels}
          rowKey={(c) => c.channel}
          totals={{
            channel: t("total"),
            spend: money(total.spendCents),
            dialogs: total.dialogs,
            leads: total.leads,
            agreed: total.agreed,
            share: share(total.agreed, total.leads),
            paid: total.paid,
            revenue: money(total.revenueCents),
            cac: cac(total),
          }}
          footnote={t("fewData", { min: MIN_N })}
        />
      </div>
    </Card>
  );
}
