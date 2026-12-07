"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Lock } from "lucide-react";
import { LocaleSwitch } from "@/components/common/locale-switch";
import { cities } from "@/demo/company";
import { averageOkrScore } from "@/demo/selectors";
import type { CityId } from "@/demo/types";
import { cn } from "@/lib/utils";

type CityFilter = CityId | "all";

/** City filter tabs; cities not launched yet are locked with their launch condition. */
export function CityTabs() {
  const t = useTranslations("cities");
  const locale = useLocale();
  const tShell = useTranslations("shell");
  const [selected, setSelected] = useState<CityFilter>("all");

  const tabs: { id: CityFilter; label: string }[] = [
    { id: "all", label: t("all") },
    ...cities.filter((c) => c.status === "active").map((c) => ({ id: c.id as CityFilter, label: t(c.id) })),
  ];

  return (
    <div className="flex items-center gap-4 border-b border-[#D5DCE2] bg-white/60 px-4 text-sm md:px-6">
      <nav aria-label={tShell("citiesNav")} className="flex min-w-0 flex-1 gap-5 overflow-x-auto">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            aria-pressed={selected === tab.id}
            onClick={() => setSelected(tab.id)}
            className={cn(
              "min-h-11 border-b-2 whitespace-nowrap",
              selected === tab.id ? "border-ink font-semibold text-ink" : "border-transparent text-ink-soft",
            )}
          >
            {tab.label}
          </button>
        ))}
        {/* Only the next stage's cities are shown locked (docs/03_screens.md §4.1). */}
        {cities
          .filter((c) => c.launchConditionKey === "okrAndProfit")
          .map((c) => {
            const condition = t("launchCondition.okrAndProfit", {
              score: averageOkrScore().toLocaleString(locale),
            });
            return (
              <span
                key={c.id}
                title={condition}
                aria-disabled="true"
                className="flex min-h-11 items-center gap-1.5 whitespace-nowrap text-[#6B7680]"
              >
                <Lock className="size-3.5" aria-hidden="true" />
                {t(c.id)}
                <span className="sr-only">. {condition}</span>
              </span>
            );
          })}
      </nav>
      <LocaleSwitch />
    </div>
  );
}
