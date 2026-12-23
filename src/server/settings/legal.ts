/**
 * Settings → «Компания» → «Реквизиты» on the server (B-48a): the company's legal data printed on
 * the client's quote PDF, the versioned setting `company.legal` (src/features/settings/legal-logic.ts).
 *
 * A save never edits a row: it adds the next `version`, in force from now. A quote PDF reads the
 * row in force at its own moment, so a PDF made earlier is not changed. Only an active owner
 * saves (the route gate checks the role first, this service the person again), with one journal
 * entry «было → стало» in the same transaction. A CNPJ must pass its check digits; an empty one is
 * allowed and is then not printed.
 */
import { eq, sql } from "drizzle-orm";
import { settings, users } from "@/db/schema";
import {
  COMPANY_LEGAL_KEY,
  companyLegalValue,
  defaultCompanyLegal,
  diffLegal,
  type CompanyLegal,
  type LegalChange,
} from "@/features/settings/legal-logic";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit";
import { settingAt } from "@/server/quotes/rules";
import { CompanySettingsError } from "./company";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The legal data in force at `at`; the defaults (trade name and city) until the owner saved any.
 * A stored row that no longer parses reads as null fields (the screen then shows the defaults and
 * the next save replaces it); the PDF itself refuses such a row (`SETTINGS_INVALID`).
 */
export async function loadCompanyLegal(db: DbExecutor, at: Date): Promise<CompanyLegal> {
  const stored = await settingAt(db, COMPANY_LEGAL_KEY, at);
  if (stored === undefined || stored === null) return { ...defaultCompanyLegal };
  const parsed = companyLegalValue.safeParse(stored);
  return parsed.success ? parsed.data : { ...defaultCompanyLegal };
}

const shownRu = (v: string | null) => v ?? "—";
const namesRu: Record<LegalChange["field"], string> = {
  tradeName: "название",
  legalName: "юридическое название",
  cnpj: "CNPJ",
  phone: "телефон",
  email: "e-mail",
  city: "город",
};

export interface SavedCompanyLegal {
  legal: CompanyLegal;
  changes: LegalChange[];
}

/**
 * Saves `next` as the legal data in force from `at`, inside the caller's `withAudit` transaction.
 * Refuses a person who is not the active owner (`FORBIDDEN`), data that does not pass the schema
 * (`INVALID`, a CNPJ with wrong check digits among them) and a save that changes nothing
 * (`UNCHANGED`, nothing written).
 */
export async function saveCompanyLegal(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  next: CompanyLegal,
  at: Date = new Date(),
): Promise<SavedCompanyLegal> {
  if (!UUID.test(actorId)) throw new CompanySettingsError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new CompanySettingsError("FORBIDDEN", "Only the active owner edits the company's legal data");
  // The database checks again that this transaction is the active owner's (migrations 0034, 0035).
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));

  const parsed = companyLegalValue.safeParse(next);
  if (!parsed.success) throw new CompanySettingsError("INVALID", "The legal data does not pass its checks");

  // The same lock as the other company settings: two saves at once would take the same version.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:settings:company'))`);
  const before = await loadCompanyLegal(tx, at);
  const changes = diffLegal(before, parsed.data);
  if (changes.length === 0) throw new CompanySettingsError("UNCHANGED", "Nothing changed");

  const [row] = await tx
    .select({ max: sql<number>`coalesce(max(${settings.version}), 0)::int` })
    .from(settings)
    .where(eq(settings.key, COMPANY_LEGAL_KEY));
  await tx.insert(settings).values({
    key: COMPANY_LEGAL_KEY,
    value: parsed.data,
    version: (row?.max ?? 0) + 1,
    effectiveFrom: at,
    createdBy: actorId,
  });
  audit.record({
    section: "settings",
    action: "update",
    entityType: "setting",
    entityId: COMPANY_LEGAL_KEY,
    summaryRu: `Реквизиты компании изменены: ${changes
      .map((c) => `${namesRu[c.field]}: ${shownRu(c.from)} → ${shownRu(c.to)}`)
      .join("; ")}`,
    diff: { before, after: parsed.data },
  });
  return { legal: parsed.data, changes };
}
