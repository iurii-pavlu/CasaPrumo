/**
 * Where a client is (MAP-1, docs/BACKEND.md §4.1): the owner or a manager
 * enters the street, the building and flat, the district, whether the
 * building lets the installer in, and the point on the map. The installers of
 * the client's orders read it on their phone.
 *
 * One transaction inside the caller's `withAudit`; the person is checked
 * again (an active owner or manager) and works in their own row scope (row
 * security lets only the owner, a manager and the server write clients). The
 * row is locked and must still be the version the screen showed (`STALE`),
 * the same version the phone's change uses (`./phone.ts`).
 *
 * The journal says which fields changed and, for the building's access, from
 * what to what. It never holds the address or the point: the journal is never
 * erased, an address is personal data (LGPD).
 */
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { AccessStatus } from "@/demo/types";
import {
  changedPlaceFields,
  parsePlace,
  type ClientPlace,
  type PlaceErrors,
  type PlaceField,
} from "@/features/orders/client-place";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { clientVersionOf, nextVersion } from "./phone";

export type ClientPlaceErrorCode = "FORBIDDEN" | "NOT_FOUND" | "INVALID" | "UNCHANGED" | "STALE";

/** The place cannot be saved as asked; nothing was written. */
export class ClientPlaceError extends Error {
  readonly code: ClientPlaceErrorCode;
  /** `INVALID`: what is wrong, by field. */
  readonly fields: PlaceErrors;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: ClientPlaceErrorCode, message: string, fields: PlaceErrors = {}) {
    super(message);
    this.name = "ClientPlaceError";
    this.code = code;
    this.fields = fields;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FIELD_RU: Record<PlaceField, string> = {
  address: "улица и дом",
  condo: "ЖК и квартира",
  district: "район",
  accessStatus: "проход",
  point: "точка на карте",
};
const ACCESS_RU: Record<AccessStatus, string> = {
  cleared: "согласован",
  pending: "не согласован",
  house: "частный дом",
};
const accessRu = (status: AccessStatus | null) => (status ? ACCESS_RU[status] : "—");

/** The place as a client's row keeps it. */
export const placeOf = (
  row: Pick<
    typeof schema.clients.$inferSelect,
    "address" | "condo" | "district" | "accessStatus" | "placeLat" | "placeLng"
  >,
): ClientPlace => ({
  address: row.address,
  condo: row.condo,
  district: row.district,
  accessStatus: row.accessStatus,
  point: row.placeLat === null || row.placeLng === null ? null : { lat: row.placeLat, lng: row.placeLng },
});

/**
 * Saves where client `clientId` is, if the client is still at `version`.
 * Returns the client's new version.
 */
export async function saveClientPlace(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  input: {
    clientId: string;
    version: string;
    place: Parameters<typeof parsePlace>[0];
  },
  now: Date = new Date(),
): Promise<{ version: string }> {
  if (!UUID.test(actorId)) throw new ClientPlaceError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || (actor.role !== "owner" && actor.role !== "manager"))
    throw new ClientPlaceError("FORBIDDEN", "Only an active owner or manager changes a client's address");
  await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actorId }));

  const parsed = parsePlace(input.place);
  if (!parsed.ok) throw new ClientPlaceError("INVALID", "The place does not parse", parsed.errors);
  const after = parsed.value;

  const [client] = UUID.test(input.clientId)
    ? await tx
        .select({
          id: schema.clients.id,
          address: schema.clients.address,
          condo: schema.clients.condo,
          district: schema.clients.district,
          accessStatus: schema.clients.accessStatus,
          placeLat: schema.clients.placeLat,
          placeLng: schema.clients.placeLng,
          updatedAt: schema.clients.updatedAt,
        })
        .from(schema.clients)
        // An erased client (LGPD) gets no new address.
        .where(and(eq(schema.clients.id, input.clientId), isNull(schema.clients.deletedAt)))
        .for("update")
    : [];
  if (!client) throw new ClientPlaceError("NOT_FOUND", "No such client");
  if (clientVersionOf(client) !== input.version)
    throw new ClientPlaceError("STALE", "The client changed since the screen showed it");
  const before = placeOf(client);
  const changed = changedPlaceFields(before, after);
  if (changed.length === 0) throw new ClientPlaceError("UNCHANGED", "Nothing changed");

  const updatedAt = nextVersion(client, now);
  const { point, ...texts } = after;
  await tx
    .update(schema.clients)
    .set({ ...texts, placeLat: point?.lat ?? null, placeLng: point?.lng ?? null, updatedAt })
    .where(eq(schema.clients.id, client.id));

  const access = changed.includes("accessStatus");
  audit.record({
    section: "orders",
    action: "update",
    entityType: "client",
    entityId: client.id,
    summaryRu:
      `Адрес клиента изменён: ${changed.map((f) => FIELD_RU[f]).join(", ")}` +
      (access ? ` (${accessRu(before.accessStatus)} → ${accessRu(after.accessStatus)})` : ""),
    diff: {
      before: access ? { accessStatus: before.accessStatus } : {},
      after: { changedFields: changed, ...(access && { accessStatus: after.accessStatus }) },
    },
  });
  return { version: updatedAt.toISOString() };
}
