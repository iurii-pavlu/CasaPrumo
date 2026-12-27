import { setRowScope, systemScope } from "@/server/access/rows";
import { recordAuditEvent, systemContext, type DbExecutor } from "@/server/audit";
import { booksAlertTexts, booksSummaryRu, checkBooks, type BooksCheck } from "@/server/finance/books-check";
import { queueNotification } from "@/server/notifications/outbox";
import type { JobDefinition } from "./types";

export type BooksAlert = (check: BooksCheck & { total: number }, db: DbExecutor) => Promise<void> | void;

/**
 * The worker's log at warning level and a message to every active owner through the notification
 * queue (event `booksMismatch`, which the owner cannot switch off; not urgent, so it waits for the
 * end of the quiet hours). It says how many differences, never amounts or people.
 */
export const alertBooksMismatch: BooksAlert = async (check, db) => {
  console.warn(JSON.stringify({ level: "warn", msg: "books check found differences", total: check.total }));
  try {
    await queueNotification(db, {
      event: "booksMismatch",
      entityType: "ledger_entries",
      entityId: new Date().toISOString().slice(0, 10),
      texts: booksAlertTexts(check.total),
    });
  } catch (error) {
    console.error("[notify] books alert not queued:", (error as Error).name);
  }
};

/** Builds the nightly books check with the given alert (tests pass their own). */
export function booksCheckJob(onMismatch: BooksAlert = alertBooksMismatch): JobDefinition {
  return {
    name: "books_check",
    description: "Checks every night that payments, payouts and commissions agree with the books",
    // After margin_recalc (02:30), before the morning digest; America/Sao_Paulo.
    schedule: "45 3 * * *",
    timeoutSeconds: 900,
    async run({ db }) {
      await db.transaction(async (tx) => {
        await setRowScope(tx, systemScope);
        const check = await checkBooks(tx);
        await recordAuditEvent(tx, systemContext("job"), {
          section: "finance",
          action: "books_check",
          entityType: "ledger_entries",
          summaryRu: booksSummaryRu(check),
          diff: {
            after: { counted: check.counted, total: check.total, byKind: check.byKind, issues: check.issues },
          },
          ...(check.ok ? {} : { result: "error" as const, errorCode: "BOOKS_MISMATCH" }),
        });
        // A difference is a finding, not a failed run: retrying would only journal it again.
        if (!check.ok) await onMismatch(check, tx);
      });
    },
  };
}

/** S4 of the money-path review (B-47), BACKEND §5 `books_check`. */
export const booksCheck = booksCheckJob();
