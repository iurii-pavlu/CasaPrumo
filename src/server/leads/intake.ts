/**
 * Lead intake on the server (B-13, docs/BACKEND.md §4.1): a new lead typed by
 * the owner or a manager (Orders → «+ Новая заявка», or a chat pasted from
 * WhatsApp). The form's rules are shared with the screen in
 * `src/features/orders/new-lead.ts` (`parseLeadDraft`).
 *
 * One transaction, inside the caller's `withAudit`; a journal entry for every
 * write (invariant 7). The person is checked again (an active owner or
 * manager) and the writes run in that person's own row scope.
 *
 * - The client is found by `phone_e164` (unique): a known phone adds the lead
 *   and the order to that client and changes neither its name nor its city;
 *   a new phone creates the client. Two intakes of the same new phone at once
 *   meet at the unique key (`on conflict do nothing`), so both end on one
 *   client; a client whose phone changes at this very moment (C-29) no longer
 *   has it, so the lead is tried again and makes a new client. A phone of an
 *   erased client (LGPD) is refused (`CLIENT_ERASED`): its row only keeps the
 *   key.
 * - Consent to mailings (invariant 5) is kept with its time and source
 *   (`leadForm`) when the form says so; a known client who had none gains it.
 *   An unticked box never takes an earlier consent away.
 * - A `leads` row (source, campaign code, first message now, `open`) and an
 *   order in «Новая заявка» linked to it, with the task as its title. The code
 *   ties the lead to its campaign (C-01, `campaigns.code`), closed or not; when
 *   the form left the source at "other", the campaign's channel gives it.
 * - The journal names the order, the city, the source and the campaign code;
 *   the client's name, phone and task text stay out of it (they are personal
 *   data and stay in their own rows).
 * - The lead's funnel steps (`dialog_started`, `lead_qualified`, a referral's
 *   `referral_lead`; B-34, `src/server/metrics/events.ts`), in a savepoint.
 * Not here: the Telegram "new lead" message (notification rules, B-32).
 */
import { and, eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { leadSources, type LeadSource } from "@/demo/leads";
import { sourceOfCampaign } from "@/features/marketing/campaign-logic";
import { parseLeadDraft, type LeadDraft, type LeadDraftErrors } from "@/features/orders/new-lead";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { recordLeadSteps } from "@/server/metrics/events";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { orderNumber } from "@/server/repositories/db/shared";

export type LeadIntakeErrorCode = "FORBIDDEN" | "INVALID" | "CLIENT_ERASED";

/** The lead cannot be saved as asked; nothing was written. */
export class LeadIntakeError extends Error {
  readonly code: LeadIntakeErrorCode;
  readonly errors: LeadDraftErrors;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: LeadIntakeErrorCode, message: string, errors: LeadDraftErrors = {}) {
    super(message);
    this.name = "LeadIntakeError";
    this.code = code;
    this.errors = errors;
  }
}

export interface SavedLead {
  orderId: string;
  /** «#0153». */
  orderNumber: string;
  leadId: string;
  clientId: string;
  /** False when the phone belonged to a known client. */
  isNewClient: boolean;
  /** The known client gained consent to mailings with this lead. */
  consentAdded: boolean;
  /** For the owner's Telegram message (B-31b): no name or phone. */
  cityName: string;
  source: LeadSource;
  campaignCode: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Saves the lead inside the caller's `withAudit` transaction. */
export async function intakeLead(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  draft: LeadDraft,
  now: Date = new Date(),
): Promise<SavedLead> {
  if (!UUID.test(actorId)) throw new LeadIntakeError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || (actor.role !== "owner" && actor.role !== "manager"))
    throw new LeadIntakeError("FORBIDDEN", "Only an active owner or manager takes leads");
  await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actorId }));

  const parsed = parseLeadDraft(draft);
  if (!parsed.ok) throw new LeadIntakeError("INVALID", "The form does not parse", parsed.errors);
  const lead = parsed.value;
  // An unknown code is kept as typed: its campaign may be entered later.
  const [campaign] = lead.campaignCode
    ? await tx
        .select({ id: schema.campaigns.id, channel: schema.campaigns.channel })
        .from(schema.campaigns)
        .where(eq(schema.campaigns.code, lead.campaignCode))
    : [];
  if (campaign && lead.source === "other") lead.source = sourceOfCampaign(campaign.channel);

  const [city] = await tx
    .select({ id: schema.cities.id, name: schema.cities.name })
    .from(schema.cities)
    .where(eq(schema.cities.slug, lead.citySlug));
  if (!city) throw new LeadIntakeError("INVALID", "Unknown city", { cityId: "invalid" });

  const consent = lead.consent
    ? { marketingConsent: true, consentAt: now, consentSource: "leadForm" as const }
    : { marketingConsent: false, consentAt: null, consentSource: null };
  const newClient = () =>
    tx
      .insert(schema.clients)
      .values({
        name: lead.name,
        phoneE164: lead.phoneE164,
        cityId: city.id,
        district: lead.district,
        source: lead.source,
        campaignCode: lead.campaignCode,
        channel: lead.source === "partner" ? "B2B" : "B2C",
        ...consent,
      })
      .onConflictDoNothing({ target: schema.clients.phoneE164 })
      .returning({ id: schema.clients.id });
  const clientOfPhone = () =>
    tx
      .select({
        id: schema.clients.id,
        deletedAt: schema.clients.deletedAt,
        marketingConsent: schema.clients.marketingConsent,
      })
      .from(schema.clients)
      .where(eq(schema.clients.phoneE164, lead.phoneE164))
      .for("update");
  let created: Awaited<ReturnType<typeof newClient>>[number] | undefined;
  let known: Awaited<ReturnType<typeof clientOfPhone>>[number] | undefined;
  // Once is enough, unless the phone's client got another number while this waited for its row
  // (C-29): then the number is free, or has a new holder, and it is tried again.
  for (let attempt = 0; !created && !known && attempt < 4; attempt++) {
    [created] = await newClient();
    if (!created) [known] = await clientOfPhone();
  }

  let clientId: string;
  let consentAdded = false;
  if (created) {
    clientId = created.id;
    audit.record({
      section: "orders",
      action: "create",
      entityType: "client",
      entityId: clientId,
      summaryRu: `Новый клиент из заявки: ${city.name}, ${leadSources[lead.source].ru}`,
      diff: {
        after: {
          cityId: city.id,
          source: lead.source,
          campaignCode: lead.campaignCode,
          marketingConsent: lead.consent,
        },
      },
    });
  } else {
    if (!known) throw new Error("The client's phone is taken but the row cannot be read");
    if (known.deletedAt !== null)
      throw new LeadIntakeError("CLIENT_ERASED", "This phone belongs to an erased client", {
        phone: "invalid",
      });
    clientId = known.id;
    if (lead.consent && !known.marketingConsent) {
      await tx
        .update(schema.clients)
        .set({ ...consent, updatedAt: now })
        .where(and(eq(schema.clients.id, clientId), eq(schema.clients.marketingConsent, false)));
      consentAdded = true;
      audit.record({
        section: "orders",
        action: "update",
        entityType: "client",
        entityId: clientId,
        summaryRu: "Клиент дал согласие на рассылки (форма заявки)",
        diff: {
          before: { marketingConsent: false },
          after: { marketingConsent: true, consentSource: "leadForm", consentAt: now.toISOString() },
        },
      });
    }
  }

  const [leadRow] = await tx
    .insert(schema.leads)
    .values({
      clientId,
      source: lead.source,
      campaignCode: lead.campaignCode,
      firstMessageAt: now,
      status: "open",
    })
    .returning({ id: schema.leads.id });
  const sourceRu = `${leadSources[lead.source].ru}${lead.campaignCode ? ` · ${lead.campaignCode}` : ""}`;
  audit.record({
    section: "orders",
    action: "create",
    entityType: "lead",
    entityId: leadRow.id,
    summaryRu: `Заявка: ${sourceRu}`,
    diff: {
      after: {
        clientId,
        source: lead.source,
        campaignCode: lead.campaignCode,
        campaignId: campaign?.id ?? null,
        status: "open",
      },
    },
  });

  const [order] = await tx
    .insert(schema.orders)
    .values({
      clientId,
      leadId: leadRow.id,
      cityId: city.id,
      status: "new_lead",
      title: lead.task,
      createdBy: actorId,
    })
    .returning({ id: schema.orders.id, number: schema.orders.number });
  const label = orderNumber(order.number);
  audit.record({
    section: "orders",
    action: "create",
    entityType: "order",
    entityId: order.id,
    summaryRu: `Новый заказ ${label} из заявки (${sourceRu}), ${city.name}${created ? "" : ", клиент уже был в базе"}`,
    diff: { after: { status: "new_lead", leadId: leadRow.id, clientId, cityId: city.id } },
  });
  await recordLeadSteps(tx, leadRow.id);

  return {
    orderId: order.id,
    orderNumber: label,
    leadId: leadRow.id,
    clientId,
    isNewClient: Boolean(created),
    consentAdded,
    cityName: city.name,
    source: lead.source,
    campaignCode: lead.campaignCode,
  };
}
