"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Check, X } from "lucide-react";
import { useCompanySettings } from "@/features/settings/use-company-settings";
import { Drawer } from "@/components/blocks/drawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { Experiment } from "@/demo/metrics";
import { formatClock, formatDate } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import { marginCents, pct } from "./logic";
import { useMetricsData } from "./metrics-context";

/** "Do assistants recommend us?" — weekly check (S-17). */
export function AiVisibilityCard() {
  const t = useTranslations("metrics.ai");
  const { aiVisibility } = useMetricsData();
  const [drawer, setDrawer] = useState<"competitors" | "plan" | "answers" | null>(null);
  const total = aiVisibility.questions * aiVisibility.perAssistant.length;
  const mentions = aiVisibility.perAssistant.reduce((a, p) => a + p.mentions, 0);
  const checkedAt = new Date(aiVisibility.checkedAt);

  return (
    <Card className="grid gap-5 p-5 md:grid-cols-3" data-testid="ai-visibility">
      <div className="flex flex-col gap-1.5">
        <CardLabel>
          {t("title", { date: formatDate(aiVisibility.checkedAt).slice(0, 5), time: formatClock(checkedAt) })}
        </CardLabel>
        <div className="flex items-baseline gap-2">
          <span className="text-4xl font-bold">{pct(mentions, total)}%</span>
          <span className="text-sm text-muted-foreground">{t("answers", { n: mentions, d: total })}</span>
        </div>
        <p className="text-sm">
          {t("scope", {
            questions: aiVisibility.questions,
            assistants: aiVisibility.perAssistant.length,
            goal: aiVisibility.goal.questions,
            date: formatDate(aiVisibility.goal.by).slice(0, 5),
          })}
        </p>
        <p className="text-xs text-muted-foreground">{t("apiNote")}</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <CardLabel>{t("mentionedBy")}</CardLabel>
        {aiVisibility.perAssistant.map((a) => (
          <div key={a.id} className="grid grid-cols-[6rem_minmax(0,1fr)_3.5rem] items-center gap-2 text-sm">
            <span>{t(`assistants.${a.id}`)}</span>
            <span className="h-2 rounded-full bg-[#EEF1F4]">
              <span
                className="block h-2 rounded-full bg-primary"
                style={{ width: `${Math.max((a.mentions / aiVisibility.questions) * 100, 1.5)}%` }}
              />
            </span>
            <b className="text-right tabular-nums">
              {t("counts", { n: a.mentions, d: aiVisibility.questions })}
            </b>
          </div>
        ))}
        <p className="pt-1 text-[13px] text-ink-soft">
          {t("competitors", { count: aiVisibility.competitors.length })}{" "}
          <button
            type="button"
            className="font-semibold text-primary"
            onClick={() => setDrawer("competitors")}
          >
            {t("list")}
          </button>
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <CardLabel>{t("readinessTitle")}</CardLabel>
        {aiVisibility.readiness.map((r) => (
          <div key={r.id} className="flex items-center gap-2 border-b border-border py-1.5 text-sm">
            {r.done ? (
              <Check className="size-4 shrink-0 text-success" aria-label={t("done")} />
            ) : (
              <X className="size-4 shrink-0 text-destructive" aria-label={t("notDone")} />
            )}
            <span className="flex-1">{t(`readiness.${r.id}.label`)}</span>
            <span className="text-xs text-muted-foreground">{t(`readiness.${r.id}.state`)}</span>
          </div>
        ))}
        <div className="flex flex-wrap gap-2 pt-2">
          <Button variant="outline" size="sm" onClick={() => setDrawer("plan")}>
            {t("plan")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setDrawer("answers")}>
            {t("sampleAnswers")}
          </Button>
        </div>
      </div>

      <Drawer
        open={drawer !== null}
        onOpenChange={(open) => !open && setDrawer(null)}
        title={drawer ? t(`drawer.${drawer}`) : ""}
      >
        <div className="flex flex-col gap-3 px-4 pb-4 text-sm" data-testid="ai-drawer">
          {drawer === "competitors" &&
            aiVisibility.competitors.map((c) => (
              <div key={c.name} className="flex justify-between border-b border-border pb-2">
                <span>{c.name}</span>
                <span className="text-muted-foreground">{t("mentions", { count: c.mentions })}</span>
              </div>
            ))}
          {drawer === "plan" &&
            aiVisibility.readiness
              .filter((r) => !r.done)
              .map((r, i) => (
                <div key={r.id} className="flex gap-2 border-b border-border pb-2">
                  <b className="tabular-nums">{i + 1}.</b>
                  <span>{t(`readiness.${r.id}.step`)}</span>
                </div>
              ))}
          {drawer === "answers" &&
            aiVisibility.sampleAnswers.map((a) => (
              <article key={a.question} className="flex flex-col gap-1 rounded-xl bg-surface p-3">
                <CardLabel>{t(`assistants.${a.assistant}`)}</CardLabel>
                <b>{a.question}</b>
                <p className="text-ink-soft">{a.answer}</p>
              </article>
            ))}
          {drawer !== "answers" && <p className="text-xs text-muted-foreground">{t("drawerNote")}</p>}
        </div>
      </Drawer>
    </Card>
  );
}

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
