/**
 * Reconcile with the bank (B-25a, docs/BACKEND.md §4.4 "Missed webhook", §5
 * `inter_pix_reconcile`): every 15 minutes the worker lists the Pix the bank
 * received in a window (`GET /pix`) and books each one the panel does not
 * have yet, through the same `bookPix` as the webhook. So a webhook that never
 * arrived, or an entry the webhook could not confirm at the time, is booked
 * at the latest one run later, and a refund the bank reports on a known Pix
 * reaches the journal.
 *
 * Never a second payment: `bookPix` is idempotent by EndToEndId (invariant 4)
 * and serialises with the webhook on the same transaction lock, so a Pix the
 * webhook books while this runs is a plain repeat here (nothing written). The
 * record booked is the bank's own listing, never something a caller sent.
 *
 * The whole window is listed before anything is booked: a bank error while
 * listing books nothing and fails the run (the job retries). One Pix that
 * cannot be booked is left out and counted; the next run tries it again.
 * A record the bank lists that the panel cannot read (B-47 S3) is left out the
 * same way and counted; the rest of the window is still booked.
 * One journal entry sums up a run that found something new or hit a problem;
 * a run that finds only known Pix writes nothing to the journal (`job_runs`
 * logs every run). A Pix left out is journalled once, by the first run that
 * leaves it out; later runs name it only in the server log, so a record that
 * stays unbookable raises one alarm, not one every 15 minutes.
 *
 * S1d-2: a bank refund that waits as a clash (`payment_refund_clashes`) is
 * usually on a Pix older than the window, so each run also reads the Pix of
 * waiting clashes from the bank by their EndToEndId (`getReceivedPix`, at most
 * `CLASH_REREAD_MAX` a run, the least recently tried first, one older than 7
 * days once a day) and books them again: a refund that
 * fits now is booked and its clash closed. A bank that does not answer, or a
 * Pix it no longer returns, leaves the clash for the next run; it never fails
 * the run.
 */
import { sql } from "drizzle-orm";
import { setRowScope, systemScope } from "@/server/access/rows";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { appendAuditEvents } from "@/server/audit/journal";
import { systemContext } from "@/server/audit/context";
import type { DbExecutor } from "@/server/audit/types";
import { AccrualError } from "@/server/payouts/accrual";
import { localDate } from "@/server/repositories/db/shared";
import { bookPix, BookingError } from "./booking";
import { MAX_LIST_WINDOW_MS } from "./format";
import type { PixProvider, ReceivedPix } from "./types";
import type { BookedPix } from "./webhook-intake";

/** Waiting clashes whose Pix one run reads again from the bank (S1d-2). */
export const CLASH_REREAD_MAX = 20;

/** BACKEND §4.4: the run looks back 24 hours. */
export const RECONCILE_LOOKBACK_MS = 24 * 60 * 60 * 1000;
/** After a pause (worker stopped, server down) the window starts this long before the last good run. */
export const RECONCILE_OVERLAP_MS = 60 * 60 * 1000;
/** Stop listing after this many pages (100 Pix each): far above a day of this business. */
export const RECONCILE_MAX_PAGES = 50;

export interface ReconcileWindow {
  from: Date;
  to: Date;
  /**
   * The last good run was longer ago than the bank lists at once (7 days): Pix
   * before `from` are not checked by this run, so it is journalled for the owner.
   */
  capped?: boolean;
}

/**
 * The window of one run, ending now: the last 24 hours, or from an hour before
 * the last good run when that was longer ago (so a stopped worker misses
 * nothing), at most the 7 days the bank lists at once (`capped` then).
 */
export function reconcileWindow(now: Date, lastGoodRunAt: Date | null): Required<ReconcileWindow> {
  const to = now.getTime();
  let from = to - RECONCILE_LOOKBACK_MS;
  if (lastGoodRunAt && !Number.isNaN(lastGoodRunAt.getTime()))
    from = Math.min(from, lastGoodRunAt.getTime() - RECONCILE_OVERLAP_MS);
  const capped = from < to - MAX_LIST_WINDOW_MS;
  if (capped) from = to - MAX_LIST_WINDOW_MS;
  return { from: new Date(from), to: new Date(to), capped };
}

/** What a run left for the owner to look at (B-47 S2), each counted once, as journalled. */
export interface ReconcileAlert {
  /** Pix left out for the first time because their record cannot be booked. */
  notBookable: number;
  /** Records from the bank that cannot be read, left out for the first time. */
  unreadable: number;
  /** Pix left for the next run (a broken payout setting), for the first time. */
  retry: number;
  /** São Paulo day before which the window was cut (7 days), or null. */
  cappedBefore: string | null;
}

export interface ReconcileResult {
  from: Date;
  to: Date;
  /** Pix the bank listed in the window (each EndToEndId once). */
  listed: number;
  /** Pix booked by this run (to an order or to the unmatched inbox), and known Pix with new refunds. */
  booked: BookedPix[];
  /** Known Pix: nothing written. */
  repeats: number;
  /** EndToEndIds whose record cannot be booked as it is (journalled; looked at again next run). */
  skipped: string[];
  /** EndToEndIds left for the next run (a broken payout setting). */
  failed: string[];
  /** Records the bank listed that cannot be read (S3), by `UnreadablePix.ref`; left out, journalled once. */
  unreadable: string[];
  /** The window was cut to the bank's 7 days (see `ReconcileWindow.capped`). */
  capped: boolean;
  /** Whether this run wrote its journal entry. */
  journalled: boolean;
  /** Something the owner must look at now, or null (B-47 S2: an urgent message). */
  alert: ReconcileAlert | null;
  /** Pix of waiting refund clashes read again from the bank (S1d-2), and those it did not answer for. */
  clashesReread: { read: number; unanswered: number };
}

/**
 * EndToEndIds of Pix with a waiting refund clash, outside `listed`, the least recently tried
 * first (`updated_at`, set at each try), so clashes that never fit do not keep newer ones from
 * being read; one waiting more than 7 days is tried once a day at most.
 */
async function waitingClashPix(db: DbExecutor, listed: ReadonlySet<string>, now: Date): Promise<string[]> {
  return db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    const { rows } = await tx.execute<{ e2e_id: string }>(sql`
      select e2e_id from payment_refund_clashes
      where resolved_at is null
        and (detected_at > ${now}::timestamptz - interval '7 days'
             or updated_at < ${now}::timestamptz - interval '1 day')
      group by e2e_id order by min(updated_at), e2e_id limit ${CLASH_REREAD_MAX + listed.size}`);
    return rows
      .map((r) => r.e2e_id)
      .filter((id) => !listed.has(id))
      .slice(0, CLASH_REREAD_MAX);
  });
}

/** Marks the waiting clashes of a Pix as tried now (see `waitingClashPix`). */
async function triedClashes(db: DbExecutor, e2eId: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    await tx.execute(sql`update payment_refund_clashes set updated_at = ${now}
                         where e2e_id = ${e2eId} and resolved_at is null`);
  });
}

/** Serialises the journal step of reconcile runs, so two runs at once journal a left-out Pix once. */
export const JOURNAL_LOCK = "pix:reconcile:journal";

/**
 * The EndToEndIds (or unreadable-record refs) among `ids` that an earlier
 * reconcile entry already named as left out (skipped, failed or unreadable).
 */
export async function alreadyJournalled(tx: DbExecutor, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { rows } = await tx.execute<{ id: string }>(sql`
    select distinct x.id
    from audit_events e,
         jsonb_array_elements_text(
           coalesce(e.diff -> 'after' -> 'skipped', '[]'::jsonb) ||
           coalesce(e.diff -> 'after' -> 'failed', '[]'::jsonb) ||
           coalesce(e.diff -> 'after' -> 'unreadable', '[]'::jsonb)
         ) as x(id)
    where e.entity_type = 'pix_reconcile' and e.action = 'job_run'
      and x.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`);
  return new Set(rows.map((r) => r.id));
}

export interface ListedWindow {
  pix: ReceivedPix[];
  /** Refs of the records that cannot be read, each once. */
  unreadable: string[];
  /** The listing stopped at `RECONCILE_MAX_PAGES`: Pix on later pages were not read. */
  cut: boolean;
}

/** Lists the whole window, oldest first, each EndToEndId once. Throws the provider's PixError. */
export async function listWindow(provider: PixProvider, from: Date, to: Date): Promise<ListedWindow> {
  const seen = new Map<string, ReceivedPix>();
  const unreadable = new Set<string>();
  const done = (cut = false): ListedWindow => ({
    cut,
    pix: [...seen.values()],
    // A record that can be read on one page is not "unreadable" because a copy on another page is not.
    unreadable: [...unreadable].filter((ref) => !seen.has(ref)),
  });
  for (let page = 0; page < RECONCILE_MAX_PAGES; page += 1) {
    const result = await provider.listReceivedPix(from, to, page);
    for (const pix of result.payments) if (!seen.has(pix.e2eId)) seen.set(pix.e2eId, pix);
    for (const record of result.unreadable ?? []) unreadable.add(record.ref);
    if (page + 1 >= result.pageCount) return done();
  }
  console.warn(
    `[pix] reconcile: stopped after ${RECONCILE_MAX_PAGES} pages; Pix on later pages of this window are not checked`,
  );
  return done(true);
}

/**
 * One reconcile run over `[from, to]`. Throws a PixError when the bank could not
 * list (nothing booked then) and database errors; everything else is counted.
 */
export async function reconcileReceivedPix(
  db: DbExecutor,
  provider: PixProvider,
  window: ReconcileWindow,
  now: Date = new Date(),
): Promise<ReconcileResult> {
  const { from, to } = window;
  const capped = window.capped === true;
  const { pix: listed, unreadable } = await listWindow(provider, from, to);
  if (unreadable.length > 0)
    console.error(
      `[pix] reconcile: ${unreadable.length} record(s) from the bank cannot be read: ${unreadable.join(", ")}`,
    );
  const ctx = systemContext("job");

  const booked: BookedPix[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];
  let repeats = 0;
  for (const pix of listed) {
    try {
      const outcome = await bookPix(db, ctx, pix, { provider: provider.name, source: "reconcile" }, now);
      if (outcome.kind === "duplicate" && outcome.refundsReported === 0 && !outcome.refundsBooked)
        repeats += 1;
      else booked.push({ pix, outcome });
    } catch (error) {
      if (error instanceof BookingError) skipped.push(pix.e2eId);
      else if (error instanceof AccrualError) failed.push(pix.e2eId);
      else throw error;
      console.error(`[pix] reconcile: not booked: ${error.name} ${error.code}`);
    }
  }

  // S1d-2: the Pix of waiting refund clashes, read again by their EndToEndId.
  const clashesReread = { read: 0, unanswered: 0 };
  for (const e2eId of await waitingClashPix(db, new Set(listed.map((p) => p.e2eId)), now)) {
    await triedClashes(db, e2eId, now);
    let pix: ReceivedPix | null = null;
    try {
      pix = await provider.getReceivedPix(e2eId);
    } catch (error) {
      console.error(`[pix] reconcile: refund clash not read again: ${(error as Error).name}`);
    }
    if (!pix || pix.e2eId !== e2eId) {
      clashesReread.unanswered += 1;
      continue;
    }
    clashesReread.read += 1;
    try {
      const outcome = await bookPix(db, ctx, pix, { provider: provider.name, source: "reconcile" }, now);
      if (outcome.kind === "duplicate" && (outcome.refundsBooked || outcome.refundsReported > 0))
        booked.push({ pix, outcome });
    } catch (error) {
      if (!(error instanceof BookingError) && !(error instanceof AccrualError)) throw error;
      console.error(`[pix] reconcile: refund clash not booked: ${error.name} ${error.code}`);
    }
  }

  const fresh = booked.filter((b) => b.outcome.kind !== "duplicate");
  const count = (kind: "booked" | "unmatched") => fresh.filter((b) => b.outcome.kind === kind).length;
  const refunds = booked.filter((b) => b.outcome.kind === "duplicate").length;
  const total = fresh.reduce((sum, b) => sum + b.pix.amountCents, 0);

  let alert: ReconcileAlert | null = null;
  const journalled = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JOURNAL_LOCK}, 0))`);
    // A Pix left out by an earlier run is already in the journal: only the server log names it again.
    const seen = await alreadyJournalled(tx, [...skipped, ...failed, ...unreadable]);
    const newSkipped = skipped.filter((id) => !seen.has(id));
    const newFailed = failed.filter((id) => !seen.has(id));
    const newUnreadable = unreadable.filter((ref) => !seen.has(ref));
    if (seen.size > 0)
      console.warn(`[pix] reconcile: still not booked (journalled before): ${[...seen].join(", ")}`);
    const leftOut = newSkipped.length + newUnreadable.length;
    if (booked.length === 0 && leftOut === 0 && newFailed.length === 0 && !capped) return false;
    // A cut window is told once per day it starts on (B-47 S2 review): while payout settings stay
    // broken, every run fails and stays cut, and the owner must not get the same message every 15 min.
    const cappedBefore = capped ? localDate(from) : null;
    const cutToldBefore =
      cappedBefore !== null &&
      (
        await tx.execute(sql`
          select 1 from audit_events
          where entity_type = 'pix_reconcile' and action = 'job_run'
            and diff -> 'after' ->> 'cappedBefore' = ${cappedBefore}
          limit 1`)
      ).rows.length > 0;
    const newCut = cappedBefore !== null && !cutToldBefore;
    if (leftOut > 0 || newFailed.length > 0 || newCut)
      alert = {
        notBookable: newSkipped.length,
        unreadable: newUnreadable.length,
        retry: newFailed.length,
        cappedBefore: newCut ? cappedBefore : null,
      };

    const parts = [
      count("booked") > 0 ? `по заказам ${count("booked")}` : null,
      count("unmatched") > 0 ? `без заказа ${count("unmatched")}` : null,
      refunds > 0 ? `возвраты по известным Pix ${refunds}` : null,
      newSkipped.length > 0 ? `не удалось записать ${newSkipped.length}` : null,
      newUnreadable.length > 0 ? `запись банка не прочитать ${newUnreadable.length}` : null,
      newFailed.length > 0 ? `ждут следующей сверки ${newFailed.length}` : null,
      capped ? `сверка не шла больше 7 дней: Pix до ${formatDate(localDate(from))} сверьте в банке` : null,
    ].filter(Boolean);
    await appendAuditEvents(tx, ctx, [
      {
        section: "finance",
        action: "job_run",
        entityType: "pix_reconcile",
        summaryRu: `Сверка Pix с банком: найдено без уведомления ${fresh.length}${
          total > 0 ? ` на ${formatMoney(total)}` : ""
        }${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`,
        diff: {
          after: {
            provider: provider.name,
            from: from.toISOString(),
            to: to.toISOString(),
            capped,
            cappedBefore,
            listed: listed.length,
            booked: count("booked"),
            unmatched: count("unmatched"),
            refundsOnKnown: refunds,
            repeats,
            // Only the Pix this run is the first to leave out; earlier ones are in earlier entries.
            skipped: newSkipped,
            failed: newFailed,
            unreadable: newUnreadable,
            leftOutBefore: seen.size,
          },
        },
        result: leftOut > 0 || newFailed.length > 0 || capped ? "error" : "ok",
        errorCode:
          newFailed.length > 0 ? "RETRY" : leftOut > 0 ? "NOT_BOOKABLE" : capped ? "WINDOW_CAPPED" : null,
      },
    ]);
    return true;
  });
  return {
    from,
    to,
    listed: listed.length,
    booked,
    repeats,
    skipped,
    failed,
    unreadable,
    capped,
    journalled,
    alert,
    clashesReread,
  };
}
