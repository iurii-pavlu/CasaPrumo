import { appPixProvider } from "@/server/payments/app-provider";
import { sweepLateRefunds } from "@/server/payments/late-refunds";
import { queueReconcileAlert } from "@/server/payments/pix-alert";
import type { PixProvider } from "@/server/payments/types";
import type { JobDefinition } from "./types";

export const PIX_LATE_REFUNDS_JOB = "inter_pix_late_refunds";

/**
 * Builds the job with the given provider (tests pass a bank mock). S1d-3: reads the refunds the
 * bank made on Pix older than the reconcile window (`sweepLateRefunds`).
 */
export function pixLateRefundsJob(provider: () => PixProvider = appPixProvider): JobDefinition {
  return {
    name: PIX_LATE_REFUNDS_JOB,
    description: "Reads the refunds the bank made on Pix of the last 100 days, after the reconcile window",
    // Nightly at 02:10, before the books check (03:45) so it sees the refunds booked.
    schedule: "10 2 * * *",
    retryLimit: 1,
    retryDelaySeconds: 600,
    timeoutSeconds: 1800,
    async run({ db }) {
      const now = new Date();
      const result = await sweepLateRefunds(db, provider(), now);
      const level =
        result.failedWindows > 0 || result.skipped.length > 0 || result.unknown > 0 ? "warn" : "info";
      (level === "warn" ? console.warn : console.log)(
        JSON.stringify({
          level,
          msg: "pix late refunds",
          from: result.from.toISOString(),
          to: result.to.toISOString(),
          windows: result.windows,
          failedWindows: result.failedWindows,
          listed: result.listed,
          checked: result.checked,
          booked: result.booked.length,
          unknown: result.unknown,
          skipped: result.skipped.length,
          unreadable: result.unreadable.length,
          cutWindows: result.cutWindows,
        }),
      );
      // A refund that could not be booked or a record that cannot be read: urgent, once (B-47 S2).
      if (result.alert) await queueReconcileAlert(db, result.alert, `late:${result.to.toISOString()}`, now);
      // Each refund booked or reported here was journalled and told to the owner by the booking.
      if (result.failedWindows > 0)
        throw new Error(
          `${result.failedWindows} of ${result.windows} windows not listed; the next try reads them`,
        );
    },
  };
}

/** S1d-3 `inter_pix_late_refunds`. */
export const pixLateRefunds = pixLateRefundsJob();
