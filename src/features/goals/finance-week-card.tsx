import { useTranslations } from "next-intl";
import { Card, CardLabel } from "@/components/ui/card";
import { financeWeek } from "@/demo/company";
import { weekProfitCents } from "@/demo/selectors";
import { formatDate } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";

/** "ФИНАНСЫ · НЕДЕЛЯ 30/11–06/12" (owner only). */
export function FinanceWeekCard() {
  const t = useTranslations("goals.finance");
  const range = `${formatDate(financeWeek.from).slice(0, 5)}–${formatDate(financeWeek.to).slice(0, 5)}`;
  const row = (label: string, value: string, strong = false) => (
    <div className="flex justify-between">
      <dt>{label}</dt>
      <dd className={strong ? "font-bold text-success" : "font-semibold"}>{value}</dd>
    </div>
  );
  return (
    <Card className="gap-2 p-4 text-[13px]" data-testid="finance-week">
      <CardLabel>{t("label", { range })}</CardLabel>
      <dl className="flex flex-col gap-2 tabular-nums">
        {row(t("revenue"), formatMoneyWhole(financeWeek.revenueCents))}
        {row(t("costs"), formatMoneyWhole(financeWeek.costsCents))}
        <div className="border-t border-border" />
        {row(t("profit"), formatMoneyWhole(weekProfitCents()), true)}
      </dl>
    </Card>
  );
}
