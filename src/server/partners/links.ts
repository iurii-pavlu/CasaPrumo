/**
 * A partner's status and the clients a partner brought (B-42c). Both decide
 * whether an order earns the partner a commission (only an active partner's
 * clients do, B-42a), so both are the owner's alone: checked here, and again
 * by the database (triggers `partners_terms_owner_only`, widened in migration 0027, and `clients_partner_owner_only`), so a
 * manager's session can never change them. Each change is journalled with
 * what it was before and after; a save that changes nothing writes nothing.
 * Commissions already accrued are not touched: they keep the partner and
 * the rate they were accrued with.
 */
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import { partnerStatuses, type PartnerStatus } from "@/demo/partners";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { CommissionError } from "./commissions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUS_RU: Record<PartnerStatus, string> = {
  prospect: "переговоры",
  active: "активный",
  paused: "на паузе",
};

async function assertOwner(tx: DbExecutor, actorId: string, what: string): Promise<void> {
  const [actor] = UUID.test(actorId)
    ? await tx
        .select({ role: schema.users.role, status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.id, actorId))
    : [];
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new CommissionError("FORBIDDEN", `Only the active owner ${what}`);
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
}

async function partnerRow(tx: DbExecutor, partnerId: string) {
  if (!UUID.test(partnerId)) throw new CommissionError("NOT_FOUND", "No such partner");
  const [partner] = await tx
    .select({ id: schema.partners.id, name: schema.partners.name, status: schema.partners.status })
    .from(schema.partners)
    .where(and(eq(schema.partners.id, partnerId), isNull(schema.partners.deletedAt)))
    .for("update");
  if (!partner) throw new CommissionError("NOT_FOUND", "No such partner");
  return partner;
}

/**
 * Moves partner `partnerId` to `status` (prospect, active, paused).
 * Refused: FORBIDDEN, NOT_FOUND, INVALID (another status).
 */
export async function setPartnerStatus(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  partnerId: string,
  status: string,
  now: Date = new Date(),
): Promise<{ changed: boolean }> {
  await assertOwner(tx, actorId, "changes a partner's status");
  if (!(partnerStatuses as readonly string[]).includes(status))
    throw new CommissionError("INVALID", "Unknown partner status");
  const next = status as PartnerStatus;
  const partner = await partnerRow(tx, partnerId);
  if (partner.status === next) return { changed: false };
  await tx
    .update(schema.partners)
    .set({ status: next, updatedAt: now })
    .where(eq(schema.partners.id, partner.id));
  audit.record({
    section: "partners",
    action: "update",
    entityType: "partner",
    entityId: partner.id,
    summaryRu: `Статус партнёра «${partner.name}»: ${STATUS_RU[partner.status]} → ${STATUS_RU[next]}`,
    diff: { status: { before: partner.status, after: next } },
  });
  return { changed: true };
}

/**
 * Links client `clientId` to partner `partnerId`, or unlinks it (`partnerId`
 * null); linking a client of another partner moves it. `expectedPartnerId`
 * is the client's partner the screen showed: when the client was moved
 * meanwhile (another device, another tab) nothing is written and the answer
 * is STALE, so an old page never takes a client from the partner it now
 * belongs to. Refused: FORBIDDEN, NOT_FOUND (client or partner), STALE. The
 * journal names the partners, never the client's name or phone.
 */
export async function setClientPartner(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  clientId: string,
  partnerId: string | null,
  expectedPartnerId: string | null,
  now: Date = new Date(),
): Promise<{ changed: boolean }> {
  await assertOwner(tx, actorId, "links clients to partners");
  if (!UUID.test(clientId)) throw new CommissionError("NOT_FOUND", "No such client");
  const [client] = await tx
    .select({ id: schema.clients.id, partnerId: schema.clients.partnerId })
    .from(schema.clients)
    .where(and(eq(schema.clients.id, clientId), isNull(schema.clients.deletedAt)))
    .for("update");
  if (!client) throw new CommissionError("NOT_FOUND", "No such client");
  if (client.partnerId !== expectedPartnerId)
    throw new CommissionError("STALE", "The client's partner changed since the page was loaded");
  const next = partnerId === null ? null : await partnerRow(tx, partnerId);
  if ((next?.id ?? null) === client.partnerId) return { changed: false };
  const [previous] = client.partnerId
    ? await tx
        .select({ name: schema.partners.name })
        .from(schema.partners)
        .where(eq(schema.partners.id, client.partnerId))
    : [];

  await tx
    .update(schema.clients)
    .set({ partnerId: next?.id ?? null, updatedAt: now })
    .where(eq(schema.clients.id, client.id));
  audit.record({
    section: "partners",
    action: "update",
    entityType: "client",
    entityId: client.id,
    summaryRu: !next
      ? `Клиент отвязан от партнёра «${previous?.name ?? "—"}»`
      : previous
        ? `Клиент перенесён от партнёра «${previous.name}» к партнёру «${next.name}»`
        : `Клиент привязан к партнёру «${next.name}»`,
    diff: { partnerId: { before: client.partnerId, after: next?.id ?? null } },
  });
  return { changed: true };
}
