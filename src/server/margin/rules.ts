/**
 * The setting the margin reads (BACKEND §1 "configuration over code", §4.5):
 * `margin.rules` = `{ defaultInstallerShareBp, taxBp }`, versioned in the
 * `settings` table like `quote.rules`. Until a row exists the Phase A values
 * apply (installer 40%, tax estimate 1.5%, `src/demo/pricing.ts`). The tax
 * share is an estimate until the regime table (`tax_rules`, Phase D).
 */
import { z } from "zod";
import { pricingSettings } from "@/demo/pricing";
import type { MarginRules } from "@/lib/margin-engine";
import type { DbExecutor } from "@/server/audit/types";
import { settingAt } from "@/server/quotes/rules";
import { MarginError } from "./errors";

export const MARGIN_RULES_KEY = "margin.rules";

export const defaultMarginRules: Readonly<MarginRules> = {
  defaultInstallerShareBp: pricingSettings.installerShareBp,
  taxBp: pricingSettings.taxBp,
};

/** A stored row holds every field, so a partial row never resets the other to its default quietly. */
export const marginRulesValue = z
  .object({
    defaultInstallerShareBp: z.int().min(0).max(10_000),
    taxBp: z.int().min(0).max(10_000),
  })
  .strict();

/** The rules in force at `at`; a stored row that does not parse stops the margin (no quiet fallback). */
export async function loadMarginRules(db: DbExecutor, at: Date): Promise<MarginRules> {
  const value = await settingAt(db, MARGIN_RULES_KEY, at);
  if (value === undefined) return defaultMarginRules;
  const parsed = marginRulesValue.safeParse(value);
  if (!parsed.success)
    throw new MarginError("SETTINGS_INVALID", `Setting "${MARGIN_RULES_KEY}" is not valid`, {
      key: MARGIN_RULES_KEY,
    });
  return parsed.data;
}
