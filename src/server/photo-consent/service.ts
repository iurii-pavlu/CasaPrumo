/**
 * Recording the client's answer about the photos of an order in marketing
 * (C-03, docs/BACKEND.md §10). Two ways in, one write (`writeConsent`):
 *
 * - the installer's phone while the job runs, before Finish: the command
 *   `photoConsent` of `src/server/installer/service.ts`, which has checked the
 *   person and locked their job and its order, and writes as `system` (ADR 0011);
 * - the owner or a manager in the order (`setPhotoConsent`), who also says how
 *   the client answered.
 *
 * The newest answer is the one in force: a client may agree later or take the
 * consent back at any time, and the journal keeps every answer. One exception:
 * a «no» the client gave the office stands until the owner or a manager changes
 * it, whatever the installer's phone sends. The order row is locked in both, so
 * two answers at once are stored one after the other.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@/db/schema";
import type { Role } from "@/demo/types";
import {
  declinedInOffice,
  officeConsentVias,
  photoConsentAnswers,
  type PhotoConsent,
  type PhotoConsentAnswer,
  type PhotoConsentVia,
} from "@/features/photo-consent/consent";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { orderHasClient } from "@/server/clients/live";
import { localDate, orderNumber } from "@/server/repositories/db/shared";
import { PhotoConsentError } from "./errors";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ANSWER_RU: Record<PhotoConsentAnswer, string> = { no: "нет", anonymous: "да, без имени и адреса" };
const VIA_RU: Record<PhotoConsentVia, string> = {
  on_site: "у клиента, перед завершением работы",
  whatsapp: "в WhatsApp",
  phone: "по телефону",
  in_person: "лично",
};

/** What the order drawer sends. */
export const photoConsentInput = z
  .object({
    orderNumber: z.string().max(12),
    answer: z.enum(photoConsentAnswers),
    via: z.enum(officeConsentVias),
  })
  .strict();

export type PhotoConsentInput = z.infer<typeof photoConsentInput>;

/**
 * Stores the answer of a locked order with its journal entry. The caller has
 * checked the person, locked the order row and set the row scope. Throws
 * UNCHANGED when the same answer, given the same way, is stored already, and
 * DECLINED_IN_OFFICE for a «yes» from the phone over a «no» of the office. A
 * «no» from the phone over that «no» is UNCHANGED too: stored as `on_site`, it
 * would let the next tap turn it into a «yes».
 */
export async function writeConsent(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  consent: { answer: PhotoConsentAnswer; via: PhotoConsentVia; recordedBy: string },
  now: Date,
): Promise<void> {
  const [before] = await tx
    .select({ answer: schema.orderPhotoConsents.answer, via: schema.orderPhotoConsents.via })
    .from(schema.orderPhotoConsents)
    .where(eq(schema.orderPhotoConsents.orderId, order.id));
  if (before?.answer === consent.answer && before.via === consent.via)
    throw new PhotoConsentError("UNCHANGED", "That answer is recorded already");
  if (consent.via === "on_site" && declinedInOffice(before))
    throw consent.answer === "no"
      ? new PhotoConsentError("UNCHANGED", "The office recorded that «no» already")
      : new PhotoConsentError("DECLINED_IN_OFFICE", "Only the owner or a manager changes this answer");

  const values = { ...consent, answeredAt: now };
  await tx
    .insert(schema.orderPhotoConsents)
    .values({ orderId: order.id, ...values })
    .onConflictDoUpdate({ target: schema.orderPhotoConsents.orderId, set: { ...values, updatedAt: now } });
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: order.id,
    summaryRu: `Заказ ${orderNumber(order.number)}: согласие клиента на фото в портфолио и соцсетях ${
      before ? `«${ANSWER_RU[before.answer]}»` : "«не спрашивали»"
    } → «${ANSWER_RU[consent.answer]}» (${VIA_RU[consent.via]})`,
    diff: {
      before: { photoConsent: before?.answer ?? null, photoConsentVia: before?.via ?? null },
      after: { photoConsent: consent.answer, photoConsentVia: consent.via },
    },
  });
}

/** Order number «#0142» or «0142» → 142; null when it is not one. */
function numberOf(label: string): number | null {
  const m = /^#?(\d{1,9})$/.exec(label.trim());
  return m ? Number(m[1]) : null;
}

/**
 * The owner or a manager records what the client answered. The person is
 * checked again (active, their role from the database) and the write runs in
 * their own row scope.
 */
export async function setPhotoConsent(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  input: PhotoConsentInput,
  now: Date = new Date(),
): Promise<void> {
  const parsed = photoConsentInput.safeParse(input);
  if (!parsed.success) throw new PhotoConsentError("INVALID", "The answer is not valid");
  if (!UUID.test(actorId)) throw new PhotoConsentError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || (actor.role !== "owner" && actor.role !== "manager"))
    throw new PhotoConsentError("FORBIDDEN", "Only an active owner or manager records the answer here");
  await setRowScope(tx, rowScopeOf({ role: actor.role as Role, personId: actorId }));

  const number = numberOf(parsed.data.orderNumber);
  const [order] =
    number === null
      ? []
      : await tx
          .select({ id: schema.orders.id, number: schema.orders.number })
          .from(schema.orders)
          .where(and(eq(schema.orders.number, number), isNull(schema.orders.deletedAt)))
          .for("update");
  if (!order || !(await orderHasClient(tx, order.id)))
    throw new PhotoConsentError("ORDER_NOT_FOUND", "No such order, or its client was erased");
  await writeConsent(
    tx,
    audit,
    order,
    { answer: parsed.data.answer, via: parsed.data.via, recordedBy: actorId },
    now,
  );
}

/** What the installer's phone shows of an order's answer. */
export interface PhoneConsent {
  photoConsent: PhotoConsentAnswer | null;
  /** The client declined at the office: the phone shows it and offers no change. */
  photoConsentLocked?: true;
}

/**
 * The recorded answers of these orders for the phone, by order id; an order
 * with none is absent. Read under the caller's row scope: an installer sees only the orders
 * they are on.
 */
export async function phoneConsentsOf(
  db: DbExecutor,
  orderIds: readonly string[],
): Promise<Map<string, PhoneConsent>> {
  if (orderIds.length === 0) return new Map();
  const rows = await db
    .select({
      orderId: schema.orderPhotoConsents.orderId,
      answer: schema.orderPhotoConsents.answer,
      via: schema.orderPhotoConsents.via,
    })
    .from(schema.orderPhotoConsents)
    .where(inArray(schema.orderPhotoConsents.orderId, [...new Set(orderIds)]));
  return new Map(
    rows.map((r) => [
      r.orderId,
      { photoConsent: r.answer, ...(declinedInOffice(r) && { photoConsentLocked: true as const }) },
    ]),
  );
}

/** Every recorded answer by order number, with who, when and how, for the order drawer (owner, manager). */
export async function loadPhotoConsents(db: DbExecutor): Promise<Record<string, PhotoConsent>> {
  const rows = await db
    .select({
      number: schema.orders.number,
      answer: schema.orderPhotoConsents.answer,
      via: schema.orderPhotoConsents.via,
      answeredAt: schema.orderPhotoConsents.answeredAt,
      recordedBy: schema.users.name,
    })
    .from(schema.orderPhotoConsents)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.orderPhotoConsents.orderId))
    .innerJoin(schema.users, eq(schema.users.id, schema.orderPhotoConsents.recordedBy))
    .where(isNull(schema.orders.deletedAt));
  return Object.fromEntries(
    rows.map(({ number, answeredAt, ...r }) => [
      orderNumber(number),
      { ...r, answeredOn: localDate(answeredAt) },
    ]),
  );
}
