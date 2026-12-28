/**
 * Settings → «Компания» on the server (B-06c, S-24, docs/BACKEND.md §1, §4.2):
 * the target ticket, the quote modifiers, the validity and the travel fee and
 * cost per city. They are the same `settings` rows the quote engine reads
 * (`quote.rules`, `quote.washing`, `quote.travel_by_city`, src/server/quotes/rules.ts), so the
 * quote screen, its PDF and a saved quote all use what the owner saved. The
 * installer's minimum after-photos before Finish is the `jobs.rules` row the
 * job steps read (src/server/installer/rules.ts, B-21b); the answer times
 * of a complaint and a warranty case are the `cases.rules` row read when a
 * case is opened (src/server/cases/service.ts, B-20).
 *
 * A save never edits a row: it adds the next `version` of each key that
 * changed, in force from now, so a quote priced earlier keeps the values of
 * its own moment (a sent quote is never repriced, BACKEND §4.2). Only an
 * active owner saves; the route gate (B-10) checks the role first and this
 * service checks the person again from `users`, as the Telegram service does.
 * Every save writes one journal entry with each change, in the same transaction.
 */
import { eq, sql } from "drizzle-orm";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { settings, users } from "@/db/schema";
import {
  diffCompanySettings,
  travelCities,
  type CompanySettings,
  type SettingChange,
} from "@/features/settings/company-logic";
import type { AuditRecorder, DbExecutor } from "@/server/audit";
import { CASE_RULES_KEY, parseCaseRules } from "@/features/orders/case-form";
import { loadCaseRules } from "@/server/cases/service";
import { JOB_RULES_KEY, jobRulesValue, loadJobRules } from "@/server/installer/rules";
import {
  loadQuoteSettings,
  loadTravelByCity,
  QUOTE_RULES_KEY,
  rulesValue,
  settingAt,
  TRAVEL_KEY,
  travelValue,
  WASHING_KEY,
  washingValue,
} from "@/server/quotes/rules";

export type CompanySettingsErrorCode = "FORBIDDEN" | "INVALID" | "UNCHANGED";

export class CompanySettingsError extends Error {
  readonly code: CompanySettingsErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: CompanySettingsErrorCode, message: string) {
    super(message);
    this.name = "CompanySettingsError";
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const noTravel = { feeCents: 0, costCents: 0 };

/**
 * The values in force at `at`, in the shape of the screen. A city with no
 * travel row shows R$ 0 / R$ 0, which is what the quote engine charges there.
 */
export async function loadCompanySettings(db: DbExecutor, at: Date): Promise<CompanySettings> {
  const rules = await loadQuoteSettings(db, at);
  const travel = await loadTravelByCity(db, at);
  const jobRules = await loadJobRules(db, at);
  const caseRules = await loadCaseRules(db, at);
  return {
    targetTicketCents: rules.targetTicketCents,
    highCeilingBp: rules.highCeilingBp,
    porcelainPerPointCents: rules.porcelainPerPointCents,
    urgentBp: rules.urgentBp,
    washingMinimumCents: rules.washingMinimumCents,
    validityDays: rules.validityDays,
    travel: Object.fromEntries(travelCities.map((city) => [city, travel[city] ?? noTravel])),
    minPhotosAfter: jobRules.minPhotosAfter,
    complaintHours: caseRules.complaintHours,
    warrantyHours: caseRules.warrantyHours,
  };
}

async function assertOwner(tx: DbExecutor, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new CompanySettingsError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new CompanySettingsError("FORBIDDEN", "Only the active owner edits the company settings");
}

async function nextVersion(tx: DbExecutor, key: string): Promise<number> {
  const [row] = await tx
    .select({ max: sql<number>`coalesce(max(${settings.version}), 0)::int` })
    .from(settings)
    .where(eq(settings.key, key));
  return (row?.max ?? 0) + 1;
}

function money(cents: number): string {
  return `R$ ${(cents / 100).toFixed(2).replace(".", ",")}`;
}

/** One change in the journal's Russian summary. */
function changeRu(c: SettingChange): string {
  const names: Record<SettingChange["field"], string> = {
    target: "цель среднего чека",
    highCeiling: "потолок выше 3,2 м",
    porcelain: "керамогранит за узел",
    urgent: "срочно",
    washingMinimum: "минимальный заказ с мойкой",
    validityDays: "срок сметы",
    travelFee: "выезд для клиента",
    travelCost: "наш расход на выезд",
    minPhotosAfter: "мин. фото после работы",
    complaintHours: "срок ответа на жалобу",
    warrantyHours: "срок ответа по гарантии",
  };
  const value = (n: number) =>
    c.kind === "money"
      ? money(n)
      : c.kind === "percent"
        ? `${n / 100}%`
        : c.kind === "count"
          ? String(n)
          : c.kind === "hours"
            ? `${n} ч`
            : `${n} дн.`;
  return `${names[c.field]}${c.city ? ` (${c.city})` : ""}: ${value(c.from)} → ${value(c.to)}`;
}

export interface SavedCompanySettings {
  settings: CompanySettings;
  changes: SettingChange[];
}

/**
 * Saves `next` as the values in force from `at`, inside the caller's
 * `withAudit` transaction. Refuses a person who is not the active owner, a
 * value outside the quote engine's limits, and a save that changes nothing
 * (the transaction then rolls back with no row and no entry).
 */
export async function saveCompanySettings(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  next: CompanySettings,
  at: Date = new Date(),
): Promise<SavedCompanySettings> {
  await assertOwner(tx, actorId);
  // The database checks again that this transaction is the active owner's (migration 0034).
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));

  const rules = rulesValue.safeParse({
    targetTicketCents: next.targetTicketCents,
    highCeilingBp: next.highCeilingBp,
    porcelainPerPointCents: next.porcelainPerPointCents,
    urgentBp: next.urgentBp,
    validityDays: next.validityDays,
  });
  const washing = washingValue.safeParse({ minimumCents: next.washingMinimumCents });
  const cityTravel = travelValue.safeParse(next.travel);
  const jobRules = jobRulesValue.safeParse({ minPhotosAfter: next.minPhotosAfter });
  const caseRules = parseCaseRules({
    complaintHours: next.complaintHours,
    warrantyHours: next.warrantyHours,
  });
  if (!rules.success || !washing.success || !cityTravel.success || !jobRules.success || !caseRules)
    throw new CompanySettingsError("INVALID", "A company setting is outside its limits");

  // Two saves at once would take the same next version; one waits for the other.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:settings:company'))`);

  const before = await loadCompanySettings(tx, at);
  const changes = diffCompanySettings(before, next);
  if (changes.length === 0) throw new CompanySettingsError("UNCHANGED", "Nothing changed");

  const keys: string[] = [];
  const add = async (key: string, value: unknown) => {
    await tx.insert(settings).values({
      key,
      value,
      version: await nextVersion(tx, key),
      effectiveFrom: at,
      createdBy: actorId,
    });
    keys.push(key);
  };
  const quoteFields: ReadonlySet<SettingChange["field"]> = new Set([
    "target",
    "highCeiling",
    "porcelain",
    "urgent",
    "validityDays",
  ]);
  if (changes.some((c) => quoteFields.has(c.field))) await add(QUOTE_RULES_KEY, rules.data);
  if (changes.some((c) => c.field === "washingMinimum")) await add(WASHING_KEY, washing.data);
  if (changes.some((c) => c.field === "minPhotosAfter")) await add(JOB_RULES_KEY, jobRules.data);
  if (changes.some((c) => c.field === "complaintHours" || c.field === "warrantyHours"))
    await add(CASE_RULES_KEY, caseRules);
  if (changes.some((c) => c.field === "travelFee" || c.field === "travelCost")) {
    // Cities not on this screen keep their stored values.
    const stored = travelValue.safeParse((await settingAt(tx, TRAVEL_KEY, at)) ?? {});
    await add(TRAVEL_KEY, { ...(stored.success ? stored.data : {}), ...cityTravel.data });
  }

  const after = await loadCompanySettings(tx, at);
  audit.record({
    section: "settings",
    action: "update",
    entityType: "setting",
    entityId: keys.join(", "),
    summaryRu: `Настройки компании изменены: ${changes.map(changeRu).join("; ")}`,
    diff: { before, after, changes },
  });
  return { settings: after, changes };
}
