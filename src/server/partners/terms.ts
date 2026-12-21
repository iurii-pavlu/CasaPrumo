/**
 * A partner's terms (B-42): the commission rate, the B2B prices and the day
 * they were agreed. The owner's alone: checked here, and again by the
 * database (trigger `partners_terms_owner_only`, migration 0026), so a
 * manager's session can never set them. Each change is journalled with what
 * it was before and after. Commissions already accrued keep the rate they
 * were accrued at.
 */
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { diffOf } from "@/server/audit/diff";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { localDate } from "@/server/repositories/db/shared";
import { CommissionError, EARLIEST_PAYOUT_DAY, rateText } from "./commissions";

/** The highest commission the screens accept: 50% (`parseCommission`). */
export const MAX_COMMISSION_BP = 5_000;

export interface PartnerTerms {
  commissionBp: number;
  b2bPrices: boolean;
  /** `YYYY-MM-DD`, the day the terms were agreed. */
  since: string;
}

const isCalendarDay = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const ruDay = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

const termsText = (t: { commissionBp: number; b2bPrices: boolean; since: string | null }) =>
  t.since === null
    ? "без договора"
    : `${rateText(t.commissionBp)}, ${t.b2bPrices ? "цены B2B" : "базовые цены"}, с ${ruDay(t.since)}`;

/**
 * Sets (or, with `terms` null, removes) the terms of partner `partnerId`.
 * Refused: FORBIDDEN (not the active owner), NOT_FOUND, INVALID (a rate
 * outside 0–50 %, a day that is not real or in the future). Returns whether
 * anything changed; an unchanged save is journalled as nothing and returns
 * false without writing.
 */
export async function setPartnerTerms(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  partnerId: string,
  terms: PartnerTerms | null,
  now: Date = new Date(),
): Promise<{ changed: boolean }> {
  const [actor] = /^[0-9a-f-]{36}$/i.test(actorId)
    ? await tx
        .select({ role: schema.users.role, status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.id, actorId))
    : [];
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new CommissionError("FORBIDDEN", "Only the active owner sets partner terms");
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));

  if (terms) {
    if (
      !Number.isInteger(terms.commissionBp) ||
      terms.commissionBp < 0 ||
      terms.commissionBp > MAX_COMMISSION_BP
    )
      throw new CommissionError("INVALID", "The commission is 0 to 50 %");
    if (!isCalendarDay(terms.since) || terms.since < EARLIEST_PAYOUT_DAY || terms.since > localDate(now))
      throw new CommissionError("INVALID", "The day of the terms must be a real day, not in the future");
    if (typeof terms.b2bPrices !== "boolean") throw new CommissionError("INVALID", "B2B prices is yes or no");
  }
  if (!/^[0-9a-f-]{36}$/i.test(partnerId)) throw new CommissionError("NOT_FOUND", "No such partner");
  const [partner] = await tx
    .select({
      id: schema.partners.id,
      name: schema.partners.name,
      commissionBp: schema.partners.commissionBp,
      b2bPrices: schema.partners.b2bPrices,
      since: schema.partners.contractSince,
    })
    .from(schema.partners)
    .where(and(eq(schema.partners.id, partnerId), isNull(schema.partners.deletedAt)))
    .for("update");
  if (!partner) throw new CommissionError("NOT_FOUND", "No such partner");

  const before = { commissionBp: partner.commissionBp, b2bPrices: partner.b2bPrices, since: partner.since };
  const after = terms
    ? { commissionBp: terms.commissionBp, b2bPrices: terms.b2bPrices, since: terms.since }
    : { commissionBp: 0, b2bPrices: false, since: null };
  const diff = diffOf(before, after);
  if (Object.keys(diff).length === 0) return { changed: false };

  await tx
    .update(schema.partners)
    .set({
      commissionBp: after.commissionBp,
      b2bPrices: after.b2bPrices,
      contractSince: after.since,
      updatedAt: now,
    })
    .where(eq(schema.partners.id, partner.id));
  audit.record({
    section: "partners",
    action: "update",
    entityType: "partner",
    entityId: partner.id,
    summaryRu: `Условия партнёра «${partner.name}»: ${termsText(before)} → ${termsText(after)}`,
    diff,
  });
  return { changed: true };
}
