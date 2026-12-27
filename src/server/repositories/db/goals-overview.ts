/**
 * The Goals overview from PostgreSQL (B-06c): the sprint card, the city map,
 * the week's finance card and the funnel line of S-01.
 *
 * - Sprint number, day and length come from `sprints`.
 * - Cities: launched cities are active; of the rest, the cities of the first
 *   stage (`stages` by name, `stage_cities`) that still has an unlaunched city
 *   wait on «OKR and profit», later stages wait for later. Without stage rows
 *   every unlaunched city is next.
 * - Money: income and expenses of `ledger_entries` (cash basis, as the P&L).
 * - Funnel: `metric_events` since the sprint started, under the objective whose
 *   KR is bound to the sprint's OMTM metric.
 */
import { and, count, eq, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { City, CityId, FinanceWeek } from "@/demo/types";
import type { GoalsOverview } from "@/features/goals/data";
import type { DbExecutor } from "@/server/audit/types";
import { sprintCountsUntil } from "@/server/goals/metric-values";
import { currentSprint, weekOf } from "./goals";
import { funnelOf } from "./metrics";
import { localDate } from "./shared";

const DAY_MS = 86_400_000;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;
const addDays = (iso: string, days: number) =>
  new Date((dayNumber(iso) + days) * DAY_MS).toISOString().slice(0, 10);

interface SprintRow {
  startsOn: string;
  endsOn: string;
  isPreparation?: boolean;
}

/** Number (1-based, by start date; a preparation has none, 0), first day, today's day (0 before it starts) and length in days. */
export function sprintPosition(
  sprints: readonly SprintRow[],
  sprint: SprintRow,
  today: string,
): GoalsOverview["sprint"] {
  const length = dayNumber(sprint.endsOn) - dayNumber(sprint.startsOn) + 1;
  const day = Math.min(Math.max(dayNumber(today) - dayNumber(sprint.startsOn) + 1, 0), length);
  if (sprint.isPreparation) return { number: 0, startDate: sprint.startsOn, day, length, preparation: true };
  const number = sprints.filter((s) => !s.isPreparation).indexOf(sprint) + 1;
  return { number, startDate: sprint.startsOn, day, length };
}

/** Monday to Sunday of the last full week before the one holding `today`. */
export function lastFullWeek(today: string): { from: string; to: string } {
  return weekOf(addDays(today, -7));
}

interface CityRow {
  id: string;
  slug: string;
  code: string;
  name: string;
  launched: boolean;
}

/** Cities by stage: active ones first, then the next stage, then later ones; by name inside a group. */
export function cityStages(
  cities: readonly CityRow[],
  stages: readonly { name: string; cityIds: readonly string[] }[],
): City[] {
  const ordered = [...stages].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const waiting = (ids: readonly string[]) =>
    ids.some((id) => cities.find((c) => c.id === id)?.launched === false);
  const next = ordered.find((s) => waiting(s.cityIds));
  const staged = new Set(ordered.flatMap((s) => s.cityIds));
  const condition = (city: CityRow): City["launchConditionKey"] =>
    next?.cityIds.includes(city.id) || (!next && !staged.has(city.id)) ? "okrAndProfit" : "later";
  const stageIndex = (city: CityRow) => {
    const i = ordered.findIndex((s) => s.cityIds.includes(city.id));
    return i === -1 ? ordered.length : i;
  };
  const group = (city: CityRow) => (city.launched ? 0 : condition(city) === "okrAndProfit" ? 1 : 2);
  return [...cities]
    .sort(
      (a, b) => group(a) - group(b) || stageIndex(a) - stageIndex(b) || a.name.localeCompare(b.name, "pt-BR"),
    )
    .map((c) => ({
      id: c.slug as CityId,
      code: c.code,
      ...(c.launched
        ? { status: "active" as const }
        : { status: "locked" as const, launchConditionKey: condition(c) }),
    }));
}

/** Income and expenses of the ledger between two dates, both included. */
async function incomeAndCosts(db: DbExecutor, from: string, to: string) {
  const rows = await db
    .select({
      type: schema.ledgerEntries.type,
      cents: sql<string>`coalesce(sum(${schema.ledgerEntries.amountCents}), 0)`,
    })
    .from(schema.ledgerEntries)
    .where(
      and(
        isNull(schema.ledgerEntries.deletedAt),
        gte(schema.ledgerEntries.date, from),
        lte(schema.ledgerEntries.date, to),
        inArray(schema.ledgerEntries.type, ["income", "expense"]),
      ),
    )
    .groupBy(schema.ledgerEntries.type);
  const of = (type: string) => Number(rows.find((r) => r.type === type)?.cents ?? 0);
  return { revenueCents: of("income"), costsCents: of("expense") };
}

export async function loadGoalsOverview(
  db: DbExecutor,
  input: {
    now: Date;
    /** Ids of the current sprint's key results (the funnel line finds its objective among them). */
    keyResultIds: readonly string[];
  },
): Promise<GoalsOverview> {
  const today = localDate(input.now);
  const { sprints, sprint } = await currentSprint(db, input.now);

  const cityRows = await db
    .select({
      id: schema.cities.id,
      slug: schema.cities.slug,
      code: schema.cities.code,
      name: schema.cities.name,
      launched: schema.cities.launched,
    })
    .from(schema.cities);
  const stageRows = await db
    .select({ id: schema.stages.id, name: schema.stages.name, cityId: schema.stageCities.cityId })
    .from(schema.stages)
    .leftJoin(schema.stageCities, eq(schema.stageCities.stageId, schema.stages.id));
  const stages = [...new Set(stageRows.map((s) => s.id))].map((id) => ({
    name: stageRows.find((s) => s.id === id)!.name,
    cityIds: stageRows.filter((s) => s.id === id && s.cityId !== null).map((s) => s.cityId!),
  }));

  const week = lastFullWeek(today);
  const financeWeek: FinanceWeek = { ...week, ...(await incomeAndCosts(db, week.from, week.to)) };
  const sprintMoney = sprint ? await incomeAndCosts(db, sprint.startsOn, today) : null;

  // Events from the sprint's first day (local midnight) up to now.
  const funnel = sprint
    ? funnelOf(
        await db
          .select({ stage: schema.metricEvents.stage, n: count() })
          .from(schema.metricEvents)
          .where(
            and(
              gte(schema.metricEvents.ts, new Date(`${sprint.startsOn}T00:00:00-03:00`)),
              lt(schema.metricEvents.ts, sprintCountsUntil(sprint.endsOn, input.now)),
            ),
          )
          .groupBy(schema.metricEvents.stage),
      )
    : funnelOf([]);
  const omtm = sprint?.omtmMetricKey ?? null;
  const [funnelKr] =
    omtm && input.keyResultIds.length > 0
      ? await db
          .select({ objectiveId: schema.keyResults.objectiveId })
          .from(schema.keyResults)
          .where(
            and(
              inArray(schema.keyResults.id, [...input.keyResultIds]),
              eq(schema.keyResults.metricBinding, omtm),
            ),
          )
          .limit(1)
      : [];

  return {
    sprint: sprint
      ? sprintPosition(sprints, sprint, today)
      : { number: 0, startDate: today, day: 0, length: 0 },
    cities: cityStages(cityRows, stages),
    sprintProfitCents: sprintMoney ? sprintMoney.revenueCents - sprintMoney.costsCents : 0,
    financeWeek,
    sprintFunnel: { contacts: funnel.dialogs, agreedQuotes: funnel.agreed },
    funnelObjectiveId: funnelKr?.objectiveId ?? null,
  };
}
