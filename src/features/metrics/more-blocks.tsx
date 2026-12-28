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
import { formatClock, formatDate, formatDayMonth, localDateOf } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CacFigure, DataSource } from "./data";
import { How, type HowMetric } from "./how-counted";
import { cacCents, marginToCac, MIN_N, pct } from "./logic";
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
          <How of="ai_mention_rate" place="ai" />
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

interface UnitRow {
  label: string;
  how: HowMetric | readonly HowMetric[];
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
      how: "cac",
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
        how: "margin_to_cac",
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
      how: "avg_ticket",
      sub: join(t("target", { value: formatMoneyWhole(company.targetTicketCents) }), orders(u.paidOrders)),
      value: u.avgTicketCents === null ? dash : formatMoneyWhole(u.avgTicketCents),
      tone: u.avgTicketCents === null ? undefined : few(u.paidOrders),
    },
    ...(detailed && margin
      ? [
          {
            label: t("installer", { percent: pct(margin.installerCents, margin.revenueCents) ?? 0 }),
            how: "order_margin" as const,
            value: `−${formatMoneyWhole(margin.installerCents)}`,
          },
          {
            label: t("consumables"),
            how: "order_margin" as const,
            value: `−${formatMoneyWhole(margin.consumablesCents)}`,
          },
          {
            label: t("travel"),
            how: "order_margin" as const,
            value: `−${formatMoneyWhole(margin.travelCents)}`,
          },
          { label: t("tax"), how: "order_margin" as const, value: `−${formatMoneyWhole(margin.taxCents)}` },
        ]
      : []),
    ...(u.margin === "hidden"
      ? []
      : [
          {
            label: t("margin"),
            how: ["order_margin", "order_margin_rate"] as const,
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
            <span className="flex items-center gap-2 text-sm">
              {r.label}
              <How of={r.how} place="unit" />
            </span>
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

const statusDot: Record<DataSource["status"], string> = {
  ok: "bg-success",
  manual: "bg-primary",
  waiting: "bg-[#9AA5AF]",
  stale: "bg-warning",
};

/** Where the numbers come from, how fresh they are and which should be fresher (C-13). */
export function SourcesStrip() {
  const t = useTranslations("metrics.sources");
  const { dataSources, today } = useMetricsData();
  const when = (at: string) => {
    const day = localDateOf(at);
    const time = formatClock(at);
    if (day === today) return t("today", { time });
    // Within the year the day and month are enough.
    return t("day", {
      date: day.slice(0, 4) === today.slice(0, 4) ? formatDayMonth(day) : formatDate(day),
      time,
    });
  };
  return (
    <Card className="gap-2 p-4" data-testid="data-sources">
      <CardLabel>{t("title")}</CardLabel>
      <ul className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {dataSources.map((s) => (
          <li key={s.id} className="flex items-start gap-2" data-testid={`source-${s.id}`}>
            <span
              className={cn("mt-1.5 size-2 shrink-0 rounded-full", statusDot[s.status])}
              aria-hidden="true"
            />
            <span className="flex min-w-0 flex-col items-start gap-0.5">
              <span className="font-medium">{t(`name.${s.id}`)}</span>
              <span className="text-xs text-muted-foreground">
                {s.status !== "stale" && <span className="sr-only">{t(`status.${s.status}`)}: </span>}
                {t(`note.${s.note}`, {
                  when: s.at ? when(s.at) : "",
                  through: s.through ? formatDayMonth(s.through) : "",
                })}
              </span>
              {s.status === "stale" && <Badge variant="warning">{t("status.stale")}</Badge>}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
