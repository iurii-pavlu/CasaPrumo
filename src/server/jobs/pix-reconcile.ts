import { and, desc, eq } from "drizzle-orm";
import { jobRuns } from "@/db/schema";
import type { DbExecutor } from "@/server/audit/types";
import { appPixProvider } from "@/server/payments/app-provider";
import { queuePixNotifications, queueReconcileAlert } from "@/server/payments/pix-alert";
import { reconcileReceivedPix, reconcileWindow } from "@/server/payments/reconcile";
import type { PixProvider } from "@/server/payments/types";
import type { JobDefinition } from "./types";

export const PIX_RECONCILE_JOB = "inter_pix_reconcile";

/** When the last run of this job finished well, or null. */
export async function lastGoodRun(db: DbExecutor): Promise<Date | null> {
  const [row] = await db
    .select({ startedAt: jobRuns.startedAt })
    .from(jobRuns)
    .where(and(eq(jobRuns.job, PIX_RECONCILE_JOB), eq(jobRuns.status, "ok")))
    .orderBy(desc(jobRuns.startedAt))
    .limit(1);
  return row?.startedAt ?? null;
}

/** Builds the job with the given provider (tests pass a bank mock). */
export function pixReconcileJob(provider: () => PixProvider = appPixProvider): JobDefinition {
  return {
    name: PIX_RECONCILE_JOB,
    description: "Lists the Pix the bank received and books those no webhook brought (missed webhooks)",
    // BACKEND §5: every 15 min.
    schedule: "*/15 * * * *",
    // A bank outage fails the run; one retry, then the next run 15 minutes later covers the same window.
    retryLimit: 1,
    retryDelaySeconds: 120,
    timeoutSeconds: 600,
    async run({ db }) {
      const now = new Date();
      const window = reconcileWindow(now, await lastGoodRun(db));
      const result = await reconcileReceivedPix(db, provider(), window, now);
      const level =
        result.skipped.length > 0 || result.failed.length > 0 || result.unreadable.length > 0 || result.capped
          ? "warn"
          : "info";
      (level === "warn" ? console.warn : console.log)(
        JSON.stringify({
          level,
          msg: "pix reconcile",
          from: result.from.toISOString(),
          to: result.to.toISOString(),
          listed: result.listed,
          booked: result.booked.length,
          repeats: result.repeats,
          skipped: result.skipped.length,
          failed: result.failed.length,
          unreadable: result.unreadable.length,
          capped: result.capped,
        }),
      );
      // A Pix the webhook missed reaches the owner like one it brought; a failed message never fails the run.
      // Queued for notification_dispatch (B-32a); queuing never throws.
      if (result.booked.length > 0) await queuePixNotifications(db, result.booked, now);
      // B-47 S2: a Pix left out, an unreadable record or a cut window is urgent for the owner, once.
      if (result.alert) await queueReconcileAlert(db, result.alert, result.to.toISOString(), now);
      // A Pix left for the next run (broken payout setting) fails the run, so `lastGoodRun` stays
      // before it and the next windows keep covering it past 24 hours, until it is booked (≤ 7 days).
      // A record that can never be booked does not: it would hold the window at 7 days for good.
      if (result.failed.length > 0)
        throw new Error(
          `${result.failed.length} Pix not booked yet (payout settings); the next run tries again`,
        );
    },
  };
}

/** BACKEND §5 `inter_pix_reconcile`. */
export const pixReconcile = pixReconcileJob();
