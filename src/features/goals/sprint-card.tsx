"use client";

import { useLocale, useTranslations } from "next-intl";
import { CheckCircle2, Circle } from "lucide-react";
import { KrProgress } from "@/components/blocks/kr-progress";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { launchOkrTarget } from "@/demo/goals-week";
import { formatMoneyWhole } from "@/lib/format";
import { useGoalsData } from "./goals-context";

const fmtScore = (n: number, locale: string) =>
  n.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 2 });

interface Props {
  score: number;
  /** Finance figures only for roles that see Finance. */
  showProfit: boolean;
  onCitiesMap: () => void;
}

/** "СПРИНТ 1 · 60 ДНЕЙ": cities, sprint day, average OKR score and launch conditions. */
export function SprintCard({ score, showProfit, onCitiesMap }: Props) {
  const t = useTranslations("goals");
  const tCities = useTranslations("cities");
  const locale = useLocale();
  const { sprint, cities, sprintProfitCents } = useGoalsData().overview;
  const active = cities.filter((c) => c.status === "active").map((c) => tCities(c.id));
  const next = cities.filter((c) => c.launchConditionKey === "okrAndProfit").map((c) => tCities(c.id));
  const names = (list: string[]) => new Intl.ListFormat(locale, { type: "conjunction" }).format(list);
  // The preparation before a sprint never opens new cities (PLANNER_DEV §3.2, B-51b).
  const okrMet = !sprint.preparation && score >= launchOkrTarget;
  const profitMet = sprintProfitCents !== null && sprintProfitCents > 0;

  const condition = (met: boolean, text: string) => (
    <li className="flex items-center gap-2">
      {met ? (
        <CheckCircle2 className="size-4 shrink-0 text-success" aria-label={t("sprint.met")} />
      ) : (
        <Circle className="size-4 shrink-0 text-warning" aria-label={t("sprint.notMet")} />
      )}
      {text}
    </li>
  );

  return (
    <Card className="gap-3 p-4" data-testid="sprint-card">
      <CardLabel>
        {sprint.preparation
          ? t("sprint.preparationLabel", { length: sprint.length })
          : t("sprint.label", { number: sprint.number, length: sprint.length })}
      </CardLabel>
      <h2 className="font-semibold">{t("sprint.cities", { names: names(active) })}</h2>
      <KrProgress
        label={t("sprint.day")}
        valueText={t("sprint.dayValue", { day: sprint.day, length: sprint.length })}
        progress={sprint.length > 0 ? sprint.day / sprint.length : 0}
      />
      <div className="flex items-baseline gap-2">
        <span className="text-4xl font-bold tabular-nums">{fmtScore(score, locale)}</span>
        <span className="text-[13px] text-muted-foreground">
          {t("sprint.score", { target: fmtScore(launchOkrTarget, locale) })}
        </span>
      </div>
      {next.length > 0 && (
        <div className="flex flex-col gap-2 text-[13px]">
          <span className="font-semibold text-ink-soft">
            {t("sprint.launchWhen", { names: names(next) })}
          </span>
          <ul className="flex flex-col gap-1.5">
            {condition(
              okrMet,
              sprint.preparation
                ? t("sprint.okrConditionPreparation", { target: fmtScore(launchOkrTarget, locale) })
                : t("sprint.okrCondition", {
                    target: fmtScore(launchOkrTarget, locale),
                    score: fmtScore(score, locale),
                  }),
            )}
            {condition(
              profitMet,
              showProfit && sprintProfitCents !== null
                ? t("sprint.profitCondition", { value: formatMoneyWhole(sprintProfitCents) })
                : t("sprint.profitConditionHidden"),
            )}
          </ul>
        </div>
      )}
      <Button onClick={onCitiesMap} className="min-h-11 font-semibold">
        {t("sprint.citiesMap")}
      </Button>
    </Card>
  );
}
