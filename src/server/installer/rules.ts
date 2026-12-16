/**
 * Settings the installer's job actions read (B-21a, BACKEND §1 "configuration
 * over code", §4.4): the minimum number of photos after the work before Finish.
 * Stored in the versioned `settings` table under `jobs.rules`; until a row
 * exists the default of the Phase A prototype applies (2).
 */
import { z } from "zod";
import { MIN_PHOTOS_AFTER } from "@/features/installer/job-flow";
import type { DbExecutor } from "@/server/audit/types";
import { settingAt } from "@/server/quotes/rules";
import { JobFlowError } from "./errors";

/** `settings.key`: `{ minPhotosAfter }`. */
export const JOB_RULES_KEY = "jobs.rules";

export interface JobRules {
  /** Photos after the work needed before Finish (BACKEND §4.4, default 2). */
  minPhotosAfter: number;
}

export const defaultJobRules: Readonly<JobRules> = { minPhotosAfter: MIN_PHOTOS_AFTER };

/** A stored row holds every field, so a partial row never resets the others to defaults quietly. */
export const jobRulesValue = z.object({ minPhotosAfter: z.int().min(0).max(20) }).strict();

/**
 * The rules in force at `at`. A stored value that does not parse stops the
 * action (SETTINGS_INVALID) rather than falling back to the default.
 */
export async function loadJobRules(db: DbExecutor, at: Date): Promise<JobRules> {
  const value = await settingAt(db, JOB_RULES_KEY, at);
  if (value === undefined) return defaultJobRules;
  const parsed = jobRulesValue.safeParse(value);
  if (!parsed.success)
    throw new JobFlowError("SETTINGS_INVALID", `Setting "${JOB_RULES_KEY}" is not valid`, {
      key: JOB_RULES_KEY,
    });
  return parsed.data;
}
