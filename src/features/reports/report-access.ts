/**
 * The only way screens and downloads build reports and read AI usage. Both go
 * through the shared role matrix, so a role without access gets nothing even if
 * a screen forgets to hide a tab. A report never holds what its reader's own
 * screens keep from them (docs/03_screens.md §8, docs/BACKEND.md §7):
 *
 * - ad figures (Каналы: реклама и CAC, Подрядчики) need Marketing;
 * - where an order came from needs Orders or Marketing;
 * - the orders and revenue of each installer need Team.
 *
 * The accountant has none of the three: they get what Finance shows them.
 */
import { aiUsageDays, type AiUsageDay } from "@/demo/ai-usage";
import type { Role } from "@/demo/types";
import { canAccess, canBuildReports, canSeeAiUsage } from "@/lib/permissions";
import {
  buildReport,
  reportTypes,
  type Report,
  type ReportDetail,
  type ReportSources,
  type ReportSpec,
  type ReportType,
} from "./builder-logic";

const none: readonly never[] = Object.freeze([]);

/** The reports a role may build, in the order of the list; none without Reports. */
export function reportTypesFor(role: Role): readonly ReportType[] {
  if (!canBuildReports(role)) return none;
  return reportTypes.filter((type) =>
    type === "ads" || type === "contractors" ? canAccess(role, "marketing") : true,
  );
}

export function canBuildReport(role: Role, type: ReportType): boolean {
  return reportTypesFor(role).includes(type);
}

/** The columns that only some readers get. */
export function reportDetail(role: Role): ReportDetail {
  return {
    orderSource: canAccess(role, "orders") || canAccess(role, "marketing"),
    installerOrders: canAccess(role, "team"),
  };
}

/** The report for a role that may build it; null for every other role. */
export function reportFor(role: Role, spec: ReportSpec, sources: ReportSources): Report | null {
  return canBuildReport(role, spec.type) ? buildReport(spec, sources, reportDetail(role)) : null;
}

/** AI usage rows: all of them for the owner, none otherwise. */
export function aiUsageFor(role: Role): readonly AiUsageDay[] {
  return canSeeAiUsage(role) ? aiUsageDays : none;
}
