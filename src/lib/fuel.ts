/**
 * Fuel cost of an order's trip by distance (B-49, docs/BACKEND.md §4.5): the
 * owner's formula «километры туда и обратно ÷ расход машины × цена литра».
 * The manager enters the distance one way (from Blumenau city hall to the
 * client, as Google Maps shows it); the round trip is twice that. The car is
 * the installer's own (`travel.fuel` → `vehicles`), with its fuel type and
 * consumption; the litre price is the one in force when the margin is
 * computed. Pure and shared by the server and the screens.
 *
 * Two choices are the owner's and live in the setting (`policy`), so his
 * answer is a settings change, not a code change:
 * - `trips`: `per_order` counts one trip per order (as the city tariff did);
 *   `per_visit` counts one per visit (the order's jobs), at least one;
 * - `cars`: `lead` counts the car of the installer with the largest share on
 *   the order (ties: the first by id); `each` counts every installer's car.
 */
import { roundCents } from "./money";

export const fuelTypes = ["gasolina_comum", "gasolina_aditivada", "etanol", "diesel"] as const;
export type FuelType = (typeof fuelTypes)[number];

export const FUEL_LIMITS = {
  /** One way, metres: 2 000 km covers any trip in Santa Catarina. */
  maxDistanceM: 2_000_000,
  /** Price per litre, centavos. */
  maxLitreCents: 10_000,
  /** Consumption in tenths of km per litre: 1,0 to 50,0 km/l. */
  minKmPerLitreX10: 10,
  maxKmPerLitreX10: 500,
} as const;

export interface Vehicle {
  /** Short code, e.g. `strada-1`. */
  id: string;
  /** What the owner calls it, e.g. «Fiat Strada». */
  name: string;
  fuel: FuelType;
  /** km per litre × 10 (10,5 km/l = 105). */
  kmPerLitreX10: number;
  /** The installer the car belongs to; null while it is nobody's. */
  userId: string | null;
}

export interface FuelPolicy {
  trips: "per_order" | "per_visit";
  cars: "lead" | "each";
}

/** The owner's answers pending (coordinator, Dec 22): one trip and one car per order. */
export const defaultFuelPolicy: Readonly<FuelPolicy> = { trips: "per_order", cars: "lead" };

export interface FuelSettings {
  /** Where every distance is measured from (shown next to the field and in the map link). */
  origin: string;
  /** Price per litre in centavos for each fuel type the owner has set. */
  litreCents: Partial<Record<FuelType, number>>;
  vehicles: Vehicle[];
  policy: FuelPolicy;
}

export interface TripInstaller {
  userId: string;
  /** The person's share of the order, bp. */
  orderShareBp: number;
}

export type FuelCost =
  | { kind: "distance"; cents: number; roundTripM: number; trips: number; vehicles: Vehicle[] }
  /** Why the trip cannot be priced by distance: the city tariff (an estimate) applies instead. */
  | { kind: "none"; reason: "no_settings" | "no_distance" | "no_installer" | "no_vehicle" | "no_price" };

/** The round trip of a one-way distance. */
export const roundTripM = (oneWayM: number): number => oneWayM * 2;

/** Cost of one round trip in one car: 2 × km ÷ (km/l) × R$/l, rounded once to centavos. */
export function tripCents(oneWayM: number, vehicle: Vehicle, litreCents: number): number {
  // 2 × (m / 1000) ÷ (x10 / 10) × price = m × price ÷ (50 × x10); all integers well below 2^53.
  return roundCents((oneWayM * litreCents) / (50 * vehicle.kmPerLitreX10));
}

/** The cars that make the order's trip under the policy (empty when none is known). */
function tripVehicles(settings: FuelSettings, installers: readonly TripInstaller[]): Vehicle[] | null {
  if (installers.length === 0) return null;
  const carOf = (userId: string) => settings.vehicles.find((v) => v.userId === userId);
  if (settings.policy.cars === "each") {
    const cars = installers.map((i) => carOf(i.userId));
    return cars.some((c) => !c) ? [] : (cars as Vehicle[]);
  }
  const lead = [...installers].sort(
    (a, b) => b.orderShareBp - a.orderShareBp || a.userId.localeCompare(b.userId),
  )[0]!;
  const car = carOf(lead.userId);
  return car ? [car] : [];
}

/**
 * The order's fuel cost, or why it has none. `visits` is the number of the
 * order's visits (jobs); it only counts under `trips: per_visit`.
 */
export function orderFuelCost(input: {
  settings: FuelSettings | null;
  oneWayM: number | null;
  installers: readonly TripInstaller[];
  visits: number;
}): FuelCost {
  const { settings, oneWayM } = input;
  if (!settings) return { kind: "none", reason: "no_settings" };
  if (oneWayM === null) return { kind: "none", reason: "no_distance" };
  const vehicles = tripVehicles(settings, input.installers);
  if (vehicles === null) return { kind: "none", reason: "no_installer" };
  if (vehicles.length === 0) return { kind: "none", reason: "no_vehicle" };
  const prices = vehicles.map((v) => settings.litreCents[v.fuel]);
  if (prices.some((p) => p === undefined)) return { kind: "none", reason: "no_price" };
  const trips = settings.policy.trips === "per_visit" ? Math.max(1, input.visits) : 1;
  const perTrip = vehicles.reduce((sum, v, i) => sum + tripCents(oneWayM, v, prices[i]!), 0);
  return { kind: "distance", cents: perTrip * trips, roundTripM: roundTripM(oneWayM), trips, vehicles };
}
