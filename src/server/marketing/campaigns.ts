/**
 * Ad campaigns on the server (C-01, docs/UTM.md): Marketing → «Кампании».
 * The owner or a manager creates a campaign and closes or reopens it; the
 * form is checked again with the screen's own rules (`parseCampaignForm`),
 * the person again from `users`, and every change has its journal entry in the
 * same transaction (invariant 7). A campaign's code is the link to its leads
 * (`leads.campaign_code`), so it never changes and no campaign is deleted:
 * the database refuses both to the app's login (migration 0045).
 */
import { and, asc, eq, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { CsvColumns } from "@/features/marketing/ad-csv";
import type { AdSyncStatus, CsvChannel, SpendDay } from "@/features/marketing/ad-spend";
import {
  parseCampaignForm,
  type CampaignChannel,
  type CampaignContractor,
  type CampaignForm,
  type CampaignFormErrors,
  type CampaignRef,
  type CampaignRow,
} from "@/features/marketing/campaign-logic";
import { normalisePhone } from "@/features/orders/new-lead";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { citySlugs, typed } from "@/server/repositories/db/shared";
import { loadCompanyLegal } from "@/server/settings/legal";
import { loadAdSync, loadCsvColumns, loadSpendDays, loadSpendTotals } from "./ad-spend-read";

export type CampaignErrorCode = "FORBIDDEN" | "INVALID" | "NOT_FOUND" | "UNCHANGED";

/** The change is refused; nothing was written. */
export class CampaignError extends Error {
  readonly code: CampaignErrorCode;
  readonly errors: CampaignFormErrors;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: CampaignErrorCode, message: string, errors: CampaignFormErrors = {}) {
    super(message);
    this.name = "CampaignError";
    this.code = code;
    this.errors = errors;
  }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const CHANNEL_RU: Record<CampaignChannel, string> = {
  meta: "Meta Ads",
  google_ads: "Google Ads",
  google_maps: "Google Maps",
  other: "другое",
};

/** An active owner or manager; their row scope is set for the rest of the transaction. */
export async function assertStaff(tx: DbExecutor, actorId: string): Promise<void> {
  const [actor] = UUID.test(actorId)
    ? await tx
        .select({ role: schema.users.role, status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.id, actorId))
    : [];
  if (!actor || actor.status !== "active" || (actor.role !== "owner" && actor.role !== "manager"))
    throw new CampaignError("FORBIDDEN", "Only an active owner or manager changes campaigns");
  await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actorId }));
}

/** Creates a campaign inside the caller's `withAudit`; returns its id and code. */
export async function createCampaign(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  form: CampaignForm,
): Promise<{ id: string; code: string }> {
  await assertStaff(tx, actorId);
  const parsed = parseCampaignForm(form);
  if (!parsed.ok) throw new CampaignError("INVALID", "The campaign form does not parse", parsed.errors);
  const { code, name, channel, citySlug, contractorId } = parsed.value;

  let city: { id: string; name: string } | null = null;
  if (citySlug !== null) {
    [city = null] = await tx
      .select({ id: schema.cities.id, name: schema.cities.name })
      .from(schema.cities)
      .where(eq(schema.cities.slug, citySlug));
    if (!city) throw new CampaignError("INVALID", "Unknown city", { cityId: "invalid" });
  }
  if (contractorId !== null) {
    const [contractor] = UUID.test(contractorId)
      ? await tx
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(
            and(
              eq(schema.users.id, contractorId),
              eq(schema.users.role, "contractor"),
              eq(schema.users.status, "active"),
              sql`'ads' = any(${schema.users.contractorWork})`,
            ),
          )
      : [];
    if (!contractor)
      throw new CampaignError("INVALID", "Not an active ads contractor", { contractorId: "invalid" });
  }

  const [row] = await tx
    .insert(schema.campaigns)
    .values({ code, name, channel, cityId: city?.id ?? null, contractorId, createdBy: actorId })
    .onConflictDoNothing({ target: schema.campaigns.code })
    .returning({ id: schema.campaigns.id });
  if (!row) throw new CampaignError("INVALID", "The code is taken", { code: "taken" });
  audit.record({
    section: "marketing",
    action: "create",
    entityType: "campaign",
    entityId: row.id,
    summaryRu: `Новая кампания ${code} «${name}»: ${CHANNEL_RU[channel]}, ${city?.name ?? "все города"}`,
    diff: { after: { code, name, channel, city: citySlug, contractorId, active: true } },
  });
  return { id: row.id, code };
}

/** Closes a campaign or opens it again. Its links keep working either way: a late lead still counts. */
export async function setCampaignActive(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  campaignId: string,
  active: boolean,
  now: Date = new Date(),
): Promise<void> {
  await assertStaff(tx, actorId);
  const [campaign] = UUID.test(campaignId)
    ? await tx.select().from(schema.campaigns).where(eq(schema.campaigns.id, campaignId)).for("update")
    : [];
  if (!campaign) throw new CampaignError("NOT_FOUND", "No such campaign");
  // A second tap, or another device was first.
  if (campaign.active === active) throw new CampaignError("UNCHANGED", "Already so");
  await tx
    .update(schema.campaigns)
    .set({ active, closedAt: active ? null : now })
    .where(eq(schema.campaigns.id, campaignId));
  audit.record({
    section: "marketing",
    action: "update",
    entityType: "campaign",
    entityId: campaignId,
    summaryRu: `Кампания ${campaign.code} «${campaign.name}» ${active ? "открыта снова" : "закрыта"}`,
    diff: { before: { active: !active }, after: { active } },
  });
}

/** Every campaign, for the lead form: a code found in a pasted text names its source. */
export function loadCampaignRefs(db: DbExecutor): Promise<CampaignRef[]> {
  return db
    .select({ code: schema.campaigns.code, name: schema.campaigns.name, channel: schema.campaigns.channel })
    .from(schema.campaigns)
    .orderBy(asc(schema.campaigns.code));
}

export interface CampaignsData {
  campaigns: CampaignRow[];
  contractors: CampaignContractor[];
  /** The company's WhatsApp number (Settings → «Реквизиты» → phone) as wa.me digits; null while not set. */
  whatsappDigits: string | null;
  /** The latest days of spend of each campaign, newest first (C-04). */
  spendDays: SpendDay[];
  /** The columns of the last CSV of each platform, so they are matched once. */
  csvColumns: Partial<Record<CsvChannel, CsvColumns>>;
  /** How the automatic read of each platform stands (C-20). */
  adSync: AdSyncStatus[];
}

/** Marketing → «Кампании»: the campaigns with the leads of their codes, their spend, and what their links need. */
export async function loadCampaigns(db: DbExecutor, now: Date): Promise<CampaignsData> {
  const slugs = await citySlugs(db);
  const rows = await db.select().from(schema.campaigns).orderBy(asc(schema.campaigns.code));
  const leadRows = await db
    .select({ code: schema.leads.campaignCode, leads: sql<number>`count(*)::int` })
    .from(schema.leads)
    .innerJoin(schema.campaigns, eq(schema.campaigns.code, schema.leads.campaignCode))
    .where(sql`${schema.leads.deletedAt} is null`)
    .groupBy(schema.leads.campaignCode);
  const leads = new Map(leadRows.map((r) => [r.code, r.leads]));
  const contractorRows = await db
    .select({
      id: schema.users.id,
      name: schema.users.name,
      active: sql<boolean>`${schema.users.status} = 'active' and 'ads' = any(${schema.users.contractorWork})`,
    })
    .from(schema.users)
    .where(eq(schema.users.role, "contractor"))
    .orderBy(asc(schema.users.name));
  const { phone } = await loadCompanyLegal(db, now);
  const spend = await loadSpendTotals(db);
  return {
    campaigns: rows.map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      channel: c.channel,
      cityId: c.cityId === null ? null : (slugs.get(c.cityId) ?? null),
      contractorId: c.contractorId,
      active: c.active,
      leads: leads.get(c.code) ?? 0,
      spendCents: spend.get(c.id)?.spendCents ?? null,
      lastSpend: spend.get(c.id)?.last ?? null,
    })),
    contractors: contractorRows.map((c) => ({ id: c.id, name: typed(c.name), active: c.active })),
    whatsappDigits: phone ? normalisePhone(phone) : null,
    spendDays: await loadSpendDays(db),
    csvColumns: await loadCsvColumns(db),
    adSync: await loadAdSync(db, now),
  };
}
