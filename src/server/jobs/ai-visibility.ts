import { runWeeklyCheck, type WeeklyCheckResult } from "@/server/ai-visibility/weekly-check";
import type { DbExecutor } from "@/server/audit/types";
import type { JobDefinition } from "./types";

/** Builds the job with the given check (tests pass assistants with recorded answers). */
export function aiVisibilityCheckJob(
  check: (db: DbExecutor, signal: AbortSignal) => Promise<WeeklyCheckResult | null> = (db, signal) =>
    runWeeklyCheck(db, { signal }),
): JobDefinition {
  return {
    name: "ai_visibility_check",
    description: "Asks the connected AI assistants the owner's questions, once a week, within a budget",
    // Before the morning digest; the messages wait for the end of the quiet hours.
    schedule: "0 6 * * 1",
    // A later attempt asks only what is still missing, from the same budget.
    retryLimit: 2,
    retryDelaySeconds: 1200,
    // 42 questions one after another, each up to a minute.
    timeoutSeconds: 3600,
    async run({ db, signal }) {
      const result = await check(db, signal);
      if (!result) {
        console.log(JSON.stringify({ level: "info", msg: "AI check: no assistant is connected" }));
        return;
      }
      const level = result.status === "complete" && result.held === 0 ? "info" : "warn";
      console[level === "warn" ? "warn" : "log"](JSON.stringify({ level, msg: "AI check", ...result }));
      signal.throwIfAborted();
      // A stop at the cap is as it should be; an assistant that does not answer is worth another try,
      // and after the last one the owner hears of it (`finalFailureAlert`).
      if (result.gaveUp > 0 && result.stopReason === null) {
        const failed = result.engines.filter((e) => e.error !== null).map((e) => `${e.engine} ${e.error}`);
        throw new Error(`AI assistants did not answer: ${failed.join(", ")}`);
      }
    },
  };
}

/** BACKEND §5 `ai_visibility_check` (C-25). */
export const aiVisibilityCheck = aiVisibilityCheckJob();
