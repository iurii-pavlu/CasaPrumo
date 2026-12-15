import { createHash } from "node:crypto";

/**
 * Hash chain of the activity journal (docs/BACKEND.md §8.1):
 * `hash = sha256(prev_hash + row)`. "row" is the canonical form below, built
 * from the values exactly as PostgreSQL stores and returns them, so the
 * nightly check can recompute every hash from a plain SELECT.
 *
 * Changing this format breaks the check for every existing row: a new format
 * gets a new version tag and the check keeps reading the old one.
 */
export const HASH_FORMAT = "cp-audit-v1";

/** The stored fields of one journal row that the hash covers. */
export interface HashedRow {
  seq: number;
  id: string;
  occurredAt: Date;
  actorType: string;
  actorId: string | null;
  actorRole: string | null;
  section: string;
  entityType: string | null;
  entityId: string | null;
  action: string;
  channel: string;
  summaryRu: string;
  diff: unknown;
  requestId: string | null;
  /** As PostgreSQL prints the `inet` value. */
  ip: string | null;
  userAgent: string | null;
  result: string;
  errorCode: string | null;
}

/** JSON with object keys sorted at every level, so jsonb's own key order does not matter. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** The canonical text of a row: a JSON array of its fields in a fixed order. */
export function canonicalRow(row: HashedRow): string {
  return canonicalJson([
    HASH_FORMAT,
    row.seq,
    row.id,
    row.occurredAt.toISOString(),
    row.actorType,
    row.actorId,
    row.actorRole,
    row.section,
    row.entityType,
    row.entityId,
    row.action,
    row.channel,
    row.summaryRu,
    row.diff ?? null,
    row.requestId,
    row.ip,
    row.userAgent,
    row.result,
    row.errorCode,
  ]);
}

/** sha256 hex of the previous row's hash (empty for the first row), a newline and this row. */
export function hashRow(prevHash: string | null, row: HashedRow): string {
  return createHash("sha256")
    .update(`${prevHash ?? ""}\n${canonicalRow(row)}`, "utf8")
    .digest("hex");
}
