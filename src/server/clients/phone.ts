/**
 * Changing a client's phone in the panel (C-29, docs/BACKEND.md §4.1): the
 * owner or a manager types the client's new number. Every chat is built from
 * the client's current phone when it is opened, so the next quote, follow-up,
 * review request or mailing goes to the new number, and nothing goes to the
 * old one, which may belong to someone else by now.
 *
 * One transaction inside the caller's `withAudit`; the person is checked
 * again (an active owner or manager) and works in their own row scope (row
 * security lets only the owner, a manager and the server write clients).
 *
 * - The number follows the lead form's rules (`parsePhone`): a Brazilian
 *   phone, stored as E.164 with "+".
 * - A number of another client is refused (`PHONE_TAKEN`, with that client's
 *   name): two clients never share a phone, and they are not merged here. The
 *   number of an erased client (LGPD) is refused too (`PHONE_ERASED`), as in
 *   the lead intake.
 * - Two people at once: the row is locked and must still be the version the
 *   screen showed (`STALE`), so nobody overwrites a change they did not see.
 * - The journal says old → new, each with its last four digits only
 *   (BACKEND §8.1), never the client's name.
 * - A lead is matched by the current phone (`intakeLead`): the new number
 *   finds this client, the old one makes a new client.
 */
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import { parsePhone, type PhoneError } from "@/features/orders/new-lead";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { maskPhone } from "@/server/audit/mask";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";

export type ClientPhoneErrorCode =
  "FORBIDDEN" | "NOT_FOUND" | "INVALID" | "UNCHANGED" | "STALE" | "PHONE_TAKEN" | "PHONE_ERASED";

/** The phone cannot be changed as asked; nothing was written. */
export class ClientPhoneError extends Error {
  readonly code: ClientPhoneErrorCode;
  /** `INVALID`: what is wrong with the number. */
  readonly field: PhoneError | null;
  /** `PHONE_TAKEN`: the client who has the number. */
  readonly takenBy: string | null;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(
    code: ClientPhoneErrorCode,
    message: string,
    details: { field?: PhoneError; takenBy?: string } = {},
  ) {
    super(message);
    this.name = "ClientPhoneError";
    this.code = code;
    this.field = details.field ?? null;
    this.takenBy = details.takenBy ?? null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The version of a client the screen shows and names back: when the row last changed. */
export const clientVersionOf = (row: { updatedAt: Date }): string => row.updatedAt.toISOString();

/** `now`, or a millisecond after the last change, so the version always moves on (also `./place.ts`). */
export const nextVersion = (row: { updatedAt: Date }, now: Date) =>
  now.getTime() > row.updatedAt.getTime() ? now : new Date(row.updatedAt.getTime() + 1);

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Error && (error.cause as { code?: unknown } | undefined)?.code === "23505";

/** Refuses a number that another client has, erased ones included. */
async function assertPhoneFree(tx: DbExecutor, phoneE164: string): Promise<void> {
  const [holder] = await tx
    .select({ name: schema.clients.name, deletedAt: schema.clients.deletedAt })
    .from(schema.clients)
    .where(eq(schema.clients.phoneE164, phoneE164));
  if (!holder) return;
  if (holder.deletedAt !== null)
    throw new ClientPhoneError("PHONE_ERASED", "This phone belongs to an erased client");
  throw new ClientPhoneError("PHONE_TAKEN", "Another client has this phone", { takenBy: holder.name });
}

/**
 * Changes the phone of client `clientId` to `phone` (as typed), if the client
 * is still at `version`. Returns the client's new version.
 */
export async function changeClientPhone(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  input: { clientId: string; phone: string; version: string },
  now: Date = new Date(),
): Promise<{ version: string }> {
  if (!UUID.test(actorId)) throw new ClientPhoneError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || (actor.role !== "owner" && actor.role !== "manager"))
    throw new ClientPhoneError("FORBIDDEN", "Only an active owner or manager changes a client's phone");
  await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actorId }));

  const parsed = parsePhone(input.phone);
  if (!parsed.ok) throw new ClientPhoneError("INVALID", "The phone does not parse", { field: parsed.error });

  const [client] = UUID.test(input.clientId)
    ? await tx
        .select({
          id: schema.clients.id,
          phoneE164: schema.clients.phoneE164,
          updatedAt: schema.clients.updatedAt,
        })
        .from(schema.clients)
        // An erased client (LGPD) gets no new number.
        .where(and(eq(schema.clients.id, input.clientId), isNull(schema.clients.deletedAt)))
        .for("update")
    : [];
  if (!client) throw new ClientPhoneError("NOT_FOUND", "No such client");
  if (clientVersionOf(client) !== input.version)
    throw new ClientPhoneError("STALE", "The client changed since the screen showed it");
  if (client.phoneE164 === parsed.phoneE164) throw new ClientPhoneError("UNCHANGED", "Nothing changed");

  await assertPhoneFree(tx, parsed.phoneE164);
  const updatedAt = nextVersion(client, now);
  try {
    // A savepoint: when a lead or another change takes the number at this very moment, the unique
    // key refuses it here and the answer can still name the client who has it.
    await tx.transaction(async (sp) => {
      await sp
        .update(schema.clients)
        .set({ phoneE164: parsed.phoneE164, updatedAt })
        .where(eq(schema.clients.id, client.id));
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    await assertPhoneFree(tx, parsed.phoneE164);
    throw error;
  }

  audit.record({
    section: "orders",
    action: "update",
    entityType: "client",
    entityId: client.id,
    summaryRu: `Телефон клиента изменён: ${maskPhone(client.phoneE164)} → ${maskPhone(parsed.phoneE164)}`,
    // The journal service masks both by the field's name (BACKEND §8.1).
    diff: { before: { phoneE164: client.phoneE164 }, after: { phoneE164: parsed.phoneE164 } },
  });
  return { version: updatedAt.toISOString() };
}
