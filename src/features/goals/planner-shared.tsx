"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useDemoRole } from "@/components/shell/demo-role";
import { aiUsageDays } from "@/demo/ai-usage";
import type { PlannerRun } from "@/demo/goals-planner";
import { aiConnections, aiRoutes } from "@/demo/settings";
import type { Locale } from "@/i18n/config";
import { formatClock, formatDayParts } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { homeFor } from "@/lib/permissions";
import { plannerRunCostCents } from "./planner-logic";

/** "← Цели" above the Planner screens. */
export function BackToGoals() {
  const t = useTranslations("goals.planner");
  return (
    <Link
      href="/goals"
      className="inline-flex min-h-11 items-center gap-1.5 self-start text-sm text-primary hover:underline md:min-h-8"
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      {t("back")}
    </Link>
  );
}

/** Shown instead of a Planner screen to roles other than the owner. */
export function OwnerOnly({ text }: { text: string }) {
  const tShell = useTranslations("shell");
  const [role] = useDemoRole();
  return (
    <Card className="items-start gap-3 p-4" data-testid="no-access">
      <h1 className="text-lg font-semibold">{tShell("noAccessTitle")}</h1>
      <p className="text-sm text-muted-foreground">{text}</p>
      <Button asChild className="self-start">
        <Link href={homeFor(role)}>{tShell("noAccessHome")}</Link>
      </Button>
    </Card>
  );
}

/** "пн 07/12 в 07:30" in the reader's language. */
export function useRunDay(): (iso: string) => string {
  const t = useTranslations("goals.planner");
  const locale = useLocale() as Locale;
  return (iso) => {
    const { weekday, date } = formatDayParts(iso.slice(0, 10), locale);
    return t("dayAt", { day: `${weekday} ${date}`, time: formatClock(iso) });
  };
}

/**
 * "Claude (отчёты) · R$ 3,10": the model routed to Planner reports in
 * Settings → ИИ (A-26) and the run cost from Reports → Расход ИИ (A-25b).
 */
export function RunModelLine({ run }: { run: PlannerRun }) {
  const t = useTranslations("goals.planner");
  const route = aiRoutes.find((r) => r.useCase === "plannerReports");
  const connection = aiConnections.find((c) => c.id === route?.connectionId);
  const cost = route ? plannerRunCostCents(aiUsageDays, run.usageDate, route.connectionId) : 0;
  return (
    <span data-testid="planner-run-model">
      {t("modelCost", { model: connection?.name ?? "—", cost: formatMoney(cost) })}
    </span>
  );
}
