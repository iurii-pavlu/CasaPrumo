"use client";

import { useLocale, useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { StatusChip } from "@/components/blocks/status-chip";
import { launchOkrTarget } from "@/demo/goals-week";
import { formatMoneyWhole } from "@/lib/format";
import { useGoalsData } from "./goals-context";

/** "Карта городов": city stages and the launch rule (S-01, GUESS; editable in Settings later). */
export function CitiesSheet({
  open,
  onOpenChange,
  score,
  showProfit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  score: number;
  showProfit: boolean;
}) {
  const t = useTranslations("goals.citiesMap");
  const tCities = useTranslations("cities");
  const locale = useLocale();
  const { cities, sprint, sprintProfitCents } = useGoalsData().overview;
  const fmt = (n: number) => n.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 2 });
  const stages = [
    { id: "now" as const, tone: "green" as const, ids: cities.filter((c) => c.status === "active") },
    {
      id: "next" as const,
      tone: "amber" as const,
      ids: cities.filter((c) => c.launchConditionKey === "okrAndProfit"),
    },
    {
      id: "later" as const,
      tone: "neutral" as const,
      ids: cities.filter((c) => c.launchConditionKey === "later"),
    },
  ];
  return (
    <Drawer open={open} onOpenChange={onOpenChange} title={t("title")} description={t("description")}>
      <ol className="flex flex-col gap-3 text-[13px]">
        {stages
          .filter((s) => s.ids.length > 0)
          .map((s) => (
            <li key={s.id} className="flex flex-col gap-1 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <b>{s.ids.map((c) => tCities(c.id)).join(", ")}</b>
                <StatusChip tone={s.tone}>{t(`stage.${s.id}`)}</StatusChip>
              </div>
              {s.id === "next" && (
                <p className="text-ink-soft">
                  {t("rule", {
                    target: fmt(launchOkrTarget),
                    // A preparation has no score for the launch rule (B-51b).
                    score: sprint.preparation ? "—" : fmt(score),
                    profit:
                      showProfit && sprintProfitCents !== null ? formatMoneyWhole(sprintProfitCents) : "—",
                  })}
                </p>
              )}
            </li>
          ))}
      </ol>
      <p className="text-xs text-muted-foreground">{t("editNote")}</p>
    </Drawer>
  );
}
