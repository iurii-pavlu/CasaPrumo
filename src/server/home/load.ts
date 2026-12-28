/**
 * Loads Home (S-00, H-01) through the sections' own repositories, so the row
 * scope of the person (B-11) and the figures' rules are the sections' and are
 * not written twice. A section the person may not view is not read at all.
 */
import { homeSummary, type HomeSummary } from "@/features/home/summary";
import type { ShellPage } from "@/lib/permissions";
import type { Repositories } from "@/server/repositories";

export async function loadHome(
  repos: Repositories,
  mayView: (module: ShellPage) => boolean,
  person: { id: string; today: string; now: string },
): Promise<HomeSummary> {
  const read = <T>(module: ShellPage, load: () => Promise<T>): Promise<T | null> =>
    mayView(module) ? load() : Promise.resolve(null);
  // One after the other: each load is its own transaction, and one page should not take four connections.
  const orders = await read("orders", async () => ({
    data: await repos.orders.load(),
    kpi: await repos.orders.kpi(),
  }));
  const jobs = await read("jobs", () => repos.jobs.load());
  const finance = await read("finance", () => repos.finance.load());
  const goals = await read("goals", () => repos.goals.load());
  return homeSummary({
    today: person.today,
    now: person.now,
    personId: person.id,
    orders,
    jobs,
    finance,
    goals,
  });
}
