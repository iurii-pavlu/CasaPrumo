"use client";

import { useLocale, useTranslations } from "next-intl";
import { useCompanySettings } from "@/features/settings/use-company-settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { Experiment } from "@/demo/metrics";
import { formatDayMonth } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CacFigure } from "./data";
import { cacCents, marginToCac, MIN_N, pct } from "./logic";
import { useMetricsData } from "./metrics-context";

/** Experiment card: create → measure → conclude. Launch is local in the prototype. */
export function ExperimentCard({
  experiment,
  onLaunch,
  onEdit,
}: {
  experiment: Experiment;
  onLaunch?: () => void;
  onEdit?: () => void;
}) {
  const t = useTranslations("metrics.experiment");
  const locale = useLocale();
  const rows = ["hypothesis", "metric", "guardrail", "dates"] as const;
  return (
    <Card className="gap-3 p-5" data-testid={`experiment-${experiment.id}`}>
      <div className="flex items-start justify-between gap-3">
        <CardLabel>{t("label")}</CardLabel>
        <Badge
          variant={
            experiment.status === "running" ? "info" : experiment.status === "done" ? "success" : "neutral"
          }
        >
          {t(`status.${experiment.status}`)}
        </Badge>
      </div>
      <h3 className="text-base font-bold">{experiment.title[locale]}</h3>
      <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
        {rows.map((r) => (
          <div key={r} className="contents">
            <dt className="text-muted-foreground">{t(r)}</dt>
            <dd>{experiment[r][locale]}</dd>
          </div>
        ))}
        {experiment.result && (
          <div className="contents">
            <dt className="text-muted-foreground">{t("result")}</dt>
            <dd className="font-semibold">{experiment.result[locale]}</dd>
          </div>
        )}
      </dl>
      {experiment.status === "draft" && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={onLaunch}>{t("launch")}</Button>
          <Button variant="outline" onClick={onEdit}>
            {t("edit")}
          </Button>
        </div>
      )}
    </Card>
  );
}

interface UnitRow {
  label: string;
  sub?: string;
  value: string;
  /** `few`: grey, on fewer than MIN_N orders; `bad`: past the owner's limit or norm. */
  tone?: "bad" | "few";
}

/**
 * Sprint unit economics: an order's margin, what a customer cost (blended and
 * per channel with ad spend) and margin ÷ CAC against the norm (BACKEND §20.2).
 * Every figure says how many orders are behind it; below MIN_N it is grey.
 */
export function UnitEconomicsCard({ detailed = false }: { detailed?: boolean }) {
  const t = useTranslations("metrics.unit");
  const { unitEconomics: u, cacLimitsCents } = useMetricsData();
  const locale = useLocale();
  // The target is the owner's setting (Settings → Компания), shared with the quote.
  const [company] = useCompanySettings();
  const margin = u.margin === "hidden" ? null : u.margin;
  const dash = "—";
  const few = (n: number): "few" | undefined => (n < MIN_N ? "few" : undefined);
  const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" · ");
  const orders = (n: number) => join(t("orders", { count: n }), n < MIN_N && t("fewData"));

  const cacRow = (label: string, c: CacFigure, limit?: number): UnitRow => {
    const cac = cacCents(c);
    return {
      label,
      sub: join(
        c.spendCents === null
          ? t("noSpend")
          : t("cacOf", { spend: formatMoneyWhole(c.spendCents), orders: t("orders", { count: c.paid }) }),
        cac !== null && c.paid < MIN_N && t("fewData"),
        limit !== undefined && t("limit", { value: formatMoneyWhole(limit) }),
        c.spendLate && t("spendLate", { date: formatDayMonth(c.spendLate) }),
      ),
      value: cac === null ? dash : formatMoneyWhole(cac),
      tone:
        cac === null ? undefined : (few(c.paid) ?? (limit !== undefined && cac > limit ? "bad" : undefined)),
    };
  };
  const ratioRow = (label: string, c: CacFigure): UnitRow[] => {
    const ratio = margin && marginToCac(margin.marginCents, c);
    if (!margin || ratio === null) return [];
    return [
      {
        label,
        value: t("ratio", {
          ratio: ratio.toLocaleString(locale, { maximumFractionDigits: 1 }),
          norm: u.marginToCacNorm,
        }),
        tone: few(Math.min(c.paid, margin.orders)) ?? (ratio < u.marginToCacNorm ? "bad" : undefined),
      },
    ];
  };

  const rows: UnitRow[] = [
    {
      label: t("avgTicket"),
      sub: join(t("target", { value: formatMoneyWhole(company.targetTicketCents) }), orders(u.paidOrders)),
      value: u.avgTicketCents === null ? dash : formatMoneyWhole(u.avgTicketCents),
      tone: u.avgTicketCents === null ? undefined : few(u.paidOrders),
    },
    ...(detailed && margin
      ? [
          {
            label: t("installer", { percent: pct(margin.installerCents, margin.revenueCents) ?? 0 }),
            value: `−${formatMoneyWhole(margin.installerCents)}`,
          },
          { label: t("consumables"), value: `−${formatMoneyWhole(margin.consumablesCents)}` },
          { label: t("travel"), value: `−${formatMoneyWhole(margin.travelCents)}` },
          { label: t("tax"), value: `−${formatMoneyWhole(margin.taxCents)}` },
        ]
      : []),
    ...(u.margin === "hidden"
      ? []
      : [
          {
            label: t("margin"),
            sub: join(!detailed && t("marginSub"), margin && orders(margin.orders)),
            value: margin
              ? join(
                  formatMoneyWhole(margin.marginCents),
                  margin.revenueCents > 0 && `${pct(margin.marginCents, margin.revenueCents)}%`,
                )
              : dash,
            tone: margin ? few(margin.orders) : undefined,
          },
        ]),
    cacRow(t("cacBlended"), u.blended),
    ...u.channels.map((c) =>
      cacRow(t("cacChannel", { channel: t(`adChannel.${c.channel}`) }), c, cacLimitsCents[c.channel]),
    ),
    ...ratioRow(t("marginToCacBlended"), u.blended),
    ...u.channels.flatMap((c) => ratioRow(t("marginToCac", { channel: t(`adChannel.${c.channel}`) }), c)),
  ];
  return (
    <Card className="gap-0 p-4" data-testid="unit-economics">
      <CardLabel className="pb-2">{t("title")}</CardLabel>
      {rows.map((r) => (
        <div key={r.label} className="flex items-start justify-between gap-3 border-t border-border py-2.5">
          <div className="flex flex-col">
            <span className="text-sm">{r.label}</span>
            {r.sub && <span className="text-xs text-muted-foreground">{r.sub}</span>}
          </div>
          <b
            className={cn(
              "shrink-0 text-right text-sm tabular-nums",
              r.tone === "bad" && "text-destructive",
              r.tone === "few" && "text-muted-foreground",
            )}
          >
            {r.value}
          </b>
        </div>
      ))}
      <p className="border-t border-border pt-2.5 text-xs text-muted-foreground">
        {u.margin === "hidden" ? `${t("marginHidden")} ` : ""}
        {t("ltvNote")}
      </p>
    </Card>
  );
}

const statusDot = { ok: "bg-success", manual: "bg-warning", waiting: "bg-[#9AA5AF]" } as const;

/** Where the numbers come from and how fresh they are. */
export function SourcesStrip() {
  const t = useTranslations("metrics.sources");
  const { dataSources } = useMetricsData();
  const locale = useLocale();
  return (
    <Card className="gap-2 p-4" data-testid="data-sources">
      <CardLabel>{t("title")}</CardLabel>
      <ul className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {dataSources.map((s) => (
          <li key={s.id} className="flex items-start gap-2">
            <span
              className={cn("mt-1.5 size-2 shrink-0 rounded-full", statusDot[s.status])}
              aria-hidden="true"
            />
            <span className="flex flex-col">
              <span className="font-medium">{s.label}</span>
              <span className="text-xs text-muted-foreground">
                <span className="sr-only">{t(`status.${s.status}`)}: </span>
                {s.freshness[locale]}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
