/**
 * Loads the Phase A demo set into an empty database (B-04): cities, users and
 * the role matrix, partners, ad campaigns (C-01) with a week of spend (C-04),
 * clients, leads, the price list and price steps,
 * orders, quotes, installers on orders and jobs (B-04); Pix charges and
 * payments of the paid and waiting orders, pay models, payouts and the ledger
 * (B-05a); the sprint with its OKRs and the week's tasks, service cases, the
 * review of #0131, message templates, the REVISAO mailing and quote
 * follow-ups, stock with its opening counts, and tools (B-05b); the quote
 * settings, and the saved draft priced by the quote engine (B-15). Everything comes from
 * `src/demo/` so the database and the prototype tell the same story; only what
 * the demo never needed is filled in here (full invented phone numbers, lead
 * sources by order, lead and quote dates). All people, phones and addresses
 * are invented (LGPD). Last, the funnel events those rows show (B-34,
 * `syncFunnelEvents`), as the job `metric_events_sync` would write them.
 *
 * It writes rows directly, not through the services, and writes no journal
 * entries: it is demo data, not activity. Run with `npm run db:seed`
 * (scripts/seed.mts), which wraps it in one transaction.
 *
 * Known differences left to B-06 (docs/plans/phase-b.md §6.3): the jobs of the
 * week belong to 11 orders that are not on the Orders board, so the database
 * has 28 orders where the board shows 17.
 */
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { serviceCases } from "@/demo/cases";
import { cities as demoCities, company, people } from "@/demo/company";
import { stages as demoStages } from "@/demo/company-settings";
import { clientRecords } from "@/demo/clients";
import { scheduledJobs, type JobStatus } from "@/demo/jobs";
import { clients as demoClients, orders as demoOrders } from "@/demo/orders";
import { clientProfiles } from "@/demo/orders-board";
import {
  ledgerEntries as demoLedger,
  openingCashCents,
  payModels as demoPayModels,
  payouts as demoPayouts,
} from "@/demo/finance";
import { objectives as demoObjectives } from "@/demo/goals";
import { weekTasks } from "@/demo/goals-week";
import { followUps as demoFollowUps, followUpText } from "@/demo/leads";
import { adSpendDays } from "@/demo/ad-spend";
import { campaigns as demoCampaigns } from "@/demo/marketing";
import { syncFunnelEvents } from "@/server/metrics/events";
import { mailingLog, mailingTemplates } from "@/demo/mailing";
import { clientPartner, partners as demoPartners } from "@/demo/partners";
import { demoPoints } from "@/demo/places";
import { priceTestStart, quoteStepByOrder, seedRefusalReasons } from "@/demo/price-test";
import { priceSteps as demoStepMultipliers, services as demoServices, pricingSettings } from "@/demo/pricing";
import { quotes as demoQuotes, travelByCity } from "@/demo/quotes";
import { inventoryItems as demoInventory, toolRecords } from "@/demo/stock";
import type { CityId, KeyResult, OrderStatus } from "@/demo/types";
import { demoUsers } from "@/demo/users";
import { cityNamePt } from "@/lib/city-names";
import { campaignChannelOf } from "@/features/marketing/campaign-logic";
import { rolePermissionRows } from "@/lib/permissions";
import { computeQuote } from "@/lib/quote-engine";
import { QUOTE_RULES_KEY, TRAVEL_KEY } from "@/server/quotes/rules";
import { OPENING_CASH_KEY } from "@/server/repositories/db/finance-settings";
import {
  ACTIVE_PARTNERS_METRIC,
  AVERAGE_TICKET_METRIC,
  FIVE_STAR_REVIEWS_METRIC,
  LEAD_TO_AGREED_QUOTE_METRIC,
  PAID_ORDERS_METRIC,
} from "@/server/goals/metric-keys";
import * as schema from "../schema";

export type SeedDb = Pick<NodePgDatabase<typeof schema>, "insert" | "select" | "execute">;

type LeadSourceKey = (typeof schema.leadSource.enumValues)[number];
type DbOrderStatus = (typeof schema.orderStatus.enumValues)[number];

/** São Paulo has no daylight saving time since 2019: local time is UTC−3. */
const local = (date: string, time = "12:00") => new Date(`${date}T${time}:00-03:00`);
const addDays = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);
const orderNo = (number: string) => Number(number.replace("#", ""));

/** A masked demo phone "+55 47 9····-4410" as an invented full number: +5547900004410. */
export function demoPhone(masked: string): string {
  return `+${masked.replace(/·/g, "0").replace(/\D/g, "")}`;
}

/**
 * Where each order's lead came from (the card's source line in Phase A is
 * free text). Orders of the week's jobs that are not on the board get
 * invented sources.
 */
const leadByOrder: Readonly<Record<string, { source: LeadSourceKey; campaign?: string; on: string }>> = {
  "#0150": { source: "ig_ads", campaign: "IG03", on: "2026-12-07" },
  "#0151": { source: "google_maps", on: "2026-12-07" },
  "#0152": { source: "partner", on: "2026-12-06" },
  "#0142": { source: "ig_ads", campaign: "IG03", on: "2026-12-05" },
  "#0143": { source: "referral", on: "2026-12-02" },
  "#0144": { source: "partner", on: "2026-12-03" },
  "#0145": { source: "ig_ads", on: "2026-12-01" },
  "#0146": { source: "google_maps", on: "2026-12-02" },
  "#0131": { source: "referral", on: "2026-11-30" },
  "#0125": { source: "ig_ads", on: "2026-11-24" },
  "#0126": { source: "google_maps", on: "2026-11-25" },
  "#0127": { source: "referral", on: "2026-11-26" },
  "#0128": { source: "ig_ads", on: "2026-11-27" },
  "#0129": { source: "google_maps", on: "2026-11-29" },
  "#0130": { source: "partner", on: "2026-11-30" },
  "#0138": { source: "ig_ads", on: "2026-11-28" },
  "#0139": { source: "referral", on: "2026-11-29" },
  "#0132": { source: "ig_ads", campaign: "IG02", on: "2026-11-27" },
  "#0133": { source: "google_ads", campaign: "GA01", on: "2026-11-28" },
  "#0134": { source: "google_maps", on: "2026-11-28" },
  "#0135": { source: "referral", on: "2026-11-29" },
  "#0136": { source: "ig_ads", campaign: "IG03", on: "2026-11-30" },
  "#0137": { source: "site", on: "2026-11-30" },
  "#0140": { source: "google_maps", on: "2026-12-01" },
  "#0141": { source: "ig_ads", campaign: "IG03", on: "2026-12-01" },
  "#0147": { source: "ig_ads", on: "2026-11-25" },
  "#0148": { source: "google_maps", on: "2026-11-26" },
  "#0149": { source: "referral", on: "2026-11-26" },
};

/** Quotes on the board sent on known days (follow-ups in src/demo/leads.ts). */
const quoteSentOn: Readonly<Record<string, string>> = { "#0142": "2026-12-06", "#0143": "2026-12-03" };

const stepNames: Record<(typeof schema.priceStepCode.enumValues)[number], string> = {
  base: "Base",
  plus20: "+20%",
  plus40: "+40%",
  plus60: "+60%",
  b2b: "B2B",
};

const jobOrderStatus: Record<JobStatus, DbOrderStatus> = {
  scheduled: "job_scheduled",
  in_progress: "job_scheduled",
  awaiting_pix: "awaiting_payment",
  paid: "paid",
};

/** Statuses after the client agreed to the quote. */
const agreed: readonly OrderStatus[] = ["job_scheduled", "paid"];

function placeColumns(place: string): { condo: string | null; address: string | null } {
  return /^(Ed|Res)\. /.test(place) ? { condo: place, address: null } : { condo: null, address: place };
}

/** The invented point of the visit's client (MAP-2), or none. */
const pointColumns = (orderNumber: string) => ({
  placeLat: demoPoints[orderNumber]?.lat ?? null,
  placeLng: demoPoints[orderNumber]?.lng ?? null,
});

/** Bank ISPB of Banco Inter, the first 8 digits after `E` of an invented demo EndToEndId. */
const interIspb = "00416968";

/** Demo txid: 26 letters and digits, one per order (the real rule comes with B-23). */
const demoTxid = (number: string) => `CPDEMO${number.replace("#", "").padStart(20, "0")}`;

/** Demo EndToEndId: E + ISPB + yyyyMMddHHmm (UTC) + 11 letters or digits. */
function demoE2eId(number: string, at: Date): string {
  const stamp = at.toISOString().replace(/\D/g, "").slice(0, 12);
  return `E${interIspb}${stamp}DEMO${number.replace("#", "").padStart(7, "0")}`;
}

/** KR values as stored: a percent in basis points (31% → 3100), everything else as it is. */
const krValue = (unit: KeyResult["unit"], value: number) => (unit === "percent" ? value * 100 : value);

/** OKR score 0–1 as basis points of 1.0. */
const scoreBp = (score: number) => Math.round(score * 10_000);

/** wa.me link with the prefilled text, as the app prepares it (B-17, B-35). */
const waLink = (phoneE164: string, text: string) =>
  `https://wa.me/${phoneE164.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;

/** Template variables in order of appearance: "{nome} … {promo}" → ["nome", "promo"]. */
const templateVariables = (body: string) => [...new Set([...body.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];

/** «Beatriz» → «Bea***»: payers are stored masked (BACKEND §8.1). */
const maskName = (name: string) => `${name.slice(0, 3)}***`;

export interface SeedCounts {
  cities: number;
  users: number;
  partners: number;
  campaigns: number;
  adSpendDays: number;
  clients: number;
  leads: number;
  services: number;
  priceSteps: number;
  settings: number;
  orders: number;
  quotes: number;
  quoteItems: number;
  orderInstallers: number;
  jobs: number;
  pixCharges: number;
  payments: number;
  payModels: number;
  payouts: number;
  ledgerEntries: number;
  objectives: number;
  keyResults: number;
  tasks: number;
  cases: number;
  reviews: number;
  messageTemplates: number;
  messageQueue: number;
  followUps: number;
  inventoryItems: number;
  stockMovements: number;
  tools: number;
  toolAssignments: number;
  /** Funnel steps the seeded leads and orders show (B-34), as `metric_events_sync` writes them. */
  metricEvents: number;
}

/** Inserts the demo set. The caller runs it in a transaction on an empty database. */
export async function seedDemo(db: SeedDb): Promise<SeedCounts> {
  const existing = await db.select({ id: schema.cities.id }).from(schema.cities).limit(1);
  if (existing.length > 0)
    throw new Error("The database already has data: the demo seed only loads into an empty one.");

  // Cities. The two active cities opened with the sprint.
  const cityRows = await db
    .insert(schema.cities)
    .values(
      demoCities.map((c) => ({
        code: c.code,
        slug: c.id,
        name: cityNamePt[c.id],
        launched: c.status === "active",
        launchedAt: c.status === "active" ? local("2026-11-26", "00:00") : null,
      })),
    )
    .returning();
  const cityId = (slug: CityId) => cityRows.find((c) => c.slug === slug)!.id;

  // Users and the role matrix.
  const userRows = await db
    .insert(schema.users)
    .values(
      demoUsers.map((u) => ({
        name: u.name.ru,
        email: u.email,
        role: u.role,
        contractorWork: [...(people.find((p) => p.id === u.id)?.work ?? [])],
        position: u.position.ru,
        status: u.status,
        locale: u.locale,
        totpEnabled: u.totpEnabled,
        lastLoginAt: u.lastLoginAt ? new Date(u.lastLoginAt) : null,
      })),
    )
    .returning();
  const userId = (demoId: string) => userRows[demoUsers.findIndex((u) => u.id === demoId)].id;
  const ownerId = userId("owner");
  // Migration 0011 already holds the default matrix; the seed only makes sure every row is there.
  await db.insert(schema.rolePermissions).values(rolePermissionRows()).onConflictDoNothing();

  // Partners.
  const partnerRows = await db
    .insert(schema.partners)
    .values(
      demoPartners.map((p) => ({
        name: p.name,
        type: p.type,
        status: p.status,
        cityId: p.cityId ? cityId(p.cityId) : null,
        contactName: p.contactName,
        phoneE164: demoPhone(p.phoneMasked),
        commissionBp: p.contract?.commissionBp ?? 0,
        b2bPrices: p.contract?.b2bPrices ?? false,
        contractSince: p.contract?.since ?? null,
        notes: p.note.ru,
      })),
    )
    .returning();
  const partnerId = (demoId: string) => partnerRows[demoPartners.findIndex((p) => p.id === demoId)].id;

  // Ad campaigns (C-01); their codes are the ones the leads below carry.
  const campaignRows = await db
    .insert(schema.campaigns)
    .values(
      demoCampaigns.map((c) => ({
        code: c.code,
        name: c.name,
        channel: campaignChannelOf(c.channel),
        cityId: cityId(c.cityId),
        contractorId: userId(c.contractorId),
        active: c.status === "active",
        closedAt: c.status === "active" ? null : local("2026-12-06", "18:00"),
        createdBy: ownerId,
      })),
    )
    .returning();
  const spendRows = await db
    .insert(schema.adSpendDaily)
    .values(
      adSpendDays.map(({ code, ...day }) => ({
        ...day,
        campaignId: campaignRows.find((c) => c.code === code)!.id,
        source: "manual" as const,
        updatedBy: ownerId,
        createdAt: local("2026-12-06", "20:00"),
        updatedAt: local("2026-12-06", "20:00"),
      })),
    )
    .returning({ id: schema.adSpendDaily.id });

  // Clients: those of the board, then those of the week's jobs that are not on it.
  const firstOrderOf = (clientId: string) => demoOrders.find((o) => o.clientId === clientId)!.number;
  const boardClients = demoClients.map((c) => {
    const record = clientRecords[c.id];
    const profile = clientProfiles[c.id];
    const lead = leadByOrder[firstOrderOf(c.id)];
    return {
      key: c.id,
      row: {
        name: c.firstName,
        phoneE164: demoPhone(c.phoneMasked),
        cityId: cityId(c.cityId),
        district: c.district ?? null,
        ...(profile?.address ? placeColumns(profile.address) : { condo: null, address: null }),
        ...pointColumns(firstOrderOf(c.id)),
        accessStatus: profile?.accessStatus ?? null,
        source: lead.source,
        campaignCode: lead.campaign ?? null,
        channel: c.channel,
        partnerId: clientPartner[c.id] ? partnerId(clientPartner[c.id]) : null,
        tags: [...(record?.tags ?? [])],
        // Only day and month are known; the year is invented.
        birthDate: record?.birthday ? `1990-${record.birthday}` : null,
        marketingConsent: record?.consentSince != null,
        consentAt: record?.consentSince ? local(record.consentSince) : null,
        consentSource: record?.consentSince ? (record.consentSource ?? null) : null,
        notes: profile?.note?.ru ?? null,
      },
    };
  });
  const boardNumbers = new Set(demoOrders.map((o) => o.number));
  const offBoardJobs = scheduledJobs.filter((j) => !boardNumbers.has(j.orderNumber));
  const jobClients = offBoardJobs.map((j, i) => ({
    key: `job-${j.orderNumber}`,
    row: {
      name: j.clientFirstName,
      phoneE164: `+554790000${String(6101 + i)}`,
      cityId: cityId(j.cityId),
      district: j.district,
      ...placeColumns(j.place),
      ...pointColumns(j.orderNumber),
      accessStatus: j.accessStatus,
      source: leadByOrder[j.orderNumber].source,
      campaignCode: leadByOrder[j.orderNumber].campaign ?? null,
      channel: "B2C" as const,
      partnerId: null,
      tags: [],
      birthDate: null,
      marketingConsent: false,
      consentAt: null,
      consentSource: null,
      notes: null,
    },
  }));
  const clientInput = [...boardClients, ...jobClients];
  const clientRows = await db
    .insert(schema.clients)
    .values(clientInput.map((c) => c.row))
    .returning();
  const clientId = (key: string) => clientRows[clientInput.findIndex((c) => c.key === key)].id;

  // Price list and price steps (the test started on 26/11).
  const serviceRows = await db
    .insert(schema.services)
    .values(
      demoServices.map((s) => ({
        code: s.id,
        nameRu: s.name.ru,
        namePt: s.name["pt-BR"],
        ptPhrase: s.ptPhrase,
        unit: s.perSquareMeter ? ("square_meter" as const) : ("piece" as const),
        work: s.washing ? ("washing" as const) : ("installation" as const),
        basePriceCents: s.basePriceCents,
        b2bPriceCents: s.b2bPriceCents,
        consumablesEstCents: s.consumablesCents,
        upsell: s.upsell ?? false,
        combo: s.combo ?? false,
      })),
    )
    .returning();
  const steps = { ...demoStepMultipliers, b2b: 10_000 };
  const stepRows = await db
    .insert(schema.priceSteps)
    .values(
      schema.priceStepCode.enumValues.map((code) => ({
        code,
        name: stepNames[code],
        multiplierBp: steps[code],
        activeFrom: local(priceTestStart, "00:00"),
      })),
    )
    .returning();
  const stepId = (code: string) => stepRows.find((s) => s.code === code)!.id;

  // Quote settings of Settings → Компания (B-15 reads them; Phase A kept them on the device).
  const settingRows = await db
    .insert(schema.settings)
    .values([
      {
        key: QUOTE_RULES_KEY,
        value: {
          targetTicketCents: pricingSettings.targetTicketCents,
          highCeilingBp: pricingSettings.highCeilingBp,
          porcelainPerPointCents: pricingSettings.porcelainPerPointCents,
          urgentBp: pricingSettings.urgentBp,
          validityDays: pricingSettings.validityDays,
        },
        effectiveFrom: local(priceTestStart, "00:00"),
        createdBy: ownerId,
      },
      {
        key: TRAVEL_KEY,
        value: Object.fromEntries(
          Object.entries(travelByCity).map(([city, t]) => [
            city,
            { feeCents: t!.feeCents, costCents: t!.costCents },
          ]),
        ),
        effectiveFrom: local(priceTestStart, "00:00"),
        createdBy: ownerId,
      },
      {
        // Cash on the sprint's first morning (Finance → summary).
        key: OPENING_CASH_KEY,
        value: { cents: openingCashCents, on: company.sprint.startDate },
        effectiveFrom: local(company.sprint.startDate, "00:00"),
        createdBy: ownerId,
      },
    ])
    .returning();

  // Orders, each with the lead it came from.
  const jobByOrder = new Map(scheduledJobs.map((j) => [j.orderNumber, j]));
  const orderInput = [
    ...demoOrders.map((o) => {
      const job = jobByOrder.get(o.number);
      return {
        number: o.number,
        clientKey: o.clientId,
        cityId: cityId(o.cityId),
        status: o.status as DbOrderStatus,
        title: o.title.ru,
        scheduledAt: job
          ? local(job.date, job.time)
          : o.number === "#0144"
            ? local("2026-12-09", "10:00")
            : null,
        finalAmountCents: agreed.includes(o.status) ? o.amountCents : null,
        paidAt: o.paidAt ? local(o.paidAt) : null,
        reviewStatus: o.number === "#0131" ? ("received" as const) : ("not_yet" as const),
        lostReason: seedRefusalReasons[o.number] ?? null,
      };
    }),
    ...offBoardJobs.map((j) => ({
      number: j.orderNumber,
      clientKey: `job-${j.orderNumber}`,
      cityId: cityId(j.cityId),
      status: jobOrderStatus[j.status],
      title: j.title.ru,
      scheduledAt: local(j.date, j.time),
      finalAmountCents: j.amountCents,
      paidAt: j.paidAt ? local(j.date, j.paidAt) : null,
      reviewStatus: j.review === "sent" ? ("sent" as const) : ("not_yet" as const),
      lostReason: null,
    })),
  ];
  const leadRows = await db
    .insert(schema.leads)
    .values(
      orderInput.map((o) => {
        const lead = leadByOrder[o.number];
        return {
          clientId: clientId(o.clientKey),
          source: lead.source,
          campaignCode: lead.campaign ?? null,
          firstMessageAt: local(lead.on, "10:00"),
          status:
            o.status === "new_lead"
              ? ("open" as const)
              : o.status === "lost"
                ? ("lost" as const)
                : ("converted" as const),
        };
      }),
    )
    .returning();
  const orderRows = await db
    .insert(schema.orders)
    .values(
      orderInput.map((o, i) => ({
        number: orderNo(o.number),
        clientId: clientId(o.clientKey),
        leadId: leadRows[i].id,
        cityId: o.cityId,
        status: o.status,
        title: o.title,
        scheduledAt: o.scheduledAt,
        finalAmountCents: o.finalAmountCents,
        paymentMethod: o.paidAt ? ("pix" as const) : null,
        paidAt: o.paidAt,
        reviewStatus: o.reviewStatus,
        lostReason: o.lostReason,
        createdBy: ownerId,
        createdAt: local(leadByOrder[o.number].on, "10:30"),
      })),
    )
    .returning();
  // New orders continue after the highest demo number.
  await db.execute(
    sql`select setval(pg_get_serial_sequence('orders', 'number'), (select max(number) from orders))`,
  );
  const orderId = (number: string) => orderRows.find((o) => o.number === orderNo(number))!.id;

  // Quotes of the price test (one per sent quote), then the saved draft of #0151.
  const quoteValues = demoOrders
    .filter((o) => o.amountCents !== null && quoteStepByOrder[o.number])
    .map((o) => {
      const total = o.amountCents!;
      const sentAt = local(
        quoteSentOn[o.number] ?? addDays(local(leadByOrder[o.number].on), 1).toISOString().slice(0, 10),
        "10:00",
      );
      const refused = o.status === "lost";
      const accepted = agreed.includes(o.status);
      return {
        orderId: orderId(o.number),
        priceStepId: stepId(quoteStepByOrder[o.number]),
        subtotalCents: total,
        totalCents: total,
        targetOk: total >= pricingSettings.targetTicketCents,
        sentAt,
        validUntil: addDays(sentAt, pricingSettings.validityDays),
        response: refused ? ("refused" as const) : accepted ? ("accepted" as const) : null,
        respondedAt: refused || accepted ? addDays(sentAt, 1) : null,
        refusalReason: refused ? seedRefusalReasons[o.number] : null,
        createdBy: ownerId,
      };
    });
  const sentQuotes = await db.insert(schema.quotes).values(quoteValues).returning();

  // The saved draft is priced by the quote engine, as the server prices every quote (B-15).
  const priceList = serviceRows.map((s) => ({
    ...s,
    id: s.code,
    rowId: s.id,
    washing: s.work === "washing",
  }));
  let quoteItems = 0;
  for (const draft of demoQuotes) {
    const client = clientInput.find(
      (c) => c.key === orderInput.find((o) => o.number === draft.orderNumber)!.clientKey,
    )!;
    const priced = computeQuote(
      {
        channel: client.row.channel ?? "B2C",
        step: { code: draft.priceStep, multiplierBp: steps[draft.priceStep] },
        items: draft.items,
        modifiers: draft.modifiers,
        travelFeeCents: draft.travel.feeCents,
      },
      priceList,
      pricingSettings,
    );
    const lines = priced.lines.map((l, position) => ({
      position,
      serviceId: l.service.rowId,
      qty: l.item.qty,
      unitPriceCents: l.unitPriceCents,
      item: l.item,
    }));
    const [quote] = await db
      .insert(schema.quotes)
      .values({
        orderId: orderId(draft.orderNumber),
        priceStepId: stepId(draft.priceStep),
        modifiers: draft.modifiers,
        subtotalCents: priced.itemsSubtotalCents,
        modifiersCents: priced.modifiersCents,
        minimumTopUpCents: priced.minimumTopUpCents,
        travelFeeCents: priced.travelFeeCents,
        totalCents: priced.totalCents,
        targetOk: priced.targetOk,
        createdBy: ownerId,
      })
      .returning();
    await db.insert(schema.quoteItems).values(
      lines.map((l) => ({
        quoteId: quote.id,
        position: l.position,
        serviceId: l.serviceId,
        qty: l.qty,
        unitPriceCents: l.unitPriceCents,
        note: l.item.note?.["pt-BR"] ?? null,
        ptPhrase: l.item.ptPhrase ?? null,
      })),
    );
    quoteItems += lines.length;
  }

  // The one installer does every job of the week and the sprint's paid orders.
  const installedOrders = orderInput.filter((o) => jobByOrder.has(o.number) || o.status === "paid");
  await db
    .insert(schema.orderInstallers)
    .values(installedOrders.map((o) => ({ orderId: orderId(o.number), userId: userId("installer-1") })));

  await db.insert(schema.jobs).values(
    scheduledJobs.map((j) => ({
      orderId: orderId(j.orderNumber),
      installerId: userId(j.installerId),
      scheduledAt: local(j.date, j.time),
      plannedMinutes: j.plannedMinutes,
      startedAt: j.startedAt ? local(j.date, j.startedAt) : null,
      finishedAt: j.finishedAt ? local(j.date, j.finishedAt) : null,
      checklist: [...j.checklistDone],
      photosBefore: j.photos.before,
      photosAfter: j.photos.after,
    })),
  );

  // Money (B-05a): a paid Pix for every paid order, an open charge for every order that waits for one.
  const jobFinish = (number: string) => {
    const job = jobByOrder.get(number);
    return job?.finishedAt ? local(job.date, job.finishedAt) : null;
  };
  const billed = orderInput.filter((o) => o.status === "paid" || o.status === "awaiting_payment");
  const chargeRows = await db
    .insert(schema.pixCharges)
    .values(
      billed.map((o) => {
        const paidAt = o.paidAt;
        // Created at Finish; board orders without a job of the week: 15 minutes before the Pix.
        const createdAt =
          jobFinish(o.number) ?? (paidAt ? new Date(paidAt.getTime() - 15 * 60_000) : o.scheduledAt!);
        return {
          orderId: orderId(o.number),
          txid: demoTxid(o.number),
          amountCents: o.finalAmountCents!,
          createdAt,
          expiresAt: addDays(createdAt, 1),
          status: o.status === "paid" ? ("paid" as const) : ("active" as const),
          qrPayload: `00020126demo${demoTxid(o.number)}`,
          provider: "mock" as const,
          paidAt: o.status === "paid" ? paidAt : null,
        };
      }),
    )
    .returning();
  const paidOrders = billed.filter((o) => o.status === "paid");
  const paymentRows = await db
    .insert(schema.payments)
    .values(
      paidOrders.map((o) => {
        const charge = chargeRows.find((c) => c.orderId === orderId(o.number))!;
        return {
          orderId: charge.orderId,
          pixChargeId: charge.id,
          method: "pix" as const,
          amountCents: charge.amountCents,
          status: "confirmed" as const,
          txid: charge.txid,
          e2eId: demoE2eId(o.number, o.paidAt!),
          paidAt: o.paidAt!,
          payerNameMasked: maskName(clientRows[clientInput.findIndex((c) => c.key === o.clientKey)].name),
        };
      }),
    )
    .returning();
  const paymentOf = (orderUuid: string) => paymentRows.find((p) => p.orderId === orderUuid);

  const payModelRows = await db
    .insert(schema.payModels)
    .values(
      demoPayModels.map((m) => ({
        userId: userId(m.personId),
        type: m.type,
        params: { share_bp: pricingSettings.installerShareBp },
        effectiveFrom: m.effectiveFrom,
        createdBy: ownerId,
      })),
    )
    .returning();
  const payoutRows = await db
    .insert(schema.payouts)
    .values(
      demoPayouts.map((p) => ({
        userId: userId(p.personId),
        periodStart: p.period.from,
        periodEnd: p.period.to,
        dueOn: p.dueDate,
        amountCents: p.accruedCents,
        status: p.status,
        paidAt: p.paidOn ? local(p.paidOn) : null,
        method: p.method === "boleto" ? null : (p.method ?? null),
      })),
    )
    .returning();

  // The ledger of Finance. Income from a seeded payment links to it (once per payment).
  const linked = new Set<string>();
  const ledgerRows = await db
    .insert(schema.ledgerEntries)
    .values(
      demoLedger.map((e) => {
        const order = e.orderNumber ? orderId(e.orderNumber) : null;
        const payment = e.type === "income" && order ? paymentOf(order) : undefined;
        const paymentId =
          payment && payment.amountCents === e.amountCents && !linked.has(payment.id) ? payment.id : null;
        if (paymentId) linked.add(paymentId);
        return {
          type: e.type,
          category: e.category,
          amountCents: e.amountCents,
          date: e.date,
          method: e.method === "boleto" ? null : e.method,
          description: e.description.ru,
          orderId: order,
          paymentId,
          cityId: e.cityId ? cityId(e.cityId) : null,
          personId: e.personId ? userId(e.personId) : null,
          createdBy: ownerId,
        };
      }),
    )
    .returning();

  // Goals (B-05b): sprint 1 with its four objectives, their KRs and the week's tasks.
  const sprintStart = company.sprint.startDate;
  const [sprint] = await db
    .insert(schema.sprints)
    .values({
      name: `Sprint ${company.sprint.number}`,
      startsOn: sprintStart,
      endsOn: addDays(local(sprintStart), company.sprint.length - 1)
        .toISOString()
        .slice(0, 10),
      omtmMetricKey: LEAD_TO_AGREED_QUOTE_METRIC,
    })
    .returning();
  // Stages of the city map (Settings → Компания): the first runs this sprint's OKR set.
  const stageRows = await db
    .insert(schema.stages)
    .values(
      demoStages.map((stage) => ({
        name: `Stage ${stage.number}`,
        okrSetId: stage.status === "launched" ? sprint.id : null,
        launchRule: { rule: stage.ruleKey },
      })),
    )
    .returning();
  await db
    .insert(schema.stageCities)
    .values(
      demoStages.flatMap((stage, i) =>
        stage.cityIds.map((slug) => ({ stageId: stageRows[i].id, cityId: cityId(slug) })),
      ),
    );
  const objectiveRows = await db
    .insert(schema.objectives)
    .values(
      demoObjectives.map((o, i) => ({
        sprintId: sprint.id,
        position: i + 1,
        areaRu: o.area.ru,
        areaPt: o.area["pt-BR"],
        titleRu: o.title.ru,
        titlePt: o.title["pt-BR"],
        scoreBp: scoreBp(o.score),
        createdBy: ownerId,
      })),
    )
    .returning();
  const krInput = demoObjectives.flatMap((o, i) =>
    o.keyResults.map((kr, position) => ({ key: kr.id, objectiveId: objectiveRows[i].id, position, kr })),
  );
  const krRows = await db
    .insert(schema.keyResults)
    .values(
      krInput.map(({ objectiveId, position, kr }) => ({
        objectiveId,
        position: position + 1,
        labelRu: kr.label.ru,
        labelPt: kr.label["pt-BR"],
        unit: kr.unit,
        targetValue: krValue(kr.unit, kr.target),
        currentValue: krValue(kr.unit, kr.current),
        // KR5 «Партнёры» is the count of active partners (the Partners screen shows its target);
        // KR3 «Обращение → смета» is the sprint's OMTM (the funnel line goes under its objective);
        // KR1 and KR2 give the Orders KPI targets; KR4 «Отзывы 5★» counts the 5★ reviews (B-28).
        metricBinding:
          (
            {
              kr1: PAID_ORDERS_METRIC,
              kr2: AVERAGE_TICKET_METRIC,
              kr3: LEAD_TO_AGREED_QUOTE_METRIC,
              kr4: FIVE_STAR_REVIEWS_METRIC,
              kr5: ACTIVE_PARTNERS_METRIC,
            } as Record<string, string>
          )[kr.id] ?? null,
      })),
    )
    .returning();
  const krId = (key: string) => krRows[krInput.findIndex((k) => k.key === key)].id;
  const taskRows = await db
    .insert(schema.tasks)
    .values(
      weekTasks.map((task) => ({
        assigneeId: userId(task.assigneeId),
        krId: krId(task.krId),
        titleRu: task.title.ru,
        titlePt: task.title["pt-BR"],
        status: task.status,
        source: task.source === "planner" ? ("planner_draft" as const) : ("manual" as const),
        doneAt: task.status === "done" ? local("2026-12-07", "11:00") : null,
        createdBy: ownerId,
      })),
    )
    .returning();

  // Service: the two cases of Orders → Кейсы, and the review #0131 left after its request.
  const caseRows = await db
    .insert(schema.cases)
    .values(
      serviceCases.map((c) => ({
        orderId: orderId(c.orderNumber),
        type: c.type,
        status: c.status,
        openedAt: new Date(c.openedAt),
        slaDueAt: new Date(c.slaDueAt),
        ownerId: userId(c.ownerId),
        description: c.description.ru,
        resolution: c.resolution?.ru ?? null,
        resolvedAt: c.resolvedAt ? new Date(c.resolvedAt) : null,
        createdBy: ownerId,
        createdAt: new Date(c.openedAt),
      })),
    )
    .returning();
  const reviewed = orderRows.find((o) => o.number === orderNo("#0131"))!;
  const reviewedClient = clientRows.find((c) => c.id === reviewed.clientId)!;
  const [review] = await db
    .insert(schema.reviews)
    .values({
      externalId: "demo-review-0131",
      orderId: reviewed.id,
      clientId: reviewed.clientId,
      rating: 5,
      authorMasked: maskName(reviewedClient.name),
      receivedAt: new Date(reviewed.paidAt!.getTime() + 26 * 3_600_000),
    })
    .returning();
  await db.insert(schema.reviewRequests).values({
    orderId: reviewed.id,
    dueAt: new Date(reviewed.paidAt!.getTime() + 2 * 3_600_000),
    status: "received",
    sentAt: new Date(reviewed.paidAt!.getTime() + 2 * 3_600_000),
    reviewReceivedAt: review.receivedAt,
    reviewId: review.id,
    rating: review.rating,
  });

  // Messaging: the mailing templates and the two follow-up texts, all PT-BR.
  const followUpTemplates = (["retorno_24h", "ultimo_72h"] as const).map((kind) => ({
    code: kind === "retorno_24h" ? "RETORNO" : "ULTIMO",
    kind: "service" as const,
    nameRu: kind === "retorno_24h" ? "Напоминание через 24 ч" : "Последнее напоминание через 72 ч",
    namePt: kind === "retorno_24h" ? "Retorno em 24 h" : "Último contato em 72 h",
    body: followUpText(kind, "{nome}"),
  }));
  const templateRows = await db
    .insert(schema.messageTemplates)
    .values([
      ...mailingTemplates.map((m) => ({
        code: m.code,
        kind: "marketing" as const,
        nameRu: m.name.ru,
        namePt: m.name["pt-BR"],
        purposeRu: m.purpose.ru,
        purposePt: m.purpose["pt-BR"],
        body: m.body,
        variables: templateVariables(m.body),
        promo: m.promo ?? null,
      })),
      ...followUpTemplates.map((f) => ({ ...f, variables: templateVariables(f.body) })),
    ])
    .returning();

  // The REVISAO mailing of 04/12: one prepared chat per client, its last state from the log.
  const mailed = [...new Set(mailingLog.map((e) => e.clientId))];
  const queueRows = await db
    .insert(schema.messageQueue)
    .values(
      mailed.map((key) => {
        const events = mailingLog.filter((e) => e.clientId === key);
        const template = templateRows.find((t) => t.code === events[0].templateCode)!;
        const person = clientRows[clientInput.findIndex((c) => c.key === key)];
        const text = template.body.replace("{nome}", person.name).replace("{promo}", template.promo ?? "");
        const opened = events.find((e) => e.status === "opened");
        const sent = events.find((e) => e.status === "sent_marked");
        return {
          clientId: person.id,
          templateId: template.id,
          kind: template.kind,
          renderedText: text,
          waLink: waLink(person.phoneE164, text),
          status: sent ? ("sent_marked" as const) : ("opened" as const),
          campaign: template.code,
          openedAt: new Date((opened ?? sent)!.at),
          sentMarkedAt: sent ? new Date(sent.at) : null,
          createdBy: ownerId,
          createdAt: new Date(events[0].at),
        };
      }),
    )
    .returning();

  // Follow-ups of the two quotes that wait for an answer (#0142, #0143).
  const sentQuoteOf = (number: string) => sentQuotes.find((q) => q.orderId === orderId(number))!;
  const followUpRows = await db
    .insert(schema.followUps)
    .values(
      demoFollowUps.map((f) => ({
        quoteId: sentQuoteOf(f.orderNumber).id,
        kind: f.kind,
        dueAt: new Date(f.dueAt),
        status: f.status,
        sentMarkedAt: f.status === "sent_marked" ? new Date(f.dueAt) : null,
        cancelledAt: f.status === "cancelled" ? new Date(f.dueAt) : null,
      })),
    )
    .returning();

  // Stock: the consumables with their opening count on the day the sprint started, and the tools.
  const itemRows = await db
    .insert(schema.inventoryItems)
    .values(
      demoInventory.map((i) => ({
        code: i.id,
        nameRu: i.name.ru,
        namePt: i.name["pt-BR"],
        unitRu: i.unit.ru,
        unitPt: i.unit["pt-BR"],
        minQty: i.minQty,
        costCents: i.unitCostCents,
      })),
    )
    .returning();
  const movementRows = await db
    .insert(schema.stockMovements)
    .values(
      demoInventory.map((i, n) => ({
        itemId: itemRows[n].id,
        qty: i.qty,
        reason: "opening" as const,
        userId: ownerId,
        createdAt: local(sprintStart, "08:00"),
      })),
    )
    .returning();
  const toolRows = await db
    .insert(schema.tools)
    .values(toolRecords.map((t) => ({ nameRu: t.name.ru, namePt: t.name["pt-BR"], serial: t.serial })))
    .returning();
  const issued = toolRecords.flatMap((t, n) =>
    t.issuedTo && t.issuedAt
      ? [
          {
            toolId: toolRows[n].id,
            userId: userId(t.issuedTo),
            issuedAt: local(t.issuedAt, "08:00"),
            returnedAt: t.returnedAt ? local(t.returnedAt, "18:00") : null,
            issuedBy: ownerId,
          },
        ]
      : [],
  );
  if (issued.length > 0) await db.insert(schema.toolAssignments).values(issued);

  // The funnel of the seeded leads and orders, as the job writes it (B-34).
  const funnel = await syncFunnelEvents(db);

  return {
    cities: cityRows.length,
    users: userRows.length,
    partners: partnerRows.length,
    campaigns: campaignRows.length,
    adSpendDays: spendRows.length,
    clients: clientRows.length,
    leads: leadRows.length,
    services: serviceRows.length,
    priceSteps: stepRows.length,
    settings: settingRows.length,
    orders: orderRows.length,
    quotes: sentQuotes.length + demoQuotes.length,
    quoteItems,
    orderInstallers: installedOrders.length,
    jobs: scheduledJobs.length,
    pixCharges: chargeRows.length,
    payments: paymentRows.length,
    payModels: payModelRows.length,
    payouts: payoutRows.length,
    ledgerEntries: ledgerRows.length,
    objectives: objectiveRows.length,
    keyResults: krRows.length,
    tasks: taskRows.length,
    cases: caseRows.length,
    reviews: 1,
    messageTemplates: templateRows.length,
    messageQueue: queueRows.length,
    followUps: followUpRows.length,
    inventoryItems: itemRows.length,
    stockMovements: movementRows.length,
    tools: toolRows.length,
    toolAssignments: issued.length,
    metricEvents: funnel.total,
  };
}
