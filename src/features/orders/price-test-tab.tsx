"use client";

import { useTranslations } from "next-intl";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { smallN } from "@/components/blocks/logic";
import { StatusChip } from "@/components/blocks/status-chip";
import { Card, CardLabel } from "@/components/ui/card";
import { formatDate } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import { stepsInForce, type WeeklyStepId } from "@/features/quote/price-list";
import { usePriceList } from "@/features/quote/price-list-context";
import { ceilingStep, priceTestTotals, type PriceTestRow } from "./price-test";

interface Props {
  rows: readonly PriceTestRow[];
  start: string;
  minQuotes: number;
  weekStep: WeeklyStepId;
  /** Owner only; others see the step as text. */
  onWeekStepChange?: (step: WeeklyStepId) => void;
  /** Table instead of cards on phones. */
  table: boolean;
}

/** "67% · 4 из 6", or "—" with nothing to divide by. */
function Share({ numerator, denominator }: { numerator: number; denominator: number }) {
  const t = useTranslations("blocks");
  const { percent } = smallN(numerator, denominator, 0);
  if (percent === null) return <span>—</span>;
  return (
    <span className="tabular-nums">
      {percent}%
      <span className="text-xs text-muted-foreground"> · {t("counts", { numerator, denominator })}</span>
    </span>
  );
}

/**
 * Orders → Тест цен (S-07): per price step, quotes sent, accepted, conversion,
 * average ticket and the share of "дорого" among refusals. Rows below the
 * minimum number of quotes are greyed "мало данных"; the ceiling step is red.
 */
export function PriceTestTab({ rows, start, minQuotes, weekStep, onWeekStepChange, table }: Props) {
  const t = useTranslations("orders.priceTest");
  const tStep = useTranslations("quote.priceSteps");
  const priceList = usePriceList();
  const totals = priceTestTotals(rows);
  const ceiling = ceilingStep(rows);

  const stepCell = (r: PriceTestRow) => (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <b className="font-semibold">{tStep(r.step)}</b>
      {r.step === weekStep && <StatusChip tone="neutral">{t("thisWeek")}</StatusChip>}
      {r.ceiling && <StatusChip tone="red">{t("ceiling")}</StatusChip>}
      {r.sent === 0 ? (
        <span className="text-xs text-muted-foreground">{t("notRun")}</span>
      ) : (
        r.belowMinN && <span className="text-xs text-muted-foreground">{t("smallN")}</span>
      )}
    </span>
  );
  const ticket = (cents: number | null) => (cents === null ? "—" : formatMoneyWhole(cents));
  const dim = (r: PriceTestRow) => r.belowMinN && !r.ceiling;

  const columns: Column<PriceTestRow>[] = [
    { id: "step", header: t("col.step"), cell: stepCell },
    { id: "sent", header: t("col.sent"), align: "right", sortValue: (r) => r.sent, cell: (r) => r.sent },
    {
      id: "accepted",
      header: t("col.accepted"),
      align: "right",
      sortValue: (r) => r.accepted,
      cell: (r) => r.accepted,
    },
    {
      id: "conversion",
      header: t("col.conversion"),
      align: "right",
      sortValue: (r) => (r.sent ? r.accepted / r.sent : null),
      cell: (r) => <Share numerator={r.accepted} denominator={r.sent} />,
    },
    {
      id: "ticket",
      header: t("col.ticket"),
      align: "right",
      sortValue: (r) => r.avgTicketCents,
      cell: (r) => <span className="tabular-nums">{ticket(r.avgTicketCents)}</span>,
    },
    {
      id: "tooExpensive",
      header: t("col.tooExpensive"),
      align: "right",
      sortValue: (r) => (r.refused ? r.tooExpensive / r.refused : null),
      cell: (r) => <Share numerator={r.tooExpensive} denominator={r.refused} />,
    },
  ];
  // Greyed rows: the data table has no row styling, so each cell is wrapped.
  const styled = columns.map((c) => ({
    ...c,
    cell: (r: PriceTestRow) => (
      <span
        className={cn(dim(r) && "text-muted-foreground/80", r.ceiling && "text-destructive")}
        data-below-min-n={dim(r) || undefined}
      >
        {c.cell(r)}
      </span>
    ),
  }));

  const selector = onWeekStepChange ? (
    <label className="flex flex-col gap-1 text-[13px] md:flex-row md:items-center md:gap-2">
      <span className="text-ink-soft">{t("weekStep")}</span>
      <select
        value={weekStep}
        onChange={(e) => onWeekStepChange(e.target.value as WeeklyStepId)}
        className="min-h-11 rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9"
      >
        {stepsInForce(priceList).map((s) => (
          <option key={s} value={s}>
            {tStep(s)}
          </option>
        ))}
      </select>
    </label>
  ) : (
    <p className="text-[13px]" data-testid="week-step-readonly">
      {t("weekStepReadOnly", { step: tStep(weekStep) })}
    </p>
  );

  return (
    <div className="flex flex-col gap-3" data-testid="price-test-tab">
      <Card className="gap-3 p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div className="flex flex-col gap-1">
            <CardLabel>{t("title", { date: formatDate(start).slice(0, 5) })}</CardLabel>
            <p className="text-[13px] font-semibold" data-testid="price-test-verdict">
              {ceiling ? t("ceilingFound", { step: tStep(ceiling) }) : t("noCeiling", { minN: minQuotes })}
            </p>
            <p className="text-xs text-muted-foreground">{t("rule", { minN: minQuotes })}</p>
          </div>
          <div className="flex flex-col gap-1 md:items-end">
            {selector}
            <p className="text-xs text-muted-foreground md:max-w-[280px] md:text-right">
              {t("weekStepHint")}
            </p>
          </div>
        </div>
      </Card>

      {table ? (
        <div className="overflow-x-auto" data-testid="price-test-table">
          <DataTable
            columns={styled}
            rows={rows}
            rowKey={(r) => r.step}
            totals={{
              step: <b className="font-semibold">{t("total")}</b>,
              sent: totals.sent,
              accepted: totals.accepted,
              conversion: <Share numerator={totals.accepted} denominator={totals.sent} />,
              ticket: ticket(totals.avgTicketCents),
              tooExpensive: <Share numerator={totals.tooExpensive} denominator={totals.refused} />,
            }}
            footnote={t("footnote")}
          />
        </div>
      ) : (
        <div
          role="list"
          aria-label={t("listLabel")}
          className="flex flex-col gap-2"
          data-testid="price-test-list"
        >
          {rows.map((r) => (
            <Card
              key={r.step}
              role="listitem"
              className={cn(
                "gap-1.5 p-3 text-[13px]",
                dim(r) && "text-muted-foreground",
                r.ceiling && "border-destructive",
              )}
              data-testid={`price-step-${r.step}`}
              data-below-min-n={dim(r) || undefined}
            >
              {stepCell(r)}
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
                <dt>{t("col.sent")}</dt>
                <dd className="text-right tabular-nums">{r.sent}</dd>
                <dt>{t("col.conversion")}</dt>
                <dd className="text-right">
                  <Share numerator={r.accepted} denominator={r.sent} />
                </dd>
                <dt>{t("col.ticket")}</dt>
                <dd className="text-right tabular-nums">{ticket(r.avgTicketCents)}</dd>
                <dt>{t("col.tooExpensive")}</dt>
                <dd className="text-right">
                  <Share numerator={r.tooExpensive} denominator={r.refused} />
                </dd>
              </dl>
            </Card>
          ))}
          <p className="text-xs text-muted-foreground">
            {t("totalLine", {
              sent: totals.sent,
              accepted: totals.accepted,
              ticket: ticket(totals.avgTicketCents),
            })}
          </p>
          <p className="text-xs text-muted-foreground">{t("footnote")}</p>
        </div>
      )}
    </div>
  );
}
