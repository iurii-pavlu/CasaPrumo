/**
 * Settings → Компания → «Топливо и машины» (B-49b): the form's draft of
 * `travel.fuel` (src/lib/fuel.ts) and its parsing. Shared by the card and its
 * tests; the server checks the same limits again (src/server/settings/fuel.ts).
 */
import { FUEL_LIMITS, fuelTypes, type FuelPolicy, type FuelSettings, type FuelType } from "@/lib/fuel";
import { moneyField, parseMoneyField } from "./company-logic";

/** What the card reads: the setting in force (or the starting values) and the installers a car can go to. */
export interface FuelSettingsData {
  settings: FuelSettings;
  /** False until the owner's first save: the margin then keeps the city tariff. */
  saved: boolean;
  installers: readonly { id: string; name: string }[];
}

export interface VehicleDraft {
  id: string;
  name: string;
  fuel: FuelType;
  kmPerLitre: string;
  userId: string;
}

export interface FuelDraft {
  origin: string;
  litre: Record<FuelType, string>;
  vehicles: VehicleDraft[];
  policy: FuelPolicy;
}

/** Field key → error code: `origin`, `litre.<fuel>`, `vehicles.<i>.name|kmPerLitre`. */
export type FuelErrors = Record<string, "required" | "amount" | "kmPerLitre" | "twoCars">;

/** 105 → "10,5". */
export const kmPerLitreField = (x10: number) => `${Math.trunc(x10 / 10)},${x10 % 10}`;

/** "10,5" or "10.5" or "10" → 105; null when not a consumption the limits allow. */
export function parseKmPerLitre(text: string): number | null {
  const m = /^(\d{1,2})(?:[.,](\d))?$/.exec(text.trim());
  if (!m) return null;
  const x10 = Number(m[1]) * 10 + Number(m[2] ?? "0");
  return x10 >= FUEL_LIMITS.minKmPerLitreX10 && x10 <= FUEL_LIMITS.maxKmPerLitreX10 ? x10 : null;
}

export function fuelDraftFrom(s: FuelSettings): FuelDraft {
  return {
    origin: s.origin,
    litre: Object.fromEntries(
      fuelTypes.map((f) => [f, s.litreCents[f] === undefined ? "" : moneyField(s.litreCents[f])]),
    ) as Record<FuelType, string>,
    vehicles: s.vehicles.map((v) => ({
      id: v.id,
      name: v.name,
      fuel: v.fuel,
      kmPerLitre: kmPerLitreField(v.kmPerLitreX10),
      userId: v.userId ?? "",
    })),
    policy: { ...s.policy },
  };
}

/** A new car's code, unique in the draft: `car-1`, `car-2`… */
export function nextVehicleId(vehicles: readonly { id: string }[]): string {
  let n = vehicles.length + 1;
  while (vehicles.some((v) => v.id === `car-${n}`)) n += 1;
  return `car-${n}`;
}

/** The draft as `travel.fuel`, or the errors of its fields. An empty litre field means no price for that fuel. */
export function parseFuelDraft(d: FuelDraft): { settings: FuelSettings } | { errors: FuelErrors } {
  const errors: FuelErrors = {};
  const origin = d.origin.trim();
  if (origin === "" || origin.length > 200) errors.origin = "required";
  const litreCents: FuelSettings["litreCents"] = {};
  for (const f of fuelTypes) {
    if (d.litre[f].trim() === "") continue;
    const cents = parseMoneyField(d.litre[f], false);
    if (cents === null || cents < 1 || cents > FUEL_LIMITS.maxLitreCents) errors[`litre.${f}`] = "amount";
    else litreCents[f] = cents;
  }
  const seen = new Set<string>();
  const vehicles = d.vehicles.map((v, i) => {
    const name = v.name.trim();
    if (name === "" || name.length > 60) errors[`vehicles.${i}.name`] = "required";
    const x10 = parseKmPerLitre(v.kmPerLitre);
    if (x10 === null) errors[`vehicles.${i}.kmPerLitre`] = "kmPerLitre";
    if (v.userId !== "") {
      if (seen.has(v.userId)) errors[`vehicles.${i}.userId`] = "twoCars";
      seen.add(v.userId);
    }
    return {
      id: v.id,
      name,
      fuel: v.fuel,
      kmPerLitreX10: x10 ?? 0,
      userId: v.userId === "" ? null : v.userId,
    };
  });
  if (Object.keys(errors).length > 0) return { errors };
  return { settings: { origin, litreCents, vehicles, policy: { ...d.policy } } };
}
