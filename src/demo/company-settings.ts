import { deepFreeze } from "./freeze";
import type { CityId } from "./types";

/**
 * Settings → Компания (S-24, A-28a): the company facts that have no other
 * home in the demo seed. Invented values only (LGPD): the CNPJ is a mask,
 * not a number. Prices, price steps, modifiers and the target ticket live in
 * `pricing.ts`, travel in `quotes.ts`, cities in `company.ts`, the tax regime
 * and pay models in `finance.ts`; this tab reads them from there.
 */

export interface LegalData {
  tradeName: string;
  /** Invented; Phase B takes the real values from the owner in Settings. */
  legalName: string;
  cnpjMasked: string;
  baseCity: string;
  timeZone: string;
}

export const legalData: LegalData = deepFreeze({
  tradeName: "Casa Prumo",
  legalName: "Casa Prumo Instalações (demo)",
  cnpjMasked: "XX.XXX.XXX/0001-XX",
  baseCity: "Blumenau, SC",
  timeZone: "America/Sao_Paulo",
});

/** `stages` (docs/BACKEND.md §2): cities open in waves, each with its launch rule. */
export interface Stage {
  id: string;
  number: number;
  cityIds: readonly CityId[];
  status: "launched" | "next" | "later";
  /** i18n key under `companySettings.stages.rules`. */
  ruleKey: "launched" | "okrAndProfit" | "later";
}

export const stages: readonly Stage[] = deepFreeze([
  {
    id: "stage-1",
    number: 1,
    cityIds: ["blumenau", "balneario-camboriu"],
    status: "launched",
    ruleKey: "launched",
  },
  { id: "stage-2", number: 2, cityIds: ["itajai", "itapema"], status: "next", ruleKey: "okrAndProfit" },
  { id: "stage-3", number: 3, cityIds: ["florianopolis"], status: "later", ruleKey: "later" },
] satisfies Stage[]);

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

/**
 * Working hours (docs/BACKEND.md §4.3): follow-up reminders are scheduled
 * only inside them. `null` = closed.
 */
export const workingHours: Readonly<Record<Weekday, { from: string; to: string } | null>> = deepFreeze({
  mon: { from: "08:00", to: "18:00" },
  tue: { from: "08:00", to: "18:00" },
  wed: { from: "08:00", to: "18:00" },
  thu: { from: "08:00", to: "18:00" },
  fri: { from: "08:00", to: "18:00" },
  sat: { from: "08:00", to: "12:00" },
  sun: null,
});
