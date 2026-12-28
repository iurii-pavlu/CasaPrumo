/**
 * Orders, Clients, Cases, Price test and Follow-ups from PostgreSQL (B-06a),
 * in the shapes the Phase A screens read (`OrdersData`).
 */
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { ServiceCase } from "@/demo/cases";
import type { ClientRecord, ClientTag, ServiceKind } from "@/demo/clients";
import { clientTags } from "@/demo/clients";
import type { FollowUp } from "@/demo/leads";
import type { ClientProfile, RefusalReason } from "@/demo/orders-board";
import type { PriceStepId } from "@/demo/pricing";
import { orderStatuses, type Client, type Order, type OrderStatus } from "@/demo/types";
import { mapsTarget, placeLine, type ClientPlace } from "@/features/orders/client-place";
import type { OrderAgreement, OrderPaymentState, OrdersData, VisitPerson } from "@/features/orders/data";
import type { DbExecutor } from "@/server/audit/types";
import { caseJournal, type CaseJournalEvent } from "@/server/cases/service";
import { clientVersionOf } from "@/server/clients/phone";
import { placeOf } from "@/server/clients/place";
import { loadCampaignRefs } from "@/server/marketing/campaigns";
import { receivedByOrder } from "@/server/payments/received";
import { loadPhotoConsents } from "@/server/photo-consent/service";
import { DEFAULT_FUEL_ORIGIN, loadFuelSettings } from "@/server/settings/fuel";
import {
  citySlugs,
  displayPhone,
  localDate,
  localInstant,
  orderNumber,
  peopleOf,
  sourceLabel,
  typed,
} from "./shared";

type DbOrderStatus = (typeof schema.orderStatus.enumValues)[number];

/**
 * Board column of an order. The board has no column for a finished job that
 * waits for its Pix (fully or in part): it stays under «Монтаж в графике»,
 * where the Pix sheet is, as in Phase A.
 */
export function boardStatus(status: DbOrderStatus): OrderStatus {
  return status === "awaiting_payment" || status === "partially_paid" ? "job_scheduled" : status;
}

/**
 * Service kind of a price-list item (the Clients tab segment «тип услуги»),
 * from its code. Codes outside these families have no kind.
 */
export function serviceKindOf(code: string): ServiceKind[] {
  if (code.startsWith("combo-")) return ["curtains", "tv"];
  if (code.startsWith("tv-")) return ["tv"];
  if (code.includes("blind")) return ["blinds"];
  if (code.includes("curtain") || code.includes("track") || code.includes("rod")) return ["curtains"];
  if (code.startsWith("furniture") || code.startsWith("shelves")) return ["furniture"];
  return [];
}

const isClientTag = (tag: string): tag is ClientTag => (clientTags as readonly string[]).includes(tag);

/**
 * `payments`: what each payable order took so far and may still take (B-27c),
 * for the owner's «Оплата получена» only. Other readers get `{}`, so the
 * page never carries payment totals to a role that cannot record them.
 */
export async function loadOrdersData(
  db: DbExecutor,
  options: { payments?: boolean; agreements?: boolean; photoConsents?: boolean } = {},
): Promise<OrdersData> {
  const [cities, people] = await Promise.all([citySlugs(db), peopleOf(db)]);
  const cityNames = new Map(
    (await db.select({ id: schema.cities.id, name: schema.cities.name }).from(schema.cities)).map((c) => [
      c.id,
      c.name,
    ]),
  );

  const clientRows = await db
    .select()
    .from(schema.clients)
    .where(isNull(schema.clients.deletedAt))
    .orderBy(asc(schema.clients.createdAt), asc(schema.clients.name));

  const orderRows = await db
    .select({
      order: schema.orders,
      leadSource: schema.leads.source,
      leadCampaign: schema.leads.campaignCode,
    })
    .from(schema.orders)
    .leftJoin(schema.leads, eq(schema.leads.id, schema.orders.leadId))
    .where(isNull(schema.orders.deletedAt))
    .orderBy(asc(schema.orders.number));

  // Quotes, newest first: the latest sent one gives the amount and the price step.
  const quoteRows = await db
    .select({
      id: schema.quotes.id,
      orderId: schema.quotes.orderId,
      totalCents: schema.quotes.totalCents,
      sentAt: schema.quotes.sentAt,
      step: schema.priceSteps.code,
    })
    .from(schema.quotes)
    .innerJoin(schema.priceSteps, eq(schema.priceSteps.id, schema.quotes.priceStepId))
    .where(isNull(schema.quotes.deletedAt))
    .orderBy(desc(schema.quotes.createdAt));
  const sentQuote = new Map<string, (typeof quoteRows)[number]>();
  for (const q of quoteRows) if (q.sentAt && !sentQuote.has(q.orderId)) sentQuote.set(q.orderId, q);

  const itemRows = await db
    .select({ orderId: schema.quotes.orderId, code: schema.services.code })
    .from(schema.quoteItems)
    .innerJoin(schema.quotes, eq(schema.quotes.id, schema.quoteItems.quoteId))
    .innerJoin(schema.services, eq(schema.services.id, schema.quoteItems.serviceId))
    .where(and(isNull(schema.quotes.deletedAt), isNotNull(schema.quoteItems.serviceId)));

  const caseRows = await db
    .select()
    .from(schema.cases)
    .where(isNull(schema.cases.deletedAt))
    .orderBy(asc(schema.cases.openedAt));

  const followUpRows = await db
    .select({ followUp: schema.followUps, orderId: schema.quotes.orderId, sentAt: schema.quotes.sentAt })
    .from(schema.followUps)
    .innerJoin(schema.quotes, eq(schema.quotes.id, schema.followUps.quoteId))
    .orderBy(asc(schema.followUps.dueAt));

  const numberOf = new Map(orderRows.map(({ order }) => [order.id, orderNumber(order.number)]));
  const cityOf = (id: string) => cities.get(id) ?? "blumenau";

  const clients: Client[] = clientRows.map((c) => ({
    id: c.id,
    firstName: c.name,
    cityId: cityOf(c.cityId),
    ...(c.district && { district: c.district }),
    channel: c.channel,
    phoneMasked: displayPhone(c.phoneE164),
    version: clientVersionOf(c),
    marketingConsent: c.marketingConsent,
  }));

  const statusOrder = (s: OrderStatus) => orderStatuses.indexOf(s);
  const orders: Order[] = orderRows
    .map(({ order, leadSource, leadCampaign }) => ({
      number: orderNumber(order.number),
      clientId: order.clientId,
      cityId: cityOf(order.cityId),
      status: boardStatus(order.status),
      title: typed(order.title),
      amountCents: order.finalAmountCents ?? sentQuote.get(order.id)?.totalCents ?? null,
      source: sourceLabel(
        leadSource ?? clientRows.find((c) => c.id === order.clientId)?.source ?? "other",
        leadCampaign,
      ),
      ...(order.paidAt && { paidAt: localDate(order.paidAt) }),
    }))
    .sort((a, b) => statusOrder(a.status) - statusOrder(b.status));

  const ordersOf = (clientId: string) => orderRows.filter(({ order }) => order.clientId === clientId);
  const clientProfiles: Record<string, ClientProfile> = {};
  const clientPlaces: Record<string, ClientPlace> = {};
  const clientRecords: Record<string, ClientRecord> = {};
  for (const c of clientRows) {
    const own = ordersOf(c.id);
    const open = own.filter(({ order }) => order.status !== "paid" && order.status !== "lost").at(-1);
    const place = placeLine(c);
    clientPlaces[c.id] = placeOf(c);
    clientProfiles[c.id] = {
      ...(place && { address: place }),
      ...(c.accessStatus && { accessStatus: c.accessStatus }),
      source: sourceLabel(c.source, c.campaignCode),
      firstOrder: own.length <= 1,
      ...(c.notes && { note: typed(c.notes) }),
      ...(open && { statusSince: localDate(open.order.updatedAt) }),
    };
    clientRecords[c.id] = {
      consentSince: c.marketingConsent && c.consentAt ? localDate(c.consentAt) : null,
      ...(c.consentSource && { consentSource: c.consentSource }),
      ...(c.birthDate && { birthday: c.birthDate.slice(5) }),
      tags: c.tags.filter(isClientTag),
    };
  }

  const orderServices: Record<string, ServiceKind[]> = {};
  for (const item of itemRows) {
    const number = numberOf.get(item.orderId);
    if (!number) continue;
    const kinds = new Set([...(orderServices[number] ?? []), ...serviceKindOf(item.code)]);
    orderServices[number] = [...kinds];
  }

  const quoteStepByOrder: Record<string, PriceStepId> = {};
  for (const [orderId, quote] of sentQuote) {
    const number = numberOf.get(orderId);
    if (number) quoteStepByOrder[number] = quote.step;
  }

  const refusalReasons: Record<string, RefusalReason> = {};
  for (const { order } of orderRows)
    if (order.lostReason) refusalReasons[orderNumber(order.number)] = order.lostReason as RefusalReason;

  // The timeline of each case from its journal entries (B-20).
  const journal = await caseJournal(
    db,
    caseRows.map((c) => c.id),
  );
  const typeLabel = { complaint: ["жалоба", "reclamação"], warranty: ["гарантия", "garantia"] } as const;
  const eventText = (e: CaseJournalEvent, type: keyof typeof typeLabel) =>
    e.kind === "opened"
      ? {
          ru: `Открыт кейс: ${typeLabel[type][0]}${e.hours ? `, ответить за ${e.hours} ч` : ""}`,
          "pt-BR": `Caso aberto: ${typeLabel[type][1]}${e.hours ? `, responder em ${e.hours} h` : ""}`,
        }
      : e.kind === "answered"
        ? {
            ru: "Отправлено сообщение клиенту в WhatsApp",
            "pt-BR": "Mensagem enviada ao cliente pelo WhatsApp",
          }
        : { ru: "Кейс закрыт", "pt-BR": "Caso encerrado" };

  const cases: ServiceCase[] = caseRows.flatMap((c) => {
    const row = orderRows.find(({ order }) => order.id === c.orderId);
    if (!row) return [];
    return [
      {
        id: c.id,
        orderNumber: orderNumber(row.order.number),
        clientId: row.order.clientId,
        cityId: cityOf(row.order.cityId),
        type: c.type,
        openedAt: localInstant(c.openedAt),
        slaDueAt: localInstant(c.slaDueAt),
        ownerId: c.ownerId ?? "",
        status: c.status,
        description: typed(c.description),
        // Photos the client sends are not stored yet (WhatsApp stays on the phone).
        photos: 0,
        timeline: journal
          .filter((e) => e.caseId === c.id)
          .map((e) => ({ at: localInstant(e.at), text: eventText(e, c.type) })),
        version: c.updatedAt.toISOString(),
        ...(c.resolution && { resolution: typed(c.resolution) }),
        ...(c.resolvedAt && { resolvedAt: localInstant(c.resolvedAt) }),
      },
    ];
  });

  const followUps: FollowUp[] = followUpRows.flatMap(({ followUp, orderId, sentAt }) => {
    const number = numberOf.get(orderId);
    if (!number || !sentAt) return [];
    return [
      {
        id: followUp.id,
        orderNumber: number,
        kind: followUp.kind,
        dueAt: localInstant(followUp.dueAt),
        status: followUp.status,
        quoteSentOn: localDate(sentAt),
      },
    ];
  });

  const firstOpen = orders.find((o) => o.status !== "paid" && o.status !== "lost" && o.status !== "new_lead");
  // What each payable order took so far (B-27c): confirmed payments only (invariant 2).
  // Received money: confirmed payments less their refunds (S1).
  const paidBy: Map<string | null, number> = !options.payments ? new Map() : await receivedByOrder(db, null);
  const payments: Record<string, OrderPaymentState> = {};
  for (const { order } of options.payments ? orderRows : []) {
    const stage =
      order.status === "job_scheduled"
        ? "advance"
        : order.status === "awaiting_payment" || order.status === "partially_paid"
          ? "due"
          : order.status === "paid" && order.paidOverrideBy !== null
            ? "late"
            : null;
    if (stage === null || order.finalAmountCents === null) continue;
    const confirmedCents = paidBy.get(order.id) ?? 0;
    // Marked paid by hand (B-42e): it takes money only while some is still missing.
    if (stage === "late" && confirmedCents >= order.finalAmountCents) continue;
    payments[orderNumber(order.number)] = {
      orderId: order.id,
      stage,
      finalCents: order.finalAmountCents,
      confirmedCents,
      dueCents: order.finalAmountCents - confirmedCents,
    };
  }

  // The order's distance field (B-49b): the origin of the fuel settings and the client's address.
  const clientById = new Map(clientRows.map((c) => [c.id, c]));
  const travelOrders: Record<string, { metres: number | null; destination: string | null; paid: boolean }> =
    {};
  for (const { order } of orderRows) {
    const c = clientById.get(order.clientId);
    const city = cityNames.get(order.cityId);
    const destination = c ? mapsTarget(placeOf(c), city ?? "") : null;
    travelOrders[orderNumber(order.number)] = {
      metres: order.travelDistanceM,
      destination,
      paid: order.paidAt !== null,
    };
  }
  const { agreements, visitPeople } = options.agreements
    ? await loadAgreements(
        db,
        orderRows.map(({ order }) => order),
      )
    : { agreements: {}, visitPeople: [] };

  return {
    clients,
    orders,
    defaultOrderNumber: firstOpen?.number ?? null,
    clientProfiles,
    clientPlaces,
    clientRecords,
    orderServices,
    cases,
    followUps,
    quoteStepByOrder,
    refusalReasons,
    // The «next step» lines are demo text; the database has no such field yet (B-14, B-18).
    cardLines: {},
    campaigns: await loadCampaignRefs(db),
    people,
    onServer: true,
    payments,
    travel: { origin: await fuelOriginOf(db), orders: travelOrders },
    agreements,
    visitPeople,
    ...(options.photoConsents && { photoConsents: await loadPhotoConsents(db) }),
  };
}

/** The origin of the fuel settings in force; the default while none is saved or the row is broken. */
async function fuelOriginOf(db: DbExecutor): Promise<string> {
  try {
    return (await loadFuelSettings(db, new Date()))?.origin ?? DEFAULT_FUEL_ORIGIN;
  } catch {
    return DEFAULT_FUEL_ORIGIN;
  }
}

const AGREEABLE: ReadonlySet<DbOrderStatus> = new Set([
  "new_lead",
  "quote_sent",
  "visit_scheduled",
  "job_scheduled",
]);

/**
 * What each open order agreed to (B1b): the same facts `src/server/orders/agreement.ts`
 * checks, so the screen offers only what the server will take, and names back the quote,
 * the visit's time and the team it showed.
 */
async function loadAgreements(
  db: DbExecutor,
  orders: (typeof schema.orders.$inferSelect)[],
): Promise<{ agreements: Record<string, OrderAgreement>; visitPeople: VisitPerson[] }> {
  const open = orders.filter((o) => o.status !== "paid" && o.status !== "lost");
  const ids = new Set(open.map((o) => o.id));
  // The newest by send time, as the service picks it.
  const quotes = await db
    .select({ id: schema.quotes.id, orderId: schema.quotes.orderId, totalCents: schema.quotes.totalCents })
    .from(schema.quotes)
    .where(and(isNull(schema.quotes.deletedAt), isNotNull(schema.quotes.sentAt)))
    .orderBy(desc(schema.quotes.sentAt), desc(schema.quotes.id));
  const quoteOf = new Map<string, { id: string; totalCents: number }>();
  for (const q of quotes)
    if (ids.has(q.orderId) && !quoteOf.has(q.orderId))
      quoteOf.set(q.orderId, { id: q.id, totalCents: q.totalCents });
  const jobs = await db
    .select({
      id: schema.jobs.id,
      orderId: schema.jobs.orderId,
      installerId: schema.jobs.installerId,
      scheduledAt: schema.jobs.scheduledAt,
      startedAt: schema.jobs.startedAt,
      finishedAt: schema.jobs.finishedAt,
    })
    .from(schema.jobs)
    .where(isNull(schema.jobs.deletedAt))
    .orderBy(asc(schema.jobs.id));
  const team = await db
    .select({
      orderId: schema.orderInstallers.orderId,
      userId: schema.orderInstallers.userId,
      shareBp: schema.orderInstallers.shareBp,
    })
    .from(schema.orderInstallers)
    .orderBy(desc(schema.orderInstallers.shareBp), asc(schema.orderInstallers.userId));
  const agreements: Record<string, OrderAgreement> = {};
  for (const o of open) {
    const own = jobs.filter((j) => j.orderId === o.id);
    const live = own.filter((j) => j.finishedAt === null);
    const visit = live.length === 1 ? live[0]! : null;
    const members = team
      .filter((m) => m.orderId === o.id)
      .map(({ userId, shareBp }) => ({ userId, shareBp }));
    if (visit)
      members.sort((a, b) => Number(b.userId === visit.installerId) - Number(a.userId === visit.installerId));
    agreements[orderNumber(o.number)] = {
      agreedCents: o.finalAmountCents,
      quote: quoteOf.get(o.id) ?? null,
      visit: visit
        ? { jobId: visit.id, at: visit.scheduledAt?.toISOString() ?? null, started: visit.startedAt !== null }
        : null,
      team: members,
      amountChangeable:
        o.finalAmountCents !== null &&
        o.status === "job_scheduled" &&
        own.every((j) => j.finishedAt === null),
      agreeable: AGREEABLE.has(o.status) && o.finalAmountCents === null && own.length === 0,
    };
  }
  const people = await db
    .select({ id: schema.users.id, name: schema.users.name })
    .from(schema.users)
    .where(and(eq(schema.users.status, "active"), sql`${schema.users.role} in ('installer', 'owner')`))
    .orderBy(asc(schema.users.name));
  return { agreements, visitPeople: people };
}
