/** The database repositories (B-06a, B-06b) over one connection: the app's pool or a test transaction. */
import type { DbExecutor } from "@/server/audit/types";
import type { Repositories } from "../types";
import { loadFinanceData } from "./finance";
import { loadJobsData } from "./jobs";
import { loadOrdersData } from "./orders";
import { loadQuoteSource, quoteIds } from "./quotes";

export function dbRepositories(db: DbExecutor): Repositories {
  return {
    source: "db",
    orders: { load: () => loadOrdersData(db) },
    jobs: { load: () => loadJobsData(db) },
    quotes: { ids: () => quoteIds(db), load: (id) => loadQuoteSource(db, id) },
    finance: { load: () => loadFinanceData(db) },
  };
}
