/**
 * The opening cash on the server (B-06d, docs/BACKEND.md §1, §8.1): the cash
 * balance on a day, from which Finance counts the ledger
 * (`finance.opening_cash`, read by src/server/repositories/db/finance-calendar.ts).
 *
 * - Only the active owner writes it; the route gate (B-10) checks the role and
 *   this service checks the person again from `users`.
 * - It is set once. Any later change is a correction: it needs a reason and the
 *   owner's confirmation, and is refused if it changes nothing.
 * - A save never edits a row: it adds the next `version` in force from now, so
 *   the earlier value stays readable, and the journal entry (same transaction)
 *   keeps the value before and after with the reason.
 * - Amounts are whole centavos, parsed again here from the form's text.
 */
import { eq, sql } from "drizzle-orm";
import { settings, users } from "@/db/schema";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import {
  parseOpeningCashDraft,
  type OpeningCashDraft,
  type OpeningCashErrors,
  type OpeningCashMode,
  type OpeningCashValue,
} from "@/features/finance/opening-cash";
import type { AuditRecorder, DbExecutor } from "@/server/audit";
import { settingAt } from "@/server/quotes/rules";
import { OPENING_CASH_KEY, openingCashValue } from "@/server/repositories/db/finance-settings";
import { localDate } from "@/server/repositories/db/shared";

export type OpeningCashErrorCode =
  | "FORBIDDEN"
  | "INVALID"
  | "NOT_CONFIRMED"
  | "ALREADY_SET"
  | "NOT_SET"
  | "STALE"
  | "UNCHANGED"
  | "STORED_INVALID";

export class OpeningCashError extends Error {
  constructor(
    readonly code: OpeningCashErrorCode,
    message: string,
    readonly errors: OpeningCashErrors = {},
  ) {
    super(message);
    this.name = "OpeningCashError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OpeningCashRequest {
  mode: OpeningCashMode;
  draft: OpeningCashDraft;
  /** The owner pressed «Подтвердить» on the summary of the change. */
  confirmed: boolean;
  /**
   * The value the review step showed as «Было» (null when none was shown). A
   * correction is refused as STALE when the value in force is no longer that
   * one (saved meanwhile on another device or tab), so the owner never
   * confirms a change against a value they did not see.
   */
  expected: OpeningCashValue | null;
}

export interface SavedOpeningCash {
  before: OpeningCashValue | null;
  after: OpeningCashValue;
}

async function assertOwner(tx: DbExecutor, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new OpeningCashError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new OpeningCashError("FORBIDDEN", "Only the active owner sets the opening cash");
}

/** The value in force at `at`, or null when none was stored. */
export async function loadOpeningCash(db: DbExecutor, at: Date): Promise<OpeningCashValue | null> {
  const stored = await settingAt(db, OPENING_CASH_KEY, at);
  if (stored === undefined) return null;
  const parsed = openingCashValue.safeParse(stored);
  if (!parsed.success)
    throw new OpeningCashError("STORED_INVALID", `Setting "${OPENING_CASH_KEY}" is not valid`);
  return parsed.data;
}

function money(cents: number): string {
  const abs = Math.abs(cents);
  const reais = Math.trunc(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${cents < 0 ? "-" : ""}R$ ${reais},${String(abs % 100).padStart(2, "0")}`;
}

function day(iso: string): string {
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
}

const sameValue = (a: OpeningCashValue | null, b: OpeningCashValue | null) =>
  a === null || b === null ? a === b : a.cents === b.cents && a.on === b.on;

const describe = (v: OpeningCashValue) => `${money(v.cents)} на ${day(v.on)}`;

/**
 * Sets or corrects the opening cash in force from `at`, inside the caller's
 * `withAudit` transaction. Refuses a person who is not the active owner, an
 * unconfirmed save, a value outside the limits, a second «set», a correction
 * without a reason or before anything was set, a correction reviewed against
 * a value that is no longer in force, and a correction that changes nothing (the transaction then rolls back with no row and no entry).
 */
export async function saveOpeningCash(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: OpeningCashRequest,
  at: Date = new Date(),
): Promise<SavedOpeningCash> {
  await assertOwner(tx, actorId);
  // The database checks again that this transaction is the active owner's (migration 0034).
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
  if (request.mode !== "set" && request.mode !== "correct")
    throw new OpeningCashError("INVALID", "Unknown mode");

  const parsed = parseOpeningCashDraft(request.draft, localDate(at), request.mode);
  if (!parsed.ok) throw new OpeningCashError("INVALID", "The opening cash is not valid", parsed.errors);
  if (request.confirmed !== true) throw new OpeningCashError("NOT_CONFIRMED", "The owner did not confirm");

  // Two saves at once would take the same next version; one waits for the other.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:settings:finance.opening_cash'))`);

  const before = await loadOpeningCash(tx, at);
  const after = parsed.value;
  if (request.mode === "set" && before !== null)
    throw new OpeningCashError("ALREADY_SET", "The opening cash is already set; correct it instead");
  if (request.mode === "correct" && before === null)
    throw new OpeningCashError("NOT_SET", "Nothing to correct yet");
  if (request.mode === "correct" && !sameValue(before, request.expected))
    throw new OpeningCashError("STALE", "The opening cash changed since the owner reviewed it");
  if (before !== null && before.cents === after.cents && before.on === after.on)
    throw new OpeningCashError("UNCHANGED", "Nothing changed");

  const [row] = await tx
    .select({ max: sql<number>`coalesce(max(${settings.version}), 0)::int` })
    .from(settings)
    .where(eq(settings.key, OPENING_CASH_KEY));
  await tx.insert(settings).values({
    key: OPENING_CASH_KEY,
    value: openingCashValue.parse(after),
    version: (row?.max ?? 0) + 1,
    effectiveFrom: at,
    createdBy: actorId,
  });

  audit.record({
    section: "finance",
    action: before === null ? "create" : "update",
    entityType: "setting",
    entityId: OPENING_CASH_KEY,
    summaryRu:
      before === null
        ? `Начальная касса задана: ${describe(after)}`
        : `Начальная касса исправлена: ${describe(before)} → ${describe(after)}. Причина: ${parsed.reason}`,
    diff: { before, after, reason: parsed.reason },
  });
  return { before, after };
}
