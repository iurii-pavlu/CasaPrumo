import { systemContext } from "@/server/audit";
import { recomputeOpenMargins } from "@/server/margin/snapshot";
import type { JobDefinition } from "./types";

/**
 * BACKEND §5 `margin_recalc` (B-19b): at 02:30 recomputes the margin snapshot
 * of every paid order of the open periods (from the first day of the previous
 * São Paulo month), and takes any snapshot a close could not take. Idempotent:
 * an order whose figures did not change is not written. One order that cannot
 * be computed is logged and left as it was; the run itself only fails when
 * the database does.
 */
export const marginRecalc: JobDefinition = {
  name: "margin_recalc",
  description: "Recomputes the margin of paid orders in the open periods and fills missing snapshots",
  schedule: "30 2 * * *",
  // A failed run is retried once; tomorrow's run covers the same orders again.
  retryLimit: 1,
  timeoutSeconds: 1800,
  async run({ db }) {
    const result = await recomputeOpenMargins(db, systemContext("job"));
    const level = result.failed > 0 ? "warn" : "info";
    (level === "warn" ? console.warn : console.log)(
      JSON.stringify({ level, msg: "margin recompute of open periods", ...result }),
    );
  },
};
