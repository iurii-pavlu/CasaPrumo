/**
 * The settings a quote reads (BACKEND §1 "configuration over code", §4.2):
 * target ticket, modifiers, validity and the travel fee per city. They live
 * in the versioned `settings` table; the row in force at a moment is the one
 * with the latest `effective_from` not after it (highest `version` on a tie).
 * Settings → Компания writes them from B-06c on (`src/server/settings/`,
 * with the same schemas, so a saved row always parses); until a row exists
 * the defaults below apply (the Phase A demo values).
 */
import { and, desc, eq, lte } from "drizzle-orm";
import { z } from "zod";
import { settings } from "@/db/schema";
import { QUOTE_LIMITS, type QuoteRules } from "@/lib/quote-engine";
import { QuoteError } from "./errors";
import type { QuoteDb } from "./types";

/** `settings.key` of the quote rules: `{ targetTicketCents, highCeilingBp, porcelainPerPointCents, urgentBp, validityDays }`. */
export const QUOTE_RULES_KEY = "quote.rules";
/**
 * `settings.key` of the washing rules: `{ minimumCents }` (B-50). A key of its own, not a field of
 * `quote.rules`: that value holds all its fields, so a new one would make the rows saved before
 * unreadable to this release, and the rows saved after unreadable to the previous one, which a
 * failed update goes back to.
 */
export const WASHING_KEY = "quote.washing";
/** `settings.key` of the travel fee and cost per city slug: `{ blumenau: { feeCents, costCents } }`. */
export const TRAVEL_KEY = "quote.travel_by_city";

export interface QuoteSettings extends QuoteRules {
  /** Days a sent quote stays valid (7 by default, BACKEND §4.2). */
  validityDays: number;
}

/** Until Settings → Компания saves its own: the values agreed for Phase A (src/demo/pricing.ts). */
export const defaultQuoteSettings: Readonly<QuoteSettings> = {
  targetTicketCents: 75_000,
  highCeilingBp: 3_000,
  porcelainPerPointCents: 8_000,
  urgentBp: 2_500,
  washingMinimumCents: 25_000,
  validityDays: 7,
};

const cents = z.int().min(0).max(QUOTE_LIMITS.maxAmountCents);
const percentBp = z.int().min(0).max(10_000);

/**
 * Every stored row holds all the fields: a newer row that holds only the target
 * would otherwise reset the other rules to code defaults without anyone noticing.
 */
export const rulesValue = z
  .object({
    targetTicketCents: cents,
    highCeilingBp: percentBp,
    porcelainPerPointCents: cents,
    urgentBp: percentBp,
    validityDays: z.int().min(1).max(60),
  })
  .strict();

export const washingValue = z.object({ minimumCents: cents }).strict();

export const travelValue = z.record(
  z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  z.object({ feeCents: cents, costCents: cents }).strict(),
);
export type TravelByCity = z.infer<typeof travelValue>;

export async function settingAt(db: QuoteDb, key: string, at: Date): Promise<unknown> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.key, key), lte(settings.effectiveFrom, at)))
    .orderBy(desc(settings.effectiveFrom), desc(settings.version))
    .limit(1);
  return row?.value;
}

/**
 * A stored value that does not parse stops the quote (SETTINGS_INVALID)
 * rather than falling back to defaults: a wrong price must never go out quietly.
 */
function parsed<T>(schema: z.ZodType<T>, key: string, value: unknown): T | undefined {
  if (value === undefined) return undefined;
  const result = schema.safeParse(value);
  if (!result.success)
    throw new QuoteError("SETTINGS_INVALID", `Setting "${key}" is not valid`, {
      key,
      issues: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  return result.data;
}

export async function loadQuoteSettings(db: QuoteDb, at: Date): Promise<QuoteSettings> {
  const stored = parsed(rulesValue, QUOTE_RULES_KEY, await settingAt(db, QUOTE_RULES_KEY, at));
  const washing = parsed(washingValue, WASHING_KEY, await settingAt(db, WASHING_KEY, at));
  return {
    ...defaultQuoteSettings,
    ...stored,
    ...(washing && { washingMinimumCents: washing.minimumCents }),
  };
}

/** Travel fee and cost per city slug in force at `at`; empty when no row exists yet. */
export async function loadTravelByCity(db: QuoteDb, at: Date): Promise<TravelByCity> {
  return parsed(travelValue, TRAVEL_KEY, await settingAt(db, TRAVEL_KEY, at)) ?? {};
}

/** Travel fee charged to the client in a city; R$ 0 for a city with no setting. */
export async function loadTravelFeeCents(db: QuoteDb, citySlug: string, at: Date): Promise<number> {
  return (await loadTravelByCity(db, at))[citySlug]?.feeCents ?? 0;
}
