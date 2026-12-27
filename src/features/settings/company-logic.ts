/**
 * Rules of Settings → «Компания» (S-24, A-28a), pure so that the Phase B
 * settings service reuses them (docs/BACKEND.md §1 "configuration over
 * code", §2 `settings`, §4.2).
 *
 * The target average ticket, the quote modifiers, the quote validity and the
 * travel fee and cost per city are one record, `CompanySettings`. Settings
 * edits it; the quote calculator, its PDF and Metrics read it, so a change
 * here changes the quote at once. Money is integer centavos, percentages
 * basis points (BACKEND §1). Every write checks `canEditSettings` (owner
 * only) itself, not only the UI. The same record carries the installer's
 * minimum after-photos before Finish (`jobs.rules`, BACKEND §4.4, B-21b)
 * and the answer times of a complaint and a warranty case (`cases.rules`,
 * BACKEND §4.11, B-20).
 */
import { parseAmountInput } from "@/features/finance/logic";
import { deepFreeze } from "@/demo/freeze";
import { pricingSettings, type PricingSettings } from "@/demo/pricing";
import { travelByCity } from "@/demo/quotes";
import type { CityId, Role } from "@/demo/types";
import { MIN_PHOTOS_AFTER } from "@/features/installer/job-flow";
import { defaultCaseRules } from "@/features/orders/case-form";
import { canEditSettings } from "@/lib/permissions";

export interface TravelSetting {
  /** What the client pays for the trip, added last to the quote. */
  feeCents: number;
  /** What the trip costs us, used by the margin estimate. */
  costCents: number;
}

export interface CompanySettings {
  targetTicketCents: number;
  highCeilingBp: number;
  porcelainPerPointCents: number;
  urgentBp: number;
  /** Smallest order with washing in it, before the travel fee; 0 = none (`quote.washing`, B-50). */
  washingMinimumCents: number;
  validityDays: number;
  travel: Partial<Record<CityId, TravelSetting>>;
  /** Photos after the work the installer needs before Finish (`jobs.rules`). */
  minPhotosAfter: number;
  /** Hours to answer a complaint case (`cases.rules`). */
  complaintHours: number;
  /** Hours to answer a warranty case (`cases.rules`). */
  warrantyHours: number;
}

/** Cities with a route day, in seed order: the launched cities. */
export const travelCities = Object.keys(travelByCity) as CityId[];

/** The demo values, from the pricing and quote seeds. */
export const defaultCompanySettings: CompanySettings = deepFreeze({
  targetTicketCents: pricingSettings.targetTicketCents,
  highCeilingBp: pricingSettings.highCeilingBp,
  porcelainPerPointCents: pricingSettings.porcelainPerPointCents,
  urgentBp: pricingSettings.urgentBp,
  washingMinimumCents: pricingSettings.washingMinimumCents,
  validityDays: pricingSettings.validityDays,
  travel: Object.fromEntries(
    travelCities.map((city) => {
      const t = travelByCity[city]!;
      return [city, { feeCents: t.feeCents, costCents: t.costCents }];
    }),
  ),
  minPhotosAfter: MIN_PHOTOS_AFTER,
  complaintHours: defaultCaseRules.complaintHours,
  warrantyHours: defaultCaseRules.warrantyHours,
});

/** Allowed ranges. Money in centavos, percentages in bp, both inclusive. */
export const limits = {
  targetTicketCents: { min: 1, max: 10_000_000 },
  modifierBp: { min: 0, max: 10_000 },
  porcelainPerPointCents: { min: 0, max: 100_000 },
  washingMinimumCents: { min: 0, max: 1_000_000 },
  validityDays: { min: 1, max: 30 },
  travelCents: { min: 0, max: 100_000 },
  minPhotosAfter: { min: 0, max: 20 },
  /** As `isCaseHours`: an hour to 30 days. */
  caseHours: { min: 1, max: 720 },
} as const;

/** Pricing settings for the quote calculator: demo defaults with the owner's values on top. */
export function toPricingSettings(settings: CompanySettings): PricingSettings {
  return {
    ...pricingSettings,
    targetTicketCents: settings.targetTicketCents,
    highCeilingBp: settings.highCeilingBp,
    porcelainPerPointCents: settings.porcelainPerPointCents,
    urgentBp: settings.urgentBp,
    washingMinimumCents: settings.washingMinimumCents,
    validityDays: settings.validityDays,
  };
}

// ── Parsing ───────────────────────────────────────────────────────────────

/** "R$ 750", "750,50", "0" → centavos; null when not an amount. */
export function parseMoneyField(input: string, allowZero: boolean): number | null {
  if (allowZero && /^\s*(R\$\s*)?0+([.,]0{1,2})?\s*$/i.test(input)) return 0;
  return parseAmountInput(input);
}

/** "30", "30%", "25,5" → 3000, 2550 bp; at most two decimals; null otherwise. */
export function parsePercentBp(input: string): number | null {
  const match = /^(\d{1,5})(?:[.,](\d{1,2}))?$/.exec(input.replace(/%/g, "").replace(/\s/g, ""));
  if (!match) return null;
  // Integer arithmetic only (docs/BACKEND.md §1).
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

/** 3000 → "30", 2550 → "25,5", 1225 → "12,25" (comma decimals in both languages). */
export function formatBp(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const frac = Math.abs(bp % 100);
  if (frac === 0) return String(whole);
  return `${whole},${String(frac).padStart(2, "0").replace(/0$/, "")}`;
}

/** Centavos for an input field: 75_000 → "750", 75_050 → "750,50". */
export function moneyField(cents: number): string {
  const reais = Math.trunc(cents / 100);
  const rest = cents % 100;
  return rest === 0 ? String(reais) : `${reais},${String(rest).padStart(2, "0")}`;
}

// ── Draft and save ────────────────────────────────────────────────────────

export interface CompanyDraft {
  target: string;
  highCeiling: string;
  porcelain: string;
  urgent: string;
  washingMinimum: string;
  validityDays: string;
  travel: Partial<Record<CityId, { fee: string; cost: string }>>;
  minPhotosAfter: string;
  complaintHours: string;
  warrantyHours: string;
}

export function draftFrom(settings: CompanySettings): CompanyDraft {
  return {
    target: moneyField(settings.targetTicketCents),
    highCeiling: formatBp(settings.highCeilingBp),
    porcelain: moneyField(settings.porcelainPerPointCents),
    urgent: formatBp(settings.urgentBp),
    washingMinimum: moneyField(settings.washingMinimumCents),
    validityDays: String(settings.validityDays),
    travel: Object.fromEntries(
      travelCities.map((city) => {
        const t = settings.travel[city] ?? defaultCompanySettings.travel[city]!;
        return [city, { fee: moneyField(t.feeCents), cost: moneyField(t.costCents) }];
      }),
    ),
    minPhotosAfter: String(settings.minPhotosAfter),
    complaintHours: String(settings.complaintHours),
    warrantyHours: String(settings.warrantyHours),
  };
}

/** i18n key under `companySettings.errors`. */
export type FieldError = "amount" | "percent" | "days" | "count" | "hours" | "range";

/**
 * Field ids: target, highCeiling, porcelain, urgent, washingMinimum, validityDays,
 * minPhotosAfter, complaintHours, warrantyHours, travel.<city>.fee|cost.
 */
export type CompanyErrors = Record<string, FieldError>;

type Range = { min: number; max: number };

function checked(value: number | null, range: Range, kind: FieldError): number | FieldError {
  if (value === null) return kind;
  return value < range.min || value > range.max ? "range" : value;
}

export type ParseResult = { ok: true; value: CompanySettings } | { ok: false; errors: CompanyErrors };

export function parseCompanyDraft(draft: CompanyDraft): ParseResult {
  const errors: CompanyErrors = {};
  const take = (field: string, result: number | FieldError): number => {
    if (typeof result === "number") return result;
    errors[field] = result;
    return 0;
  };
  const whole = (input: string) => (/^\s*\d{1,3}\s*$/.test(input) ? Number(input) : null);
  const days = whole(draft.validityDays);
  const value: CompanySettings = {
    targetTicketCents: take(
      "target",
      checked(parseMoneyField(draft.target, false), limits.targetTicketCents, "amount"),
    ),
    highCeilingBp: take(
      "highCeiling",
      checked(parsePercentBp(draft.highCeiling), limits.modifierBp, "percent"),
    ),
    porcelainPerPointCents: take(
      "porcelain",
      checked(parseMoneyField(draft.porcelain, true), limits.porcelainPerPointCents, "amount"),
    ),
    urgentBp: take("urgent", checked(parsePercentBp(draft.urgent), limits.modifierBp, "percent")),
    washingMinimumCents: take(
      "washingMinimum",
      checked(parseMoneyField(draft.washingMinimum, true), limits.washingMinimumCents, "amount"),
    ),
    validityDays: take("validityDays", checked(days, limits.validityDays, "days")),
    travel: Object.fromEntries(
      travelCities.map((city) => {
        const t = draft.travel[city] ?? { fee: "", cost: "" };
        return [
          city,
          {
            feeCents: take(
              `travel.${city}.fee`,
              checked(parseMoneyField(t.fee, true), limits.travelCents, "amount"),
            ),
            costCents: take(
              `travel.${city}.cost`,
              checked(parseMoneyField(t.cost, true), limits.travelCents, "amount"),
            ),
          },
        ];
      }),
    ),
    minPhotosAfter: take(
      "minPhotosAfter",
      checked(whole(draft.minPhotosAfter), limits.minPhotosAfter, "count"),
    ),
    complaintHours: take("complaintHours", checked(whole(draft.complaintHours), limits.caseHours, "hours")),
    warrantyHours: take("warrantyHours", checked(whole(draft.warrantyHours), limits.caseHours, "hours")),
  };
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}

/** One changed value, for the toast now and the journal diff in Phase B (BACKEND §8.1). */
export interface SettingChange {
  field:
    | "target"
    | "highCeiling"
    | "porcelain"
    | "urgent"
    | "washingMinimum"
    | "validityDays"
    | "travelFee"
    | "travelCost"
    | "minPhotosAfter"
    | "complaintHours"
    | "warrantyHours";
  kind: "money" | "percent" | "days" | "count" | "hours";
  city?: CityId;
  from: number;
  to: number;
}

export function diffCompanySettings(before: CompanySettings, after: CompanySettings): SettingChange[] {
  const changes: SettingChange[] = [];
  const add = (
    field: SettingChange["field"],
    kind: SettingChange["kind"],
    from: number,
    to: number,
    city?: CityId,
  ) => {
    if (from !== to) changes.push({ field, kind, from, to, ...(city ? { city } : {}) });
  };
  add("target", "money", before.targetTicketCents, after.targetTicketCents);
  add("highCeiling", "percent", before.highCeilingBp, after.highCeilingBp);
  add("porcelain", "money", before.porcelainPerPointCents, after.porcelainPerPointCents);
  add("urgent", "percent", before.urgentBp, after.urgentBp);
  add("washingMinimum", "money", before.washingMinimumCents, after.washingMinimumCents);
  add("validityDays", "days", before.validityDays, after.validityDays);
  for (const city of travelCities) {
    const b = before.travel[city] ?? defaultCompanySettings.travel[city]!;
    const a = after.travel[city] ?? defaultCompanySettings.travel[city]!;
    add("travelFee", "money", b.feeCents, a.feeCents, city);
    add("travelCost", "money", b.costCents, a.costCents, city);
  }
  add("minPhotosAfter", "count", before.minPhotosAfter, after.minPhotosAfter);
  add("complaintHours", "hours", before.complaintHours, after.complaintHours);
  add("warrantyHours", "hours", before.warrantyHours, after.warrantyHours);
  return changes;
}

export type SaveResult =
  { ok: true; settings: CompanySettings; changes: SettingChange[] } | { ok: false; errors: CompanyErrors };

/** Validates and saves a draft. Owner only: any other role throws, whatever the UI shows. */
export function saveCompanySettings(role: Role, before: CompanySettings, draft: CompanyDraft): SaveResult {
  if (!canEditSettings(role)) throw new Error(`Role ${role} cannot change company settings`);
  const parsed = parseCompanyDraft(draft);
  if (!parsed.ok) return parsed;
  return { ok: true, settings: parsed.value, changes: diffCompanySettings(before, parsed.value) };
}

/** Back to the demo values. Owner only. */
export function resetCompanySettings(role: Role, before: CompanySettings): SaveResult {
  if (!canEditSettings(role)) throw new Error(`Role ${role} cannot change company settings`);
  return {
    ok: true,
    settings: defaultCompanySettings,
    changes: diffCompanySettings(before, defaultCompanySettings),
  };
}

// ── Stored value ──────────────────────────────────────────────────────────

function intIn(value: unknown, range: Range, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= range.min && value <= range.max
    ? value
    : fallback;
}

/**
 * Settings read back from the device (Phase A keeps them in localStorage):
 * any field that is missing, not an integer or out of range falls back to
 * the demo value, so a damaged entry can never break the quote.
 */
export function readStoredSettings(raw: unknown): CompanySettings {
  const d = defaultCompanySettings;
  const o = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const travel =
    o.travel !== null && typeof o.travel === "object" ? (o.travel as Record<string, unknown>) : {};
  return {
    targetTicketCents: intIn(o.targetTicketCents, limits.targetTicketCents, d.targetTicketCents),
    highCeilingBp: intIn(o.highCeilingBp, limits.modifierBp, d.highCeilingBp),
    porcelainPerPointCents: intIn(
      o.porcelainPerPointCents,
      limits.porcelainPerPointCents,
      d.porcelainPerPointCents,
    ),
    urgentBp: intIn(o.urgentBp, limits.modifierBp, d.urgentBp),
    washingMinimumCents: intIn(o.washingMinimumCents, limits.washingMinimumCents, d.washingMinimumCents),
    validityDays: intIn(o.validityDays, limits.validityDays, d.validityDays),
    travel: Object.fromEntries(
      travelCities.map((city) => {
        const fallback = d.travel[city]!;
        const t =
          travel[city] !== null && typeof travel[city] === "object"
            ? (travel[city] as Record<string, unknown>)
            : {};
        return [
          city,
          {
            feeCents: intIn(t.feeCents, limits.travelCents, fallback.feeCents),
            costCents: intIn(t.costCents, limits.travelCents, fallback.costCents),
          },
        ];
      }),
    ),
    minPhotosAfter: intIn(o.minPhotosAfter, limits.minPhotosAfter, d.minPhotosAfter),
    complaintHours: intIn(o.complaintHours, limits.caseHours, d.complaintHours),
    warrantyHours: intIn(o.warrantyHours, limits.caseHours, d.warrantyHours),
  };
}
