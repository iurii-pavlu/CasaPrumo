"use client";

import { useLocale, useTranslations } from "next-intl";
import { KrProgress, ScoreChip } from "@/components/blocks/kr-progress";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Card, CardLabel } from "@/components/ui/card";
import type { KeyResult, Objective } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { useGoalsData } from "./goals-context";
import { formatKrValue, krProgress } from "./logic";

/** Reviews use the 5★ gold, as in the mockup. */
const krTone: Partial<Record<string, "gold">> = { kr4: "gold" };

interface Props {
  objective: Objective;
  /** Absent when the person may not change Goals: the key results only show. */
  onCheckIn?: (kr: KeyResult) => void;
}

/** Objective card: area, title, score chip and clickable KR bars (check-in). */
export function ObjectiveCard({ objective, onCheckIn }: Props) {
  const t = useTranslations("goals");
  const locale = useLocale() as Locale;
  const yesNo = { yes: t("kr.yes"), no: t("kr.no") };
  const { sprintFunnel, funnelObjectiveId } = useGoalsData().overview;
  return (
    <Card className="gap-3 p-4" data-testid={`objective-${objective.id}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <CardLabel>{objective.area[locale]}</CardLabel>
          <h3 className="text-[15px] leading-snug font-semibold">{objective.title[locale]}</h3>
        </div>
        <ScoreChip score={objective.score} locale={locale} />
      </div>
      {objective.keyResults.map((kr) => (
        <button
          key={kr.id}
          type="button"
          onClick={onCheckIn ? () => onCheckIn(kr) : undefined}
          disabled={!onCheckIn}
          aria-label={t("kr.checkInFor", { kr: kr.label[locale] })}
          className="-mx-1.5 rounded-md px-1.5 py-1 text-left hover:bg-surface"
        >
          <KrProgress
            label={kr.label[locale]}
            valueText={formatKrValue(kr, yesNo)}
            progress={krProgress(kr)}
            tone={krTone[kr.id]}
          />
        </button>
      ))}
      {objective.id === funnelObjectiveId && (
        <p className="text-xs text-muted-foreground">
          {t("kr.funnelNote", { contacts: sprintFunnel.contacts, agreed: sprintFunnel.agreedQuotes })}
        </p>
      )}
      <DiscussButton topic={objective.area[locale]} className="-ml-2 self-start" />
    </Card>
  );
}
