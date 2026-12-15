/**
 * Report builder sources from PostgreSQL (B-06c): the orders, clients, ledger
 * and people Finance reads, so a report and the Finance screen sum the same
 * rows. Campaigns have no table before Phase C (C1): the contractors report
 * stays on the demo campaigns until then.
 */
import { campaigns } from "@/demo/marketing";
import type { ReportsData } from "@/features/reports/data";
import type { DbExecutor } from "@/server/audit/types";
import { loadFinanceData } from "./finance";

export async function loadReportsData(db: DbExecutor): Promise<ReportsData> {
  const { orders, clients, ledger, people } = await loadFinanceData(db);
  return { orders, clients, ledger, people, campaigns };
}
