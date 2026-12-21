/**
 * «+ Партнёр» saved on the server (B-42b): a new partner enters as a prospect
 * («Переговоры»). The owner or a manager adds one (the Partners row of the
 * role matrix); a commission typed with it is a term, so only the owner may
 * (the same rule as the screen, `addPartner`, and the database trigger
 * `partners_terms_owner_only`). The form is checked again here with the
 * screen's own rules (`validatePartner`). The phone stays out of the journal
 * summary; the journal masks it in the record.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { partnerTypes } from "@/demo/partners";
import { normalisePhone } from "@/features/orders/new-lead";
import { parseCommission, validatePartner, type NewPartnerForm } from "@/features/partners/logic";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { localDate } from "@/server/repositories/db/shared";
import { CommissionError, rateText } from "./commissions";

const TYPE_RU: Record<(typeof partnerTypes)[number], string> = {
  designer: "дизайнер",
  architect: "архитектор",
  curtainShop: "салон штор",
  store: "магазин",
  factory: "фабрика",
};

/** Adds a partner; returns its id. Refused: FORBIDDEN, INVALID, NOT_FOUND (city), DUPLICATE (the name). */
export async function createPartner(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  form: NewPartnerForm,
  now: Date = new Date(),
): Promise<{ id: string; name: string }> {
  const [actor] = /^[0-9a-f-]{36}$/i.test(actorId)
    ? await tx
        .select({ role: schema.users.role, status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.id, actorId))
    : [];
  if (!actor || actor.status !== "active" || (actor.role !== "owner" && actor.role !== "manager"))
    throw new CommissionError("FORBIDDEN", "Only an active owner or manager adds partners");
  await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actorId }));

  if (!(partnerTypes as readonly string[]).includes(form.type))
    throw new CommissionError("INVALID", "Unknown partner type");
  if (validatePartner(form).length > 0) throw new CommissionError("INVALID", "The partner form is not valid");
  if (form.name.trim().length > 120 || form.contactName.trim().length > 120 || form.note.trim().length > 500)
    throw new CommissionError("INVALID", "A field is too long");
  const commissionBp = parseCommission(form.commission);
  if (commissionBp !== null && actor.role !== "owner")
    throw new CommissionError("FORBIDDEN", "Only the owner sets partner terms");

  const [city] = await tx
    .select({ id: schema.cities.id, name: schema.cities.name })
    .from(schema.cities)
    .where(eq(schema.cities.slug, form.cityId));
  if (!city) throw new CommissionError("NOT_FOUND", "No such city");

  const name = form.name.trim();
  // One name once: a double tap or a second device does not add the partner twice.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cp:partners:create'), hashtext(${name.toLowerCase()}))`,
  );
  const [same] = await tx
    .select({ id: schema.partners.id })
    .from(schema.partners)
    .where(
      and(sql`lower(${schema.partners.name}) = ${name.toLowerCase()}`, isNull(schema.partners.deletedAt)),
    );
  if (same) throw new CommissionError("DUPLICATE", "A partner with this name exists");

  const note = form.note.trim();
  const terms = commissionBp === null ? null : { since: localDate(now), commissionBp, b2bPrices: true };
  const [row] = await tx
    .insert(schema.partners)
    .values({
      name,
      type: form.type,
      status: "prospect",
      cityId: city.id,
      contactName: form.contactName.trim(),
      phoneE164: `+${normalisePhone(form.phone)}`,
      commissionBp: terms?.commissionBp ?? 0,
      b2bPrices: terms?.b2bPrices ?? false,
      contractSince: terms?.since ?? null,
      notes: note || null,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.partners.id });
  audit.record({
    section: "partners",
    action: "create",
    entityType: "partner",
    entityId: row!.id,
    summaryRu:
      `Новый партнёр «${name}» (${TYPE_RU[form.type]}, ${city.name})` +
      (terms ? `, условия: ${rateText(terms.commissionBp)}, цены B2B` : ""),
    diff: {
      after: {
        name,
        type: form.type,
        status: "prospect",
        city: form.cityId,
        commissionBp: terms?.commissionBp ?? 0,
        b2bPrices: terms?.b2bPrices ?? false,
        contractSince: terms?.since ?? null,
      },
    },
  });
  return { id: row!.id, name };
}
