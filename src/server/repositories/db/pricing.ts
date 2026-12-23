/**
 * The price list from PostgreSQL (B-06c) in the screen's shape (`PriceList`):
 * the same `services` and `price_steps` rows the quote engine prices with.
 */
import { and, asc, desc, gt, isNull, lte, or } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { Service } from "@/demo/pricing";
import { allWeeklySteps, type PriceList, type WeeklyStepId } from "@/features/quote/price-list";
import type { DbExecutor } from "@/server/audit/types";

/** The step new quotes get when the owner has not picked one (Phase A: the list price). */
const DEFAULT_STEP: WeeklyStepId = "base";

/**
 * `costs`: whether the reader may see our consumables estimate (the owner only, as the margin
 * it feeds, BACKEND §4.5). Other readers get 0, which no screen of theirs shows.
 */
export async function loadPriceList(
  db: DbExecutor,
  at: Date,
  { costs }: { costs: boolean },
): Promise<PriceList> {
  const rows = await db
    .select()
    .from(schema.services)
    .where(isNull(schema.services.deletedAt))
    // No position column yet: single services by name, combos after them (as in the Phase A list).
    .orderBy(asc(schema.services.combo), asc(schema.services.nameRu), asc(schema.services.code));
  const services: Service[] = rows.map((r) => ({
    // The screens and saved drafts name a service by its code (the seed keeps the Phase A ids).
    id: r.code,
    name: { ru: r.nameRu, "pt-BR": r.namePt },
    ptPhrase: r.ptPhrase ?? r.namePt.toLowerCase(),
    basePriceCents: r.basePriceCents,
    b2bPriceCents: r.b2bPriceCents,
    consumablesCents: costs ? r.consumablesEstCents : 0,
    // An inactive service is never offered, not even as an upsell.
    ...(r.upsell && r.active ? { upsell: true } : {}),
    ...(r.combo ? { combo: true } : {}),
    ...(r.unit === "square_meter" ? { perSquareMeter: true } : {}),
    ...(r.work === "washing" ? { washing: true } : {}),
    ...(r.active ? {} : { inactive: true }),
  }));

  // Several steps may be in force at once; for each code the newest row in force counts.
  const stepRows = await db
    .select({ code: schema.priceSteps.code, multiplierBp: schema.priceSteps.multiplierBp })
    .from(schema.priceSteps)
    .where(
      and(
        lte(schema.priceSteps.activeFrom, at),
        or(isNull(schema.priceSteps.activeTo), gt(schema.priceSteps.activeTo, at)),
      ),
    )
    .orderBy(desc(schema.priceSteps.activeFrom));
  const steps: Partial<Record<WeeklyStepId, number>> = {};
  for (const row of stepRows) {
    const code = row.code as WeeklyStepId;
    if (allWeeklySteps.includes(code) && steps[code] === undefined) steps[code] = row.multiplierBp;
  }
  return { services, steps, defaultStep: DEFAULT_STEP };
}
