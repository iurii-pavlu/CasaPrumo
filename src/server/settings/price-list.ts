/**
 * The price list of Settings → «Компания» on the server (B-48b, BACKEND §2 `services`, §4.2): the
 * owner changes a service's base price, B2B price and consumables estimate, and takes it off sale
 * or offers it again. These are the rows the quote engine prices with, so a new quote and a draft
 * saved again use them at once.
 *
 * What was already priced does not change: a sent quote keeps the unit prices stored on its lines
 * and its PDF (BACKEND §4.2), and an unsent draft priced at the old values is refused at the PDF
 * and at sending with `QUOTE_OUTDATED` (`prices_changed` or `service_not_offered`) until it is
 * saved again. Only an active owner saves (the route gate checks the role, this service the person
 * again); each change carries the values the form showed, and a service changed meanwhile by
 * someone else is refused (`STALE`) instead of overwritten. At least one single service stays
 * offered. One journal entry per changed service, «было → стало», in the same transaction.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { services, users } from "@/db/schema";
import {
  changedFields,
  keepsOneOffered,
  validPriceValues,
  type PriceChange,
  type PriceValues,
} from "@/features/settings/price-list-logic";
import type { AuditRecorder, DbExecutor } from "@/server/audit";

export type PriceListErrorCode = "FORBIDDEN" | "INVALID" | "UNCHANGED" | "STALE" | "LAST_SERVICE";

export class PriceListError extends Error {
  readonly code: PriceListErrorCode;

  constructor(code: PriceListErrorCode, message: string) {
    super(message);
    this.name = "PriceListError";
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CHANGES = 500;

const money = (cents: number) => `R$ ${(cents / 100).toFixed(2).replace(".", ",")}`;

function changeRu(name: string, c: PriceChange): string {
  const parts = changedFields(c).map((field) => {
    if (field === "base") return `цена ${money(c.from.basePriceCents)} → ${money(c.to.basePriceCents)}`;
    if (field === "b2b") return `B2B ${money(c.from.b2bPriceCents)} → ${money(c.to.b2bPriceCents)}`;
    if (field === "consumables")
      return `расходники ${money(c.from.consumablesCents)} → ${money(c.to.consumablesCents)}`;
    return c.to.active ? "снова в продаже" : "снята с продажи";
  });
  return `Прайс, «${name}»: ${parts.join("; ")}`;
}

const valuesOf = (row: typeof services.$inferSelect): PriceValues => ({
  basePriceCents: row.basePriceCents,
  b2bPriceCents: row.b2bPriceCents,
  consumablesCents: row.consumablesEstCents,
  active: row.active,
});

const same = (a: PriceValues, b: PriceValues) =>
  a.basePriceCents === b.basePriceCents &&
  a.b2bPriceCents === b.b2bPriceCents &&
  a.consumablesCents === b.consumablesCents &&
  a.active === b.active;

/**
 * Applies `changes` inside the caller's `withAudit` transaction and returns the ones written.
 * Refuses (nothing written): `FORBIDDEN` for anyone but the active owner, `INVALID` for an unknown
 * or deleted service, a repeated one or an amount out of range, `STALE` when a service no longer
 * has the values the form showed, `LAST_SERVICE` when no single service would stay offered, and
 * `UNCHANGED` when nothing differs.
 */
export async function savePriceList(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  changes: readonly PriceChange[],
  at: Date = new Date(),
): Promise<PriceChange[]> {
  if (!UUID.test(actorId)) throw new PriceListError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new PriceListError("FORBIDDEN", "Only the active owner edits the price list");

  const codes = changes.map((c) => c.code);
  if (changes.length > MAX_CHANGES || new Set(codes).size !== codes.length)
    throw new PriceListError("INVALID", "Too many or repeated services");
  // Only the new values are checked: the old ones are compared with the row below (STALE), so a
  // service stored with a price out of range (by hand, or before this check) can still be fixed.
  if (!changes.every((c) => validPriceValues(c.to)))
    throw new PriceListError("INVALID", "An amount is out of range");
  const real = changes.filter((c) => !same(c.from, c.to));
  if (real.length === 0) throw new PriceListError("UNCHANGED", "Nothing changed");

  // The rows are locked, so two saves of the same service run one after the other.
  const rows = await tx
    .select()
    .from(services)
    .where(
      and(
        inArray(
          services.code,
          real.map((c) => c.code),
        ),
        isNull(services.deletedAt),
      ),
    )
    .for("update");
  const byCode = new Map(rows.map((r) => [r.code, r]));
  for (const change of real) {
    const row = byCode.get(change.code);
    if (!row) throw new PriceListError("INVALID", `No service ${change.code}`);
    if (!same(valuesOf(row), change.from))
      throw new PriceListError("STALE", `Service ${change.code} changed since the form was opened`);
  }

  for (const change of real) {
    const row = byCode.get(change.code)!;
    await tx
      .update(services)
      .set({
        basePriceCents: change.to.basePriceCents,
        b2bPriceCents: change.to.b2bPriceCents,
        consumablesEstCents: change.to.consumablesCents,
        active: change.to.active,
        updatedAt: at,
      })
      .where(eq(services.id, row.id));
    audit.record({
      section: "settings",
      action: "update",
      entityType: "service",
      entityId: row.id,
      summaryRu: changeRu(row.nameRu, change),
      diff: { before: { code: row.code, ...change.from }, after: { code: row.code, ...change.to } },
    });
  }

  const offered = await tx
    .select({ combo: services.combo, active: services.active })
    .from(services)
    .where(isNull(services.deletedAt));
  if (!keepsOneOffered(offered))
    throw new PriceListError("LAST_SERVICE", "At least one single service must stay offered");
  return real;
}
