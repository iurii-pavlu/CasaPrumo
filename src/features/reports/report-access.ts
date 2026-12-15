/**
 * The only way screens build reports and read AI usage. Both go through the
 * shared role matrix, so a role without access gets nothing even if a screen
 * forgets to hide a tab. Phase B keeps the same checks in the reports
 * service and the AI usage API (docs/BACKEND.md §7).
 */
import { aiUsageDays, type AiUsageDay } from "@/demo/ai-usage";
import type { Role } from "@/demo/types";
import { canBuildReports, canSeeAiUsage } from "@/lib/permissions";
import { buildReport, type Report, type ReportSources, type ReportSpec } from "./builder-logic";

const none: readonly never[] = Object.freeze([]);

/** The report for owner and accountant; null for every other role. */
export function reportFor(role: Role, spec: ReportSpec, sources: ReportSources): Report | null {
  return canBuildReports(role) ? buildReport(spec, sources) : null;
}

/** AI usage rows: all of them for the owner, none otherwise. */
export function aiUsageFor(role: Role): readonly AiUsageDay[] {
  return canSeeAiUsage(role) ? aiUsageDays : none;
}
