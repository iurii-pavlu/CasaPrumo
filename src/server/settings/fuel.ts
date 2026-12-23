/**
 * Fuel by distance (B-49, docs/BACKEND.md §4.5): the setting `travel.fuel`
 * holds where distances are measured from, the litre price of each fuel
 * type, the cars (fuel type, consumption, the installer each belongs to) and
 * the owner's policy on trips and cars (`src/lib/fuel.ts`).
 *
 * Versioned like every setting: a save adds the next `version` in force from
 * now, so a margin computed at an earlier moment (an order paid before, its
 * nightly recompute) keeps the litre price of its own moment. Only an active
 * owner saves; each save writes one journal entry «было → стало».
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { settings, users } from "@/db/schema";
import {
  defaultFuelPolicy,
  FUEL_LIMITS,
  fuelTypes,
  type FuelSettings,
  type FuelType,
  type Vehicle,
} from "@/lib/fuel";
import type { FuelSettingsData } from "@/features/settings/fuel-logic";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit";
import { MarginError } from "@/server/margin/errors";
import { settingAt } from "@/server/quotes/rules";

/** `settings.key` of the fuel settings. */
export const FUEL_KEY = "travel.fuel";

/** Where the owner measures from until he names another place (his message of Dec 22). */
export const DEFAULT_FUEL_ORIGIN = "Prefeitura de Blumenau, Praça Victor Konder, 2, Centro, Blumenau - SC";

const uuid = z.guid();
const vehicleValue = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .max(40),
    name: z.string().trim().min(1).max(60),
    fuel: z.enum(fuelTypes),
    kmPerLitreX10: z.int().min(FUEL_LIMITS.minKmPerLitreX10).max(FUEL_LIMITS.maxKmPerLitreX10),
    userId: uuid.nullable(),
  })
  .strict();

/** A stored row holds every field, so a partial row never resets the rest quietly. */
export const fuelValue = z
  .object({
    origin: z.string().trim().min(1).max(200),
    litreCents: z.partialRecord(z.enum(fuelTypes), z.int().min(1).max(FUEL_LIMITS.maxLitreCents)),
    vehicles: z
      .array(vehicleValue)
      .max(50)
      .refine((v) => new Set(v.map((x) => x.id)).size === v.length, "vehicle ids repeat")
      .refine((v) => {
        const owned = v.flatMap((x) => (x.userId ? [x.userId] : []));
        return new Set(owned).size === owned.length;
      }, "an installer has two cars"),
    policy: z.object({ trips: z.enum(["per_order", "per_visit"]), cars: z.enum(["lead", "each"]) }).strict(),
  })
  .strict();

/** What the screen starts from before the first save: no car, the litre price he gave (Dec 22). */
export const defaultFuelSettings: Readonly<FuelSettings> = {
  origin: DEFAULT_FUEL_ORIGIN,
  litreCents: { gasolina_comum: 579 },
  vehicles: [],
  policy: { ...defaultFuelPolicy },
};

/**
 * The fuel settings in force at `at`; null until the owner saves them (the
 * margin then keeps the city tariff). A row that does not parse stops the
 * margin like any other margin setting (no quiet fallback).
 */
export async function loadFuelSettings(db: DbExecutor, at: Date): Promise<FuelSettings | null> {
  const value = await settingAt(db, FUEL_KEY, at);
  if (value === undefined) return null;
  const parsed = fuelValue.safeParse(value);
  if (!parsed.success)
    throw new MarginError("SETTINGS_INVALID", `Setting "${FUEL_KEY}" is not valid`, { key: FUEL_KEY });
  return parsed.data;
}

export type FuelSettingsErrorCode = "FORBIDDEN" | "INVALID" | "UNCHANGED";

export class FuelSettingsError extends Error {
  readonly code: FuelSettingsErrorCode;

  constructor(code: FuelSettingsErrorCode, message: string) {
    super(message);
    this.name = "FuelSettingsError";
    this.code = code;
  }
}

const fuelNames: Record<FuelType, string> = {
  gasolina_comum: "gasolina comum",
  gasolina_aditivada: "gasolina aditivada",
  etanol: "etanol",
  diesel: "diesel",
};
const money = (cents: number | undefined) =>
  cents === undefined ? "—" : `R$ ${(cents / 100).toFixed(2).replace(".", ",")}`;
const kmPerLitre = (x10: number) => `${(x10 / 10).toFixed(1).replace(".", ",")} км/л`;

/** Each change in the journal's Russian, «было → стало». */
export function fuelChangesRu(
  before: FuelSettings,
  after: FuelSettings,
  names: ReadonlyMap<string, string>,
): string[] {
  const out: string[] = [];
  const person = (id: string | null) => (id ? (names.get(id) ?? "мастер") : "никто");
  if (before.origin !== after.origin) out.push(`отсчёт: ${before.origin} → ${after.origin}`);
  for (const fuel of fuelTypes)
    if (before.litreCents[fuel] !== after.litreCents[fuel])
      out.push(
        `литр ${fuelNames[fuel]}: ${money(before.litreCents[fuel])} → ${money(after.litreCents[fuel])}`,
      );
  const byId = (list: readonly Vehicle[]) => new Map(list.map((v) => [v.id, v]));
  const was = byId(before.vehicles);
  const now = byId(after.vehicles);
  for (const v of after.vehicles) {
    const old = was.get(v.id);
    if (!old) {
      out.push(
        `машина «${v.name}» добавлена: ${fuelNames[v.fuel]}, ${kmPerLitre(v.kmPerLitreX10)}, ${person(v.userId)}`,
      );
      continue;
    }
    const parts: string[] = [];
    if (old.name !== v.name) parts.push(`название «${old.name}» → «${v.name}»`);
    if (old.fuel !== v.fuel) parts.push(`топливо ${fuelNames[old.fuel]} → ${fuelNames[v.fuel]}`);
    if (old.kmPerLitreX10 !== v.kmPerLitreX10)
      parts.push(`расход ${kmPerLitre(old.kmPerLitreX10)} → ${kmPerLitre(v.kmPerLitreX10)}`);
    if (old.userId !== v.userId) parts.push(`мастер ${person(old.userId)} → ${person(v.userId)}`);
    if (parts.length > 0) out.push(`машина «${v.name}»: ${parts.join(", ")}`);
  }
  for (const v of before.vehicles) if (!now.has(v.id)) out.push(`машина «${v.name}» убрана`);
  if (before.policy.trips !== after.policy.trips)
    out.push(
      after.policy.trips === "per_visit"
        ? "поездки: одна на заказ → каждый выезд"
        : "поездки: каждый выезд → одна на заказ",
    );
  if (before.policy.cars !== after.policy.cars)
    out.push(
      after.policy.cars === "each"
        ? "машины: одна на заказ → машина каждого мастера"
        : "машины: машина каждого мастера → одна на заказ",
    );
  return out;
}

async function assertOwner(tx: DbExecutor, actorId: string): Promise<void> {
  if (!uuid.safeParse(actorId).success) throw new FuelSettingsError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new FuelSettingsError("FORBIDDEN", "Only the active owner edits the fuel settings");
}

/**
 * Saves `next` as the fuel settings in force from `at`, inside the caller's
 * `withAudit` transaction. Refuses a person who is not the active owner, a
 * value outside the limits, a car given to someone who is not an active
 * installer, and a save that changes nothing.
 */
export async function saveFuelSettings(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  next: FuelSettings,
  at: Date = new Date(),
): Promise<FuelSettings> {
  await assertOwner(tx, actorId);
  // The database checks again that this transaction is the active owner's (migration 0034).
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
  const parsed = fuelValue.safeParse(next);
  if (!parsed.success) throw new FuelSettingsError("INVALID", "A fuel setting is outside its limits");
  const value = parsed.data;

  const people = value.vehicles.flatMap((v) => (v.userId ? [v.userId] : []));
  const found =
    people.length === 0
      ? []
      : await tx
          .select({ id: users.id, name: users.name, role: users.role, status: users.status })
          .from(users)
          .where(inArray(users.id, people));
  if (people.some((id) => !found.some((u) => u.id === id && u.role === "installer" && u.status === "active")))
    throw new FuelSettingsError("INVALID", "A car belongs to someone who is not an active installer");

  // Two saves at once would take the same next version; one waits for the other.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:settings:fuel'))`);
  const stored = await loadFuelSettings(tx, at);
  const before = stored ?? defaultFuelSettings;
  const names = new Map<string, string>();
  const previous = before.vehicles.flatMap((v) => (v.userId ? [v.userId] : []));
  const all = [...new Set([...people, ...previous])];
  if (all.length > 0)
    for (const u of await tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, all)))
      names.set(u.id, u.name);
  const changes = fuelChangesRu(before, value, names);
  if (stored && changes.length === 0) throw new FuelSettingsError("UNCHANGED", "Nothing changed");

  const [row] = await tx
    .select({ max: sql<number>`coalesce(max(${settings.version}), 0)::int` })
    .from(settings)
    .where(eq(settings.key, FUEL_KEY));
  await tx.insert(settings).values({
    key: FUEL_KEY,
    value,
    version: (row?.max ?? 0) + 1,
    effectiveFrom: at,
    createdBy: actorId,
  });
  audit.record({
    section: "settings",
    action: stored ? "update" : "create",
    entityType: "setting",
    entityId: FUEL_KEY,
    summaryRu: `Топливо и машины: ${changes.length > 0 ? changes.join("; ") : "сохранены впервые"}`,
    diff: { before: stored, after: value },
  });
  return value;
}

/** What Settings → Компания shows (B-49b): the setting in force, else the starting values, and the active installers. */
export async function loadFuelSettingsData(db: DbExecutor, at: Date): Promise<FuelSettingsData> {
  const stored = await loadFuelSettings(db, at);
  const installers = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.role, "installer"), eq(users.status, "active")))
    .orderBy(asc(users.name));
  return { settings: stored ?? defaultFuelSettings, saved: stored !== null, installers };
}
