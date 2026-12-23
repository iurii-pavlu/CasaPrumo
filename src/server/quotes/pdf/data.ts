/**
 * What the client quote PDF shows (B-16, docs/BACKEND.md §4.2), read from the
 * saved quote. Every amount is the one the quote engine stored when the quote
 * was priced (B-15, integer centavos); nothing is priced again here, so the
 * PDF, the journal and the database always show the same numbers. Before a
 * PDF is made, the stored amounts must add up exactly, else it stops.
 */
import { and, asc, desc, eq, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import { cities, clients, orders, quoteItems, quotes, services, settings } from "@/db/schema";
import { QuoteError } from "../errors";
import type { QuoteDb } from "../types";
import { quotePdfText as text } from "@/features/quote/pdf-text";
import { modifiersOf } from "@/server/repositories/db/quotes";

/** `settings.key` of the company facts printed on client documents. */
export const COMPANY_LEGAL_KEY = "company.legal";

const companyValue = z
  .object({
    tradeName: z.string().trim().min(1).max(80),
    legalName: z.string().trim().min(1).max(160).optional(),
    /** 14 digits, printed as 00.000.000/0000-00. */
    cnpj: z
      .string()
      .regex(/^\d{14}$/)
      .optional(),
    phone: z.string().trim().min(1).max(40).optional(),
    email: z.email().max(120).optional(),
    city: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export type CompanyFacts = z.infer<typeof companyValue>;

/**
 * Until the owner saves the company's legal data in Settings: the trade name
 * and the base city only. A CNPJ is never printed from a placeholder.
 */
export const defaultCompanyFacts: Readonly<CompanyFacts> = { tradeName: "Casa Prumo", city: "Blumenau, SC" };

export interface QuotePdfLine {
  description: string;
  qty: number;
  unitPriceCents: number;
  sumCents: number;
  /** Sold by area: the quantity is m² and the unit price is per m² (B-50). */
  perSquareMeter?: boolean;
}

export interface QuotePdfData {
  quoteId: string;
  /** "#0151" */
  orderNumber: string;
  /** Local dates "2026-12-15" (America/Sao_Paulo). */
  issuedOn: string;
  validUntil: string;
  clientName: string;
  cityName: string;
  company: CompanyFacts;
  lines: QuotePdfLine[];
  subtotalCents: number;
  /** PT-BR names of the extras chosen (high ceiling, porcelain, urgent); empty when none. */
  extras: string[];
  modifiersCents: number;
  /** What brought an order with washing up to its minimum, and that minimum (B-50); absent when nothing did. */
  minimum?: { topUpCents: number; orderCents: number };
  travelFeeCents: number;
  totalCents: number;
  /** Something in the quote is washed, not installed (B-50): the payment line says so. */
  washing?: boolean;
}

/** The quote row a PDF is made from, as `loadQuotePdfSource` reads it. */
export interface QuotePdfSource {
  quote: typeof quotes.$inferSelect;
  orderNumber: number;
  clientName: string;
  cityName: string;
  lines: {
    namePt: string;
    note: string | null;
    qty: number;
    unitPriceCents: number;
    unit?: (typeof services.$inferSelect)["unit"];
    work?: (typeof services.$inferSelect)["work"];
  }[];
  company: CompanyFacts;
}

export const orderLabel = (n: number) => `#${String(n).padStart(4, "0")}`;

async function companyAt(db: QuoteDb, at: Date): Promise<CompanyFacts> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.key, COMPANY_LEGAL_KEY), lte(settings.effectiveFrom, at)))
    .orderBy(desc(settings.effectiveFrom), desc(settings.version))
    .limit(1);
  if (row === undefined) return defaultCompanyFacts;
  const parsed = companyValue.safeParse(row.value);
  // A broken company record stops the PDF: a client document with wrong legal data must not go out.
  if (!parsed.success)
    throw new QuoteError("SETTINGS_INVALID", `Setting "${COMPANY_LEGAL_KEY}" is not valid`, {
      key: COMPANY_LEGAL_KEY,
    });
  return parsed.data;
}

/**
 * The newest quote of an order (by its number), locked for this transaction,
 * with what the PDF prints. Null when the order or its quote does not exist.
 */
export async function loadQuotePdfSource(
  db: QuoteDb,
  orderNumber: number,
  at: Date,
): Promise<QuotePdfSource | null> {
  const [row] = await db
    .select({ quote: quotes, clientName: clients.name, cityName: cities.name })
    .from(quotes)
    .innerJoin(orders, eq(orders.id, quotes.orderId))
    .innerJoin(clients, eq(clients.id, orders.clientId))
    .innerJoin(cities, eq(cities.id, orders.cityId))
    .where(and(eq(orders.number, orderNumber), isNull(orders.deletedAt), isNull(quotes.deletedAt)))
    .orderBy(desc(quotes.createdAt), desc(quotes.id))
    .limit(1)
    .for("update", { of: quotes });
  if (!row) return null;
  const lines = await db
    .select({
      namePt: services.namePt,
      note: quoteItems.note,
      qty: quoteItems.qty,
      unitPriceCents: quoteItems.unitPriceCents,
      unit: services.unit,
      work: services.work,
    })
    .from(quoteItems)
    .innerJoin(services, eq(services.id, quoteItems.serviceId))
    .where(eq(quoteItems.quoteId, row.quote.id))
    .orderBy(asc(quoteItems.position));
  return {
    quote: row.quote,
    orderNumber,
    clientName: row.clientName,
    cityName: row.cityName,
    lines,
    company: await companyAt(db, at),
  };
}

const MAX_CENTS = 100_000_000;
const isCents = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= MAX_CENTS;

/**
 * The PDF's content from the stored quote. Stops (QUOTE_TOTALS_MISMATCH) when
 * the stored numbers do not add up to the centavo: lines = subtotal, and
 * subtotal + extras + minimum top-up + travel = total. A quote with no lines has nothing to
 * send (QUOTE_EMPTY).
 */
export function quotePdfData(
  source: QuotePdfSource,
  dates: { issuedOn: string; validUntil: string },
): QuotePdfData {
  const { quote } = source;
  if (source.lines.length === 0) throw new QuoteError("QUOTE_EMPTY", "The quote has no services");
  const lines: QuotePdfLine[] = source.lines.map((l) => ({
    description: l.note ? `${l.namePt}, ${l.note}` : l.namePt,
    qty: l.qty,
    unitPriceCents: l.unitPriceCents,
    sumCents: l.qty * l.unitPriceCents,
    ...(l.unit === "square_meter" && { perSquareMeter: true }),
  }));
  const linesTotal = lines.reduce((sum, l) => sum + l.sumCents, 0);
  const orderCents = quote.subtotalCents + quote.modifiersCents + quote.minimumTopUpCents;
  const amounts = [
    quote.subtotalCents,
    quote.modifiersCents,
    quote.minimumTopUpCents,
    quote.travelFeeCents,
    quote.totalCents,
    linesTotal,
    ...lines.flatMap((l) => [l.unitPriceCents, l.sumCents]),
  ];
  const consistent =
    amounts.every(isCents) &&
    lines.every((l) => Number.isSafeInteger(l.qty) && l.qty > 0) &&
    linesTotal === quote.subtotalCents &&
    orderCents + quote.travelFeeCents === quote.totalCents;
  if (!consistent)
    throw new QuoteError("QUOTE_TOTALS_MISMATCH", "The stored quote amounts do not add up", {
      quoteId: quote.id,
    });
  const m = modifiersOf(quote.modifiers);
  // High ceiling and porcelain are not charged on washing, so a quote of washing only does not name them.
  const installs = source.lines.some((l) => l.work !== "washing");
  const washes = source.lines.some((l) => l.work === "washing");
  const extras = [
    ...(m.highCeiling && installs ? [text.highCeilingShort] : []),
    ...(m.porcelainPoints > 0 && installs ? [text.porcelainShort(m.porcelainPoints)] : []),
    ...(m.urgent ? [text.urgentShort] : []),
  ];
  // An amount for extras nobody chose cannot be explained to the client.
  if (quote.modifiersCents > 0 && extras.length === 0)
    throw new QuoteError("QUOTE_TOTALS_MISMATCH", "The stored extras amount has no extras chosen", {
      quoteId: quote.id,
    });
  if (quote.minimumTopUpCents > 0 && !washes)
    throw new QuoteError("QUOTE_TOTALS_MISMATCH", "The stored minimum top-up has no washing to apply to", {
      quoteId: quote.id,
    });
  return {
    quoteId: quote.id,
    orderNumber: orderLabel(source.orderNumber),
    issuedOn: dates.issuedOn,
    validUntil: dates.validUntil,
    clientName: source.clientName,
    cityName: source.cityName,
    company: source.company,
    lines,
    subtotalCents: quote.subtotalCents,
    extras,
    modifiersCents: quote.modifiersCents,
    ...(quote.minimumTopUpCents > 0 && { minimum: { topUpCents: quote.minimumTopUpCents, orderCents } }),
    travelFeeCents: quote.travelFeeCents,
    totalCents: quote.totalCents,
    ...(washes && { washing: true }),
  };
}
