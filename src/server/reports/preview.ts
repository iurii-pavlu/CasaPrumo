/**
 * The report builder's screen data (S-22, C-18): the asked report as finished
 * tables, one per city tab, for the screen and the print page. Built through
 * `reportFor`, so a table holds only what its reader's role may see.
 */
import type { CityFilter } from "@/components/shell/city-filter";
import { cities } from "@/demo/company";
import type { Role } from "@/demo/types";
import {
  parseReportRequest,
  resolveSpec,
  type ReportRequest,
  type ReportSources,
  type ReportSpec,
} from "@/features/reports/builder-logic";
import type { ReportByCity, ReportsData } from "@/features/reports/data";
import { canBuildReport, reportFor } from "@/features/reports/report-access";
import type { Repositories } from "@/server/repositories/types";

/** The city tabs: every city together, then each active one. */
export const reportCities: readonly CityFilter[] = [
  "all",
  ...cities.filter((c) => c.status === "active").map((c) => c.id),
];

const FALLBACK: ReportRequest = { type: "pnl", period: "week" };

/** Roles that may build reports in the demo, where the role is chosen in the browser. */
const demoRoles: readonly Role[] = ["owner", "accountant"];

function byCity(role: Role, spec: Omit<ReportSpec, "city">, sources: ReportSources): ReportByCity {
  return Object.fromEntries(
    reportCities.flatMap((city) => {
      const report = reportFor(role, { ...spec, city }, sources);
      return report ? [[city, report]] : [];
    }),
  );
}

/**
 * The report an address asks for; an unknown or refused one gives the default
 * (P&L of the last week). `role`: the signed-in person's, or null in the demo.
 */
export async function loadReportPreview(
  repos: Pick<Repositories, "reports">,
  params: Pick<URLSearchParams, "get">,
  role: Role | null,
): Promise<ReportsData> {
  const calendar = await repos.reports.calendar();
  const asked = parseReportRequest(params);
  const allowed = asked && (role === null || canBuildReport(role, asked.type)) ? asked : FALLBACK;
  const { type, period, range } =
    resolveSpec(allowed, "all", calendar) ??
    resolveSpec({ ...FALLBACK, type: allowed.type }, "all", calendar)!;
  const spec = { type, period, range };
  const sources = await repos.reports.load(spec);
  return {
    calendar,
    spec,
    reports: Object.fromEntries((role ? [role] : demoRoles).map((r) => [r, byCity(r, spec, sources)])),
  };
}

/** A page's query as `URLSearchParams`; of a repeated name the first value counts. */
export function queryOf(query: Record<string, string | string[] | undefined>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) params.set(name, first);
  }
  return params;
}

/** A city tab by its name (none named: every city); null when there is no such tab. */
export function parseReportCity(value: string | null): CityFilter | null {
  return reportCities.find((c) => c === (value ?? "all")) ?? null;
}
