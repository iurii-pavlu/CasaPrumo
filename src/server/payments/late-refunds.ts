/**
 * Late devoluções (S1d-3, docs/plans/s1-refunds.md § "Late devoluções"). A
 * refund can be made long after its Pix: the Pix rules let the receiver send
 * money back for some 90 days after it came (UNVERIFIED: the length is the
 * commonly cited one; neither the BCB regulation nor Banco Inter's own
 * documentation could be read here, check it at the bank in B-25b), and the
 * webhook may not be called for it. The reconcile run lists only the last 24
 * hours (7 days at most), so a devolução made ten days later would be in no
 * book.
 *
 * Once a night the worker lists the Pix the bank received in the last
 * `LATE_REFUND_DAYS` days, in windows of at most 7 days (the bank's limit per
 * call), and passes each Pix the panel already knows that carries a refund
 * through `bookPix`: a repeat books only what is new (the refund row and its
 * minus line, the order's state, the urgent message, S1d-1 and S2). Nothing
 * else is booked here: a Pix with a refund that the panel does not know is the reconcile run's
 * (it told the owner when its window was cut), so it is only counted and
 * named in the server log. A window the bank does not answer is skipped and
 * counted; the rest still runs, and the run then fails so that `job_runs`
 * shows it and the job retries once.
 */
import { inArray } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import { systemContext } from "@/server/audit/context";
import type { DbExecutor } from "@/server/audit/types";
import { AccrualError } from "@/server/payouts/accrual";
import { bookPix, BookingError } from "./booking";
import { MAX_LIST_WINDOW_MS } from "./format";
import { listWindow } from "./reconcile";
import type { PixProvider, ReceivedPix } from "./types";
import type { BookedPix } from "./webhook-intake";

/** How far back the night run looks: 90 days and a margin (UNVERIFIED, see the header). */
export const LATE_REFUND_DAYS = 100;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface LateRefundsResult {
  from: Date;
  to: Date;
  windows: number;
  /** Windows the bank did not answer for (left for the next night). */
  failedWindows: number;
  /** Pix listed, each EndToEndId once. */
  listed: number;
  /** Known Pix with a refund that were read again. */
  checked: number;
  /** Those that booked or reported something new. */
  booked: BookedPix[];
  /** Pix the panel does not know (the reconcile run's): counted, not booked. */
  unknown: number;
  /** Known Pix that could not be booked again (`BookingError`, `AccrualError`). */
  skipped: string[];
}

/** The windows of at most 7 days that cover `[from, to)`, oldest first. */
export function lateRefundWindows(from: Date, to: Date): { from: Date; to: Date }[] {
  const windows: { from: Date; to: Date }[] = [];
  for (let start = from.getTime(); start < to.getTime(); start += MAX_LIST_WINDOW_MS)
    windows.push({ from: new Date(start), to: new Date(Math.min(start + MAX_LIST_WINDOW_MS, to.getTime())) });
  return windows;
}

async function knownOf(db: DbExecutor, e2eIds: string[]): Promise<Set<string>> {
  if (e2eIds.length === 0) return new Set();
  return db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    const rows = await tx
      .select({ e2eId: schema.payments.e2eId })
      .from(schema.payments)
      .where(inArray(schema.payments.e2eId, e2eIds));
    return new Set(rows.map((r) => r.e2eId).filter((id): id is string => id !== null));
  });
}

export async function sweepLateRefunds(
  db: DbExecutor,
  provider: PixProvider,
  now: Date = new Date(),
  days: number = LATE_REFUND_DAYS,
): Promise<LateRefundsResult> {
  const to = now;
  const from = new Date(now.getTime() - days * DAY_MS);
  const windows = lateRefundWindows(from, to);
  const ctx = systemContext("job");
  const result: LateRefundsResult = {
    from,
    to,
    windows: windows.length,
    failedWindows: 0,
    listed: 0,
    checked: 0,
    booked: [],
    unknown: 0,
    skipped: [],
  };
  const seen = new Set<string>();
  for (const window of windows) {
    let pix: ReceivedPix[];
    try {
      pix = (await listWindow(provider, window.from, window.to)).pix.filter((p) => !seen.has(p.e2eId));
    } catch (error) {
      result.failedWindows += 1;
      console.error(
        `[pix] late refunds: window ${window.from.toISOString()} not listed: ${(error as Error).name}`,
      );
      continue;
    }
    for (const p of pix) seen.add(p.e2eId);
    result.listed += pix.length;
    const withRefunds = pix.filter((p) => p.refunds.length > 0);
    const known = await knownOf(
      db,
      withRefunds.map((p) => p.e2eId),
    );
    result.unknown += withRefunds.filter((p) => !known.has(p.e2eId)).length;
    for (const p of withRefunds.filter((x) => known.has(x.e2eId))) {
      result.checked += 1;
      try {
        const outcome = await bookPix(db, ctx, p, { provider: provider.name, source: "reconcile" }, now);
        if (outcome.kind === "duplicate" && (outcome.refundsBooked || outcome.refundsReported > 0))
          result.booked.push({ pix: p, outcome });
      } catch (error) {
        if (!(error instanceof BookingError) && !(error instanceof AccrualError)) throw error;
        result.skipped.push(p.e2eId);
        console.error(`[pix] late refunds: not booked: ${error.name} ${error.code}`);
      }
    }
  }
  return result;
}
