/**
 * Quote service (B-15, docs/BACKEND.md §1, §4.2): prices a quote of an order
 * on the server from the database price list, the price step in force and the
 * settings, and saves drafts. Every write goes validate (Zod) → check the
 * person → write → journal entry in the same transaction.
 *
 * Not here yet: the route handlers and screens (B-06a, after sign-in B-08),
 * the full permission matrix (B-10: until then owner and manager may quote,
 * as on the Orders screen), sending (B-16/B-17), answers (B-14) and the
 * margin preview (B-19).
 */
import { and, asc, desc, eq, gt, isNull, lte, or } from "drizzle-orm";
import { z } from "zod";
import { cities, clients, orders, priceSteps, quoteItems, quotes, services, users } from "@/db/schema";
import { priceStepCode } from "@/db/schema/enums";
import { formatMoney } from "@/lib/format";
import {
  B2B_STEP,
  computeQuote,
  QUOTE_LIMITS,
  QuoteEngineError,
  suggestUpsells,
  type QuoteChannel,
  type QuoteModifiers,
  type QuoteResult,
} from "@/lib/quote-engine";
import { allows, loadPermissionMatrix } from "../access/matrix";
import { rowScopeOf, setRowScope, withRowScope, type RowScope } from "../access/rows";
import { QuoteError } from "./errors";
import { loadQuoteSettings, loadTravelFeeCents } from "./rules";
import type { QuoteAuditRecorder, QuoteDb } from "./types";

type StepCode = (typeof priceStepCode.enumValues)[number];

/** Orders past the job (payment) or lost take no new quote. */
const CLOSED_STATUSES = new Set(["awaiting_payment", "partially_paid", "paid", "lost"]);

const itemSchema = z
  .object({
    serviceId: z.uuid(),
    qty: z.int().min(1).max(QUOTE_LIMITS.maxQty),
    /** Room or detail after the service name, e.g. "sala". */
    note: z.string().trim().min(1).max(200).nullish(),
    /** Overrides the service phrase in the PT-BR client message. */
    ptPhrase: z.string().trim().min(1).max(300).nullish(),
  })
  .strict();

const modifiersSchema = z
  .object({
    highCeiling: z.boolean(),
    porcelainPoints: z.int().min(0).max(QUOTE_LIMITS.maxPorcelainPoints),
    urgent: z.boolean(),
  })
  .strict();

const quoteInputSchema = z
  .object({
    orderId: z.uuid(),
    /** The draft to change; a new quote when absent. */
    quoteId: z.uuid().optional(),
    /** B2C: one of the test steps in force (Base, +20, …). B2B clients always get the B2B step. */
    priceStep: z.enum(priceStepCode.enumValues).optional(),
    items: z.array(itemSchema).max(QUOTE_LIMITS.maxItems),
    modifiers: modifiersSchema,
  })
  .strict();

export type QuoteInput = z.input<typeof quoteInputSchema>;
export type QuoteItemInput = z.infer<typeof itemSchema>;

export interface QuoteLineView {
  position: number;
  serviceId: string;
  serviceCode: string;
  qty: number;
  unitPriceCents: number;
  sumCents: number;
  note: string | null;
  ptPhrase: string | null;
}

export interface QuoteUpsellView {
  serviceId: string;
  serviceCode: string;
  combo: boolean;
  priceCents: number;
  totalAfterCents: number;
}

export interface PricedQuote {
  orderId: string;
  orderNumber: number;
  channel: QuoteChannel;
  priceStep: StepCode;
  modifiers: QuoteModifiers;
  lines: QuoteLineView[];
  itemsSubtotalCents: number;
  highCeilingCents: number;
  porcelainCents: number;
  urgentCents: number;
  modifiersCents: number;
  travelFeeCents: number;
  totalCents: number;
  targetOk: boolean;
  targetTicketCents: number;
  gapToTargetCents: number;
  upsells: QuoteUpsellView[];
}

export interface SavedQuote extends PricedQuote {
  quoteId: string;
  created: boolean;
}

type ServiceRow = typeof services.$inferSelect;
type PriceListItem = ServiceRow & { id: string };

function parseInput(input: unknown) {
  const result = quoteInputSchema.safeParse(input);
  if (!result.success)
    throw new QuoteError("INVALID_INPUT", "Quote input is not valid", {
      issues: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  return result.data;
}

/** Checks the person may quote and returns their rows' scope (B-11): orders and quotes are read as them. */
async function assertCanQuote(db: QuoteDb, actorId: string): Promise<RowScope> {
  const [actor] = await db
    .select({ role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, actorId));
  // The role comes from the database, never from the caller; a deactivated person loses access at once (§7).
  // Pricing a quote is an edit of Orders in the role matrix (`role_permissions`, B-10).
  if (
    !actor ||
    actor.status !== "active" ||
    !allows(await loadPermissionMatrix(db), actor.role, "orders", "edit")
  )
    throw new QuoteError("FORBIDDEN", "Only an active person with edit rights on Orders may price quotes");
  return rowScopeOf({ role: actor.role, personId: actorId });
}

async function loadOrder(db: QuoteDb, orderId: string) {
  const [order] = await db
    .select({
      id: orders.id,
      number: orders.number,
      status: orders.status,
      channel: clients.channel,
      citySlug: cities.slug,
    })
    .from(orders)
    .innerJoin(clients, eq(clients.id, orders.clientId))
    .innerJoin(cities, eq(cities.id, orders.cityId))
    .where(and(eq(orders.id, orderId), isNull(orders.deletedAt)));
  if (!order) throw new QuoteError("ORDER_NOT_FOUND", "Order not found", { orderId });
  if (CLOSED_STATUSES.has(order.status))
    throw new QuoteError("ORDER_CLOSED", "This order takes no new quote", { status: order.status });
  return order;
}

/** The step row of `code` in force at `at` (the latest started one). */
async function activeStep(db: QuoteDb, code: StepCode, at: Date) {
  const [step] = await db
    .select()
    .from(priceSteps)
    .where(
      and(
        eq(priceSteps.code, code),
        lte(priceSteps.activeFrom, at),
        or(isNull(priceSteps.activeTo), gt(priceSteps.activeTo, at)),
      ),
    )
    .orderBy(desc(priceSteps.activeFrom))
    .limit(1);
  if (!step) throw new QuoteError("PRICE_STEP_NOT_ACTIVE", `Price step "${code}" is not in force`, { code });
  return step;
}

/**
 * The step a quote is priced at. B2B clients: the B2B step. B2C clients: the
 * step asked for (never B2B), else the one the draft already has; a step that
 * ended keeps pricing the draft that was made on it (the test arm stays fixed).
 */
async function resolveStep(
  db: QuoteDb,
  channel: QuoteChannel,
  requested: StepCode | undefined,
  currentStepId: string | null,
  at: Date,
) {
  if (channel === "B2B") {
    if (requested && requested !== B2B_STEP)
      throw new QuoteError("PRICE_STEP_NOT_ALLOWED", "B2B clients are priced at the B2B step", { requested });
    return activeStep(db, B2B_STEP, at);
  }
  if (requested === B2B_STEP)
    throw new QuoteError("PRICE_STEP_NOT_ALLOWED", "The B2B step is for B2B clients only", { requested });
  if (requested) return activeStep(db, requested, at);
  if (currentStepId) {
    const [current] = await db.select().from(priceSteps).where(eq(priceSteps.id, currentStepId));
    if (current && current.code !== B2B_STEP) return current;
  }
  throw new QuoteError("PRICE_STEP_REQUIRED", "Choose the price step for this quote");
}

async function loadPriceList(db: QuoteDb, wanted: readonly string[]): Promise<PriceListItem[]> {
  const rows = await db.select().from(services).where(isNull(services.deletedAt)).orderBy(asc(services.code));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of wanted) {
    const row = byId.get(id);
    if (!row) throw new QuoteError("SERVICE_NOT_FOUND", "Service not found", { serviceId: id });
    if (!row.active)
      throw new QuoteError("SERVICE_INACTIVE", "Service is no longer offered", { serviceId: id });
  }
  // Inactive services stay out of the upsells; the requested ones are all active by now.
  return rows.filter((r) => r.active);
}

function engineError(error: unknown): never {
  if (error instanceof QuoteEngineError) throw new QuoteError(error.code, error.message);
  throw error;
}

interface Prepared {
  order: Awaited<ReturnType<typeof loadOrder>>;
  step: typeof priceSteps.$inferSelect;
  items: QuoteItemInput[];
  modifiers: QuoteModifiers;
  result: QuoteResult<PriceListItem, QuoteItemInput>;
  view: PricedQuote;
}

async function prepare(
  db: QuoteDb,
  data: z.infer<typeof quoteInputSchema>,
  currentStepId: string | null,
  at: Date,
): Promise<Prepared> {
  const order = await loadOrder(db, data.orderId);
  const channel = order.channel as QuoteChannel;
  const step = await resolveStep(db, channel, data.priceStep, currentStepId, at);
  const priceList = await loadPriceList(
    db,
    data.items.map((i) => i.serviceId),
  );
  const rules = await loadQuoteSettings(db, at);
  const travelFeeCents = await loadTravelFeeCents(db, order.citySlug, at);
  const engineInput = {
    channel,
    step: { code: step.code, multiplierBp: step.multiplierBp },
    items: data.items,
    modifiers: data.modifiers,
    travelFeeCents,
  };
  let result: QuoteResult<PriceListItem, QuoteItemInput>;
  let upsells: ReturnType<typeof suggestUpsells<PriceListItem, QuoteItemInput>>;
  try {
    result = computeQuote(engineInput, priceList, rules);
    upsells = suggestUpsells(engineInput, priceList, rules);
  } catch (error) {
    engineError(error);
  }
  const view: PricedQuote = {
    orderId: order.id,
    orderNumber: order.number,
    channel,
    priceStep: step.code,
    modifiers: data.modifiers,
    lines: result.lines.map((l, position) => ({
      position,
      serviceId: l.service.id,
      serviceCode: l.service.code,
      qty: l.item.qty,
      unitPriceCents: l.unitPriceCents,
      sumCents: l.sumCents,
      note: l.item.note ?? null,
      ptPhrase: l.item.ptPhrase ?? null,
    })),
    itemsSubtotalCents: result.itemsSubtotalCents,
    highCeilingCents: result.highCeilingCents,
    porcelainCents: result.porcelainCents,
    urgentCents: result.urgentCents,
    modifiersCents: result.modifiersCents,
    travelFeeCents: result.travelFeeCents,
    totalCents: result.totalCents,
    targetOk: result.targetOk,
    targetTicketCents: rules.targetTicketCents,
    gapToTargetCents: result.gapToTargetCents,
    upsells: upsells.map((u) => ({
      serviceId: u.service.id,
      serviceCode: u.service.code,
      combo: u.service.combo,
      priceCents: u.priceCents,
      totalAfterCents: u.totalAfterCents,
    })),
  };
  return { order, step, items: data.items, modifiers: data.modifiers, result, view };
}

/**
 * Prices a quote without saving it: the live total, the target check and the
 * upsell chips of the quote screen. Reads only, so no journal entry.
 */
export async function priceQuote(
  db: QuoteDb,
  actorId: string,
  input: QuoteInput,
  at: Date = new Date(),
): Promise<PricedQuote> {
  const data = parseInput(input);
  const scope = await assertCanQuote(db, actorId);
  return withRowScope(db, scope, async (tx) => {
    let currentStepId: string | null = null;
    if (data.quoteId) currentStepId = (await loadDraft(tx, data.quoteId, data.orderId, false)).priceStepId;
    return (await prepare(tx, data, currentStepId, at)).view;
  });
}

async function loadDraft(db: QuoteDb, quoteId: string, orderId: string, lock: boolean) {
  const query = db
    .select()
    .from(quotes)
    .where(and(eq(quotes.id, quoteId), eq(quotes.orderId, orderId), isNull(quotes.deletedAt)));
  const [quote] = lock ? await query.for("update") : await query;
  if (!quote) throw new QuoteError("QUOTE_NOT_FOUND", "Quote not found for this order", { quoteId });
  if (quote.sentAt) throw new QuoteError("QUOTE_ALREADY_SENT", "A sent quote cannot change; make a new one");
  return quote;
}

const orderLabel = (n: number) => `#${String(n).padStart(4, "0")}`;

/** What the journal keeps of a quote: enough to see what changed, no client data. */
interface QuoteSnapshot {
  priceStep: string;
  modifiers: unknown;
  subtotalCents: number;
  modifiersCents: number;
  travelFeeCents: number;
  totalCents: number;
  targetOk: boolean;
  items: { serviceCode: string; qty: number; unitPriceCents: number }[];
}

/**
 * Saves a draft quote of an order: a new one, or changes to a draft that was
 * not sent. Prices come from the database, never from the caller. Run it in
 * one transaction with its journal entry:
 * `withAudit(db, context, (tx, audit) => saveQuoteDraft(tx, audit, actorId, input))`.
 */
export async function saveQuoteDraft(
  tx: QuoteDb,
  audit: QuoteAuditRecorder,
  actorId: string,
  input: QuoteInput,
  at: Date = new Date(),
): Promise<SavedQuote> {
  const data = parseInput(input);
  // Inside the caller's transaction (withAudit): the rest of it reads and writes as this person.
  await setRowScope(tx, await assertCanQuote(tx, actorId));
  const before = data.quoteId ? await loadDraft(tx, data.quoteId, data.orderId, true) : null;
  const { order, step, items, modifiers, result, view } = await prepare(
    tx,
    data,
    before?.priceStepId ?? null,
    at,
  );

  const values = {
    priceStepId: step.id,
    modifiers,
    subtotalCents: result.itemsSubtotalCents,
    modifiersCents: result.modifiersCents,
    travelFeeCents: result.travelFeeCents,
    totalCents: result.totalCents,
    targetOk: result.targetOk,
  };

  let quoteId: string;
  let beforeSnapshot: QuoteSnapshot | null = null;
  if (before) {
    const oldItems = await tx
      .select({ serviceCode: services.code, qty: quoteItems.qty, unitPriceCents: quoteItems.unitPriceCents })
      .from(quoteItems)
      .innerJoin(services, eq(services.id, quoteItems.serviceId))
      .where(eq(quoteItems.quoteId, before.id))
      .orderBy(asc(quoteItems.position));
    const [oldStep] = await tx
      .select({ code: priceSteps.code })
      .from(priceSteps)
      .where(eq(priceSteps.id, before.priceStepId));
    beforeSnapshot = {
      priceStep: oldStep?.code ?? "",
      modifiers: before.modifiers,
      subtotalCents: before.subtotalCents,
      modifiersCents: before.modifiersCents,
      travelFeeCents: before.travelFeeCents,
      totalCents: before.totalCents,
      targetOk: before.targetOk,
      items: oldItems,
    };
    await tx
      .update(quotes)
      // A changed draft drops its PDF (B-16): the old file and its client link show the old numbers.
      .set({ ...values, pdfFileId: null, updatedAt: new Date() })
      .where(eq(quotes.id, before.id));
    // Draft lines are replaced as a whole; the journal keeps the old ones.
    await tx.delete(quoteItems).where(eq(quoteItems.quoteId, before.id));
    quoteId = before.id;
  } else {
    const [created] = await tx
      .insert(quotes)
      .values({ orderId: order.id, createdBy: actorId, ...values })
      .returning({ id: quotes.id });
    quoteId = created.id;
  }

  if (items.length > 0)
    await tx.insert(quoteItems).values(
      view.lines.map((l) => ({
        quoteId,
        position: l.position,
        serviceId: l.serviceId,
        qty: l.qty,
        unitPriceCents: l.unitPriceCents,
        note: l.note,
        ptPhrase: l.ptPhrase,
      })),
    );

  const after: QuoteSnapshot = {
    priceStep: step.code,
    modifiers,
    subtotalCents: result.itemsSubtotalCents,
    modifiersCents: result.modifiersCents,
    travelFeeCents: result.travelFeeCents,
    totalCents: result.totalCents,
    targetOk: result.targetOk,
    items: view.lines.map((l) => ({
      serviceCode: l.serviceCode,
      qty: l.qty,
      unitPriceCents: l.unitPriceCents,
    })),
  };
  const label = orderLabel(order.number);
  audit.record({
    section: "orders",
    action: before ? "update" : "create",
    entityType: "quote",
    entityId: quoteId,
    summaryRu: before
      ? `Смета заказа ${label} изменена: ${formatMoney(before.totalCents)} → ${formatMoney(result.totalCents)}`
      : `Создана смета заказа ${label}: ${formatMoney(result.totalCents)}`,
    diff: { before: beforeSnapshot, after },
  });

  return { ...view, quoteId, created: !before };
}
