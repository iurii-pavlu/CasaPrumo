/**
 * Price test analytics (S-07): one row per price step with quotes sent,
 * accepted, refused "дорого", average ticket and the ceiling flag. Pure and
 * unit-tested; Phase B runs the same rules over `quotes` (docs/BACKEND.md §2).
 */
import type { RefusalReason } from "@/demo/orders-board";
import type { PriceStepId } from "@/demo/pricing";
import type { OrderStatus } from "@/demo/types";
import { roundCents } from "@/lib/money";
import type { BoardOrder } from "./logic";

export interface PriceTestRow {
  step: PriceStepId;
  sent: number;
  accepted: number;
  refused: number;
  tooExpensive: number;
  /** Sum of the accepted quotes, integer cents. */
  acceptedCents: number;
  /** Average of the accepted quotes, integer cents; null with none accepted. */
  avgTicketCents: number | null;
  /** Fewer quotes than the rule needs: greyed "мало данных". */
  belowMinN: boolean;
  /** More than half the refusals are "дорого" with enough quotes. */
  ceiling: boolean;
}

export interface PriceTestRule {
  minQuotes: number;
  /** Share of "дорого" among refusals above which a step is the ceiling, basis points. */
  tooExpensiveShareBp: number;
}

/** Statuses after the client agreed to the quote. */
const acceptedStatuses: readonly OrderStatus[] = ["job_scheduled", "paid"];

type Outcome = "accepted" | "refused" | "pending";

export function quoteOutcome(status: OrderStatus): Outcome {
  if (acceptedStatuses.includes(status)) return "accepted";
  if (status === "lost") return "refused";
  return "pending";
}

export function priceTestRows(
  orders: readonly BoardOrder[],
  stepByOrder: Readonly<Record<string, PriceStepId>>,
  seedRefusals: Readonly<Record<string, RefusalReason>>,
  steps: readonly PriceStepId[],
  rule: PriceTestRule,
): PriceTestRow[] {
  return steps.map((step) => {
    const quoted = orders.filter((o) => stepByOrder[o.number] === step && o.amountCents !== null);
    const accepted = quoted.filter((o) => quoteOutcome(o.status) === "accepted");
    const refused = quoted.filter((o) => quoteOutcome(o.status) === "refused");
    const tooExpensive = refused.filter(
      (o) => (o.refusalReason ?? seedRefusals[o.number]) === "too_expensive",
    ).length;
    const acceptedSum = accepted.reduce((sum, o) => sum + (o.amountCents ?? 0), 0);
    const belowMinN = quoted.length < rule.minQuotes;
    return {
      step,
      sent: quoted.length,
      accepted: accepted.length,
      refused: refused.length,
      tooExpensive,
      acceptedCents: acceptedSum,
      avgTicketCents: accepted.length ? roundCents(acceptedSum / accepted.length) : null,
      belowMinN,
      ceiling:
        !belowMinN && refused.length > 0 && tooExpensive * 10_000 > refused.length * rule.tooExpensiveShareBp,
    };
  });
}

/** Totals row; the average ticket is over all accepted quotes, not an average of averages. */
export function priceTestTotals(rows: readonly PriceTestRow[]) {
  const sent = rows.reduce((s, r) => s + r.sent, 0);
  const accepted = rows.reduce((s, r) => s + r.accepted, 0);
  const refused = rows.reduce((s, r) => s + r.refused, 0);
  const tooExpensive = rows.reduce((s, r) => s + r.tooExpensive, 0);
  const acceptedSum = rows.reduce((s, r) => s + r.acceptedCents, 0);
  return {
    sent,
    accepted,
    refused,
    tooExpensive,
    avgTicketCents: accepted ? roundCents(acceptedSum / accepted) : null,
  };
}

/** The lowest step flagged as the ceiling, if any. */
export function ceilingStep(rows: readonly PriceTestRow[]): PriceStepId | null {
  return rows.find((r) => r.ceiling)?.step ?? null;
}
