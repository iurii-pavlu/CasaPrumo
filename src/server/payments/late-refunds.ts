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
 * named in the server log. A window the bank does not answer, or whose listing
 * stops at the page limit, is counted; the rest still runs, and the run then
 * fails so that `job_runs` shows it and the job retries once (the nightly books
 * check tells the owner when no run has gone well for 3 days). A known Pix
 * whose refund cannot be booked and a record that cannot be read are
 * journalled and told to the owner once, as by the reconcile run.
 */
import { inArray, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import { systemContext } from "@/server/audit/context";
import { appendAuditEvents } from "@/server/audit/journal";
import type { DbExecutor } from "@/server/audit/types";
import { AccrualError } from "@/server/payouts/accrual";
import { bookPix, BookingError } from "./booking";
import { MAX_LIST_WINDOW_MS } from "./format";
import { alreadyJournalled, JOURNAL_LOCK, listWindow, type ReconcileAlert } from "./reconcile";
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
  /** Records the bank listed that cannot be read (`UnreadablePix.ref`), each once. */
  unreadable: string[];
  /** Windows whose listing stopped at the page limit (counted in `failedWindows` too). */
  cutWindows: number;
  /** What the owner must look at now, journalled once with the reconcile's own entries, or null. */
  alert: ReconcileAlert | null;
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
    unreadable: [],
    cutWindows: 0,
    alert: null,
  };
  const unreadable = new Set<string>();
  const seen = new Set<string>();
  for (const window of windows) {
    let pix: ReceivedPix[];
    try {
      const listed = await listWindow(provider, window.from, window.to);
      pix = listed.pix.filter((p) => !seen.has(p.e2eId));
      for (const ref of listed.unreadable) unreadable.add(ref);
      // Pages after the limit are left out every night alike: the window counts as not read.
      if (listed.cut) {
        result.cutWindows += 1;
        result.failedWindows += 1;
      }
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
  // A record read on one window is not "unreadable" because a copy on another is not.
  result.unreadable = [...unreadable].filter((ref) => !seen.has(ref));
  result.alert = await journalLeftOut(db, result);
  return result;
}

/**
 * A known Pix whose refund could not be booked, or a record that cannot be read, is journalled
 * once, in the reconcile's own `pix_reconcile` entries (`alreadyJournalled` finds those of both,
 * under the same lock), so the owner is told once whichever run meets it first.
 */
async function journalLeftOut(db: DbExecutor, result: LateRefundsResult): Promise<ReconcileAlert | null> {
  if (result.skipped.length === 0 && result.unreadable.length === 0) return null;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JOURNAL_LOCK}, 0))`);
    const seen = await alreadyJournalled(tx, [...result.skipped, ...result.unreadable]);
    const skipped = result.skipped.filter((id) => !seen.has(id));
    const unreadable = result.unreadable.filter((ref) => !seen.has(ref));
    if (skipped.length === 0 && unreadable.length === 0) return null;
    const parts = [
      skipped.length > 0 ? `не удалось записать возврат по известному Pix ${skipped.length}` : null,
      unreadable.length > 0 ? `запись банка не прочитать ${unreadable.length}` : null,
    ].filter(Boolean);
    await appendAuditEvents(tx, systemContext("job"), [
      {
        section: "finance",
        action: "job_run",
        entityType: "pix_reconcile",
        summaryRu: `Ночная проверка поздних возвратов Pix за ${LATE_REFUND_DAYS} дней: ${parts.join(", ")}`,
        diff: {
          after: {
            run: "late_refunds",
            from: result.from.toISOString(),
            to: result.to.toISOString(),
            skipped,
            failed: [],
            unreadable,
          },
        },
        result: "error",
        errorCode: "NOT_BOOKABLE",
      },
    ]);
    return { notBookable: skipped.length, unreadable: unreadable.length, retry: 0, cappedBefore: null };
  });
}
