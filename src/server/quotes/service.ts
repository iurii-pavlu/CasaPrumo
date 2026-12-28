/**
 * Quote service (B-15, docs/BACKEND.md §1, §4.2): prices a quote of an order
 * on the server from the database price list, the price step in force and the
 * settings, and saves drafts. Every write goes validate (Zod) → check the
 * person → write → journal entry in the same transaction.
 *
 * The quote screen saves its draft through `saveOrderQuoteDraft` (B-17a).
 * A draft's prices are checked again before anything reaches the client
 * (`assertDraftCurrent`, called by the PDF and by sending): a draft whose
 * price step ended, or whose prices or settings changed since it was saved,
 * is refused with QUOTE_OUTDATED until it is saved again at today's prices.
 *
 * Not here yet: sending (B-17b), answers (B-14) and the margin preview (B-19).
 */
import { and, asc, desc, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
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
import { withAudit } from "../audit/journal";
import type { AuditContext, DbExecutor } from "../audit/types";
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
    /**
     * The client message as edited on the screen (PT-BR); null sends the text
     * made from the items. Left out: a new draft gets null, a changed draft keeps its own.
     */
    clientMessage: z.string().trim().min(1).max(1000).nullish(),
    /** Plan follow-ups when the quote is sent (B-18). Left out: true for a new draft, kept otherwise. */
    followUp: z.boolean().optional(),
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
  minimumTopUpCents: number;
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
  /** False when the draft already held exactly this: nothing was written or journalled. */
  changed: boolean;
}

type ServiceRow = typeof services.$inferSelect;
type PriceListItem = ServiceRow & { id: string; washing: boolean };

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
    // Nothing is written on the orders of an erased client (LGPD).
    .where(and(eq(orders.id, orderId), isNull(orders.deletedAt), isNull(clients.deletedAt)));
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
  return rows.filter((r) => r.active).map((r) => ({ ...r, washing: r.work === "washing" }));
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
    minimumTopUpCents: result.minimumTopUpCents,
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
  minimumTopUpCents: number;
  travelFeeCents: number;
  totalCents: number;
  targetOk: boolean;
  items: { serviceCode: string; qty: number; unitPriceCents: number }[];
  /** Whether the message was edited (its text is the client's business, not the journal's). */
  messageEdited: boolean;
  followUp: boolean;
}

/** A stored line, compared field by field to see whether a save changes anything. */
const lineKey = (l: {
  serviceId: string;
  qty: number;
  unitPriceCents: number;
  note: string | null;
  ptPhrase: string | null;
}) => JSON.stringify([l.serviceId, l.qty, l.unitPriceCents, l.note, l.ptPhrase]);

const modifiersKey = (m: unknown) => {
  const parsed = modifiersSchema.safeParse(m);
  return parsed.success
    ? JSON.stringify([parsed.data.highCeiling, parsed.data.porcelainPoints, parsed.data.urgent])
    : `invalid:${JSON.stringify(m)}`;
};

/**
 * Saves a draft quote of an order: a new one, or changes to a draft that was
 * not sent. Prices come from the database, never from the caller. Run it in
 * one transaction with its journal entry:
 * `withAudit(db, context, (tx, audit) => saveQuoteDraft(tx, audit, actorId, input))`.
 * `sentQuoteId` (B-17b): the order's newest quote, already sent and still
 * valid; a save that would store exactly that quote again (same lines at
 * today's prices, extras, message, follow-up) writes nothing and returns it,
 * so tapping «Отправить» again repeats the same send instead of a new quote.
 */
export async function saveQuoteDraft(
  tx: QuoteDb,
  audit: QuoteAuditRecorder,
  actorId: string,
  input: QuoteInput,
  at: Date = new Date(),
  sentQuoteId?: string,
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

  const clientMessage =
    data.clientMessage !== undefined ? (data.clientMessage ?? null) : (before?.clientMessage ?? null);
  const followUp = data.followUp ?? before?.followUp ?? true;
  const values = {
    priceStepId: step.id,
    modifiers,
    subtotalCents: result.itemsSubtotalCents,
    modifiersCents: result.modifiersCents,
    minimumTopUpCents: result.minimumTopUpCents,
    travelFeeCents: result.travelFeeCents,
    totalCents: result.totalCents,
    targetOk: result.targetOk,
    clientMessage,
    followUp,
  };

  // The quote this save is compared with: the draft it changes, or the sent quote it may repeat.
  const stored =
    before ??
    (sentQuoteId
      ? ((
          await tx
            .select()
            .from(quotes)
            .where(
              and(eq(quotes.id, sentQuoteId), eq(quotes.orderId, data.orderId), isNull(quotes.deletedAt)),
            )
        )[0] ?? null)
      : null);

  let quoteId: string;
  let beforeSnapshot: QuoteSnapshot | null = null;
  if (stored) {
    const oldItems = await tx
      .select({
        serviceId: quoteItems.serviceId,
        serviceCode: services.code,
        qty: quoteItems.qty,
        unitPriceCents: quoteItems.unitPriceCents,
        note: quoteItems.note,
        ptPhrase: quoteItems.ptPhrase,
      })
      .from(quoteItems)
      .innerJoin(services, eq(services.id, quoteItems.serviceId))
      .where(eq(quoteItems.quoteId, stored.id))
      .orderBy(asc(quoteItems.position));

    // Saving what the draft already holds writes nothing: its PDF and client link stay valid.
    const same =
      stored.priceStepId === step.id &&
      modifiersKey(stored.modifiers) === modifiersKey(modifiers) &&
      stored.subtotalCents === values.subtotalCents &&
      stored.modifiersCents === values.modifiersCents &&
      stored.minimumTopUpCents === values.minimumTopUpCents &&
      stored.travelFeeCents === values.travelFeeCents &&
      stored.totalCents === values.totalCents &&
      stored.targetOk === values.targetOk &&
      stored.clientMessage === clientMessage &&
      stored.followUp === followUp &&
      oldItems.length === view.lines.length &&
      oldItems.every((l, i) => lineKey(l) === lineKey(view.lines[i]));
    if (same) return { ...view, quoteId: stored.id, created: false, changed: false };
  }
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
      minimumTopUpCents: before.minimumTopUpCents,
      travelFeeCents: before.travelFeeCents,
      totalCents: before.totalCents,
      targetOk: before.targetOk,
      items: oldItems.map((l) => ({
        serviceCode: l.serviceCode,
        qty: l.qty,
        unitPriceCents: l.unitPriceCents,
      })),
      messageEdited: before.clientMessage !== null,
      followUp: before.followUp,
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
    minimumTopUpCents: result.minimumTopUpCents,
    travelFeeCents: result.travelFeeCents,
    totalCents: result.totalCents,
    targetOk: result.targetOk,
    items: view.lines.map((l) => ({
      serviceCode: l.serviceCode,
      qty: l.qty,
      unitPriceCents: l.unitPriceCents,
    })),
    messageEdited: clientMessage !== null,
    followUp,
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

  return { ...view, quoteId, created: !before, changed: true };
}

/**
 * Service ids of the price list codes the screen names its items by (the
 * screen's `serviceId` is the code, as in the demo price list). An unknown
 * code is SERVICE_NOT_FOUND; whether the service is still offered is the
 * save's own check.
 */
export async function serviceIdsByCode(db: QuoteDb, codes: readonly string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(codes)];
  const rows = wanted.length
    ? await db
        .select({ id: services.id, code: services.code })
        .from(services)
        .where(and(inArray(services.code, wanted), isNull(services.deletedAt)))
    : [];
  const byCode = new Map(rows.map((r) => [r.code, r.id]));
  for (const code of wanted)
    if (!byCode.has(code))
      throw new QuoteError("SERVICE_NOT_FOUND", "Service not found", { serviceCode: code });
  return byCode;
}

/** What the quote screen sends to save: the order by its number, the draft found here. */
export type OrderDraftInput = Omit<QuoteInput, "orderId" | "quoteId"> & { orderNumber: number };

/**
 * Saves the quote screen's draft of order `orderNumber` (B-17a): changes the
 * newest draft that was not sent, or starts a new one (the first quote, or a
 * new version after a sent one). The order row is locked, so two saves in a
 * row never make two drafts. Runs inside `withAudit` like `saveQuoteDraft`.
 */
export async function saveOrderQuoteDraft(
  tx: QuoteDb,
  audit: QuoteAuditRecorder,
  actorId: string,
  input: OrderDraftInput,
  at: Date = new Date(),
): Promise<SavedQuote> {
  const { orderNumber, ...rest } = input;
  if (!Number.isInteger(orderNumber) || orderNumber < 1)
    throw new QuoteError("ORDER_NOT_FOUND", "Order not found", { orderNumber });
  await setRowScope(tx, await assertCanQuote(tx, actorId));
  const [order] = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.number, orderNumber), isNull(orders.deletedAt)))
    .for("update");
  if (!order) throw new QuoteError("ORDER_NOT_FOUND", "Order not found", { orderNumber });
  // The order's quote is its newest one (as the PDF and the screen read it): a draft is
  // updated, after a sent quote a new draft starts. An older unsent draft is left alone.
  const [newest] = await tx
    .select({ id: quotes.id, sentAt: quotes.sentAt, validUntil: quotes.validUntil })
    .from(quotes)
    .where(and(eq(quotes.orderId, order.id), isNull(quotes.deletedAt)))
    .orderBy(desc(quotes.createdAt), desc(quotes.id))
    .limit(1);
  const quoteId = newest && !newest.sentAt ? newest.id : undefined;
  // A sent quote still valid may be repeated as it is (B-17b); an expired one only gets a new draft.
  const sentQuoteId = newest?.sentAt && newest.validUntil && newest.validUntil > at ? newest.id : undefined;
  return saveQuoteDraft(tx, audit, actorId, { ...rest, orderId: order.id, quoteId }, at, sentQuoteId);
}

/** Carries an unchanged save out of `withAudit`, which commits nothing without a journal entry. */
class UnchangedDraft extends Error {
  constructor(readonly saved: SavedQuote) {
    super("The draft did not change");
  }
}

/**
 * `saveOrderQuoteDraft` in its own transaction with its journal entry (the
 * screen's save). A save that changes nothing commits nothing and returns
 * `changed: false`.
 */
export async function saveOrderQuoteDraftAudited(
  db: DbExecutor,
  context: AuditContext,
  actorId: string,
  input: OrderDraftInput,
  at: Date = new Date(),
): Promise<SavedQuote> {
  try {
    return await withAudit(db, context, async (tx, audit) => {
      const saved = await saveOrderQuoteDraft(tx, audit, actorId, input, at);
      if (!saved.changed) throw new UnchangedDraft(saved);
      return saved;
    });
  } catch (error) {
    if (error instanceof UnchangedDraft) return error.saved;
    throw error;
  }
}

/**
 * Checks, before a draft reaches the client (its PDF, sending it), that its
 * stored prices are today's: its price step is still in force, every service
 * is still offered, and the engine prices its lines, extras and travel fee
 * exactly as stored. Otherwise QUOTE_OUTDATED, with the reason and the total
 * it would have now; the screen saves the draft again and shows the new
 * total before anything goes out. Call it inside the transaction that reads
 * the quote, after the person's rows' scope is set.
 */
export async function assertDraftCurrent(tx: QuoteDb, quoteId: string, at: Date = new Date()): Promise<void> {
  const [quote] = await tx
    .select({ quote: quotes, stepCode: priceSteps.code })
    .from(quotes)
    .innerJoin(priceSteps, eq(priceSteps.id, quotes.priceStepId))
    .where(and(eq(quotes.id, quoteId), isNull(quotes.deletedAt)));
  if (!quote) throw new QuoteError("QUOTE_NOT_FOUND", "Quote not found", { quoteId });
  const stored = quote.quote;
  const items = await tx
    .select({
      serviceId: quoteItems.serviceId,
      qty: quoteItems.qty,
      unitPriceCents: quoteItems.unitPriceCents,
      note: quoteItems.note,
      ptPhrase: quoteItems.ptPhrase,
    })
    .from(quoteItems)
    .where(eq(quoteItems.quoteId, quoteId))
    .orderBy(asc(quoteItems.position));
  // Stored lines that no longer add up are bad data, not old prices (the PDF's own check says so).
  if (items.reduce((sum, i) => sum + i.qty * i.unitPriceCents, 0) !== stored.subtotalCents)
    throw new QuoteError("QUOTE_TOTALS_MISMATCH", "The stored quote's lines do not add up", { quoteId });
  const modifiers = modifiersSchema.safeParse(stored.modifiers);
  if (!modifiers.success)
    throw new QuoteError("QUOTE_TOTALS_MISMATCH", "The stored quote's extras are not valid", { quoteId });

  const outdated = (reason: string, extra: Record<string, unknown> = {}) =>
    new QuoteError("QUOTE_OUTDATED", "The draft's prices are not today's; save it again", {
      reason,
      totalCents: stored.totalCents,
      ...extra,
    });
  let fresh: PricedQuote;
  let stepId: string;
  try {
    ({
      view: fresh,
      step: { id: stepId },
    } = await prepare(
      tx,
      {
        orderId: stored.orderId,
        priceStep: quote.stepCode,
        items: items.map((i) => ({ serviceId: i.serviceId, qty: i.qty, note: i.note, ptPhrase: i.ptPhrase })),
        modifiers: modifiers.data,
      },
      null,
      at,
    ));
  } catch (error) {
    if (error instanceof QuoteError && error.code === "PRICE_STEP_NOT_ACTIVE")
      throw outdated("price_step_ended", { priceStep: quote.stepCode });
    // The client moved between B2C and B2B since the draft was saved: its step no longer applies.
    if (error instanceof QuoteError && error.code === "PRICE_STEP_NOT_ALLOWED")
      throw outdated("channel_changed", { priceStep: quote.stepCode });
    if (
      error instanceof QuoteError &&
      (error.code === "SERVICE_INACTIVE" || error.code === "SERVICE_NOT_FOUND")
    )
      throw outdated("service_not_offered");
    throw error;
  }
  // A newer row of the same step is in force: the draft still points at the ended one.
  if (stepId !== stored.priceStepId) throw outdated("price_step_ended", { priceStep: quote.stepCode });
  const sameLines =
    fresh.lines.length === items.length &&
    fresh.lines.every((l, i) => l.unitPriceCents === items[i].unitPriceCents && l.qty === items[i].qty);
  if (
    !sameLines ||
    fresh.itemsSubtotalCents !== stored.subtotalCents ||
    fresh.modifiersCents !== stored.modifiersCents ||
    fresh.minimumTopUpCents !== stored.minimumTopUpCents ||
    fresh.travelFeeCents !== stored.travelFeeCents ||
    fresh.totalCents !== stored.totalCents
  )
    throw outdated("prices_changed", { currentTotalCents: fresh.totalCents });
}
