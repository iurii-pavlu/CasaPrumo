"use client";

import { useLocale, useTranslations } from "next-intl";
import { useCompanySettings } from "@/features/settings/use-company-settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { Experiment } from "@/demo/metrics";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import { marginCents, pct } from "./logic";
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

/** Sprint unit economics with the margin ÷ CAC check. */
export function UnitEconomicsCard({ detailed = false }: { detailed?: boolean }) {
  const t = useTranslations("metrics.unit");
  const { unitEconomics } = useMetricsData();
  const locale = useLocale();
  const u = unitEconomics;
  // The target is the owner's setting (Settings → Компания), shared with the quote.
  const [company] = useCompanySettings();
  const margin = marginCents(u);
  const ratio = margin / u.metaCacCents;
  const rows: { label: string; sub?: string; value: string; tone?: "bad" }[] = [
    {
      label: t("avgTicket"),
      sub: t("target", { value: formatMoneyWhole(company.targetTicketCents) }),
      value: formatMoneyWhole(u.avgTicketCents),
    },
    ...(detailed
      ? [
          { label: t("installer"), value: `−${formatMoneyWhole(u.installerCents)}` },
          { label: t("consumables"), value: `−${formatMoneyWhole(u.consumablesCents)}` },
          { label: t("travel"), value: `−${formatMoneyWhole(u.travelCents)}` },
          { label: t("tax"), value: `−${formatMoneyWhole(u.taxCents)}` },
        ]
      : []),
    {
      label: t("margin"),
      sub: detailed ? undefined : t("marginSub"),
      value: `${formatMoneyWhole(margin)} · ${pct(margin, u.avgTicketCents)}%`,
    },
    { label: t("cacBlended"), value: formatMoneyWhole(u.blendedCacCents) },
    {
      label: t("cacMeta"),
      sub: t("limit", { value: formatMoneyWhole(u.metaCacLimitCents) }),
      value: formatMoneyWhole(u.metaCacCents),
      tone: u.metaCacCents > u.metaCacLimitCents ? "bad" : undefined,
    },
    {
      label: t("marginToCac"),
      value: t("ratio", {
        ratio: ratio.toLocaleString(locale, { maximumFractionDigits: 1 }),
        norm: u.marginToCacNorm,
      }),
      tone: ratio < u.marginToCacNorm ? "bad" : undefined,
    },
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
          <b className={cn("text-right text-sm tabular-nums", r.tone === "bad" && "text-destructive")}>
            {r.value}
          </b>
        </div>
      ))}
      <p className="border-t border-border pt-2.5 text-xs text-muted-foreground">{t("ltvNote")}</p>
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
