/**
 * Quote PDF service (B-16, docs/BACKEND.md §4.2, §10): makes the client PDF of
 * an order's quote, keeps it in the S3 file storage and hands out the signed
 * client link.
 *
 * `issueQuotePdf` runs in one transaction with its journal entry: an `export`
 * line names who took the PDF of which quote, its total and validity, whether
 * it was made now or the current one was reused. The quote row is locked, so
 * two clicks never make two files. A draft's PDF is made again when the draft
 * changed (saving a draft drops its PDF) or its validity ended; a sent quote
 * never changes, so its PDF is the one the client got.
 *
 * `quotes.valid_until` belongs to a sent quote only (a check in the schema).
 * A draft's PDF prints its own validity: the São Paulo day the file was made
 * plus `quote.rules` validityDays as in force then (settings are versioned),
 * so the date is the same every time it is read. B-17 sets the sent quote's
 * `valid_until` from `draftPdfValidUntil` of the PDF it sends.
 *
 * The file is stored before the transaction commits; if the commit then
 * fails, an unreferenced file stays in the bucket (harmless, never linked).
 */
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { files, orders, quotes, users } from "@/db/schema";
import { formatDate } from "@/lib/dates";
import { allows, loadPermissionMatrix } from "@/server/access/matrix";
import { rowScopeOf, setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import { formatMoney } from "@/lib/format";
import { withAudit } from "@/server/audit/journal";
import type { AuditContext, AuditRecorder, DbExecutor } from "@/server/audit/types";
import type { FileStorage } from "@/server/files";
import { localDate } from "@/server/repositories/db/shared";
import { QuoteError } from "../errors";
import { loadQuoteSettings } from "../rules";
import { assertDraftCurrent } from "../service";
import type { QuoteDb } from "../types";
import { loadQuotePdfSource, orderLabel, quotePdfData, type QuotePdfSource } from "./data";
import { quotePdfLink, signQuotePdfToken, verifyQuotePdfToken } from "./link";
import { quotePdfFileName, renderQuotePdf } from "./render";

export const QUOTE_PDF_MIME = "application/pdf";

export interface QuotePdfDeps {
  db: DbExecutor;
  storage: FileStorage;
  /** `quoteLinkKey(BETTER_AUTH_SECRET)`. */
  linkKey: Buffer;
  /** APP_BASE_URL, an origin. */
  baseUrl: string;
}

export interface IssuedQuotePdf {
  quoteId: string;
  fileId: string;
  fileName: string;
  bytes: Uint8Array;
  totalCents: number;
  /** The end of the "Válido até" day in São Paulo; the client link expires with it. */
  validUntil: Date;
  /** Address to send the client (B-17 puts it in the WhatsApp message). */
  clientLink: string;
  /** True when the current PDF was reused, false when it was made now. */
  reused: boolean;
}

/** São Paulo is UTC−3 all year (no DST since 2019), as `localDate`. */
const SAO_PAULO_OFFSET = "-03:00";

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The last millisecond of a local day. */
export function endOfLocalDay(isoDate: string): Date {
  return new Date(`${isoDate}T23:59:59.999${SAO_PAULO_OFFSET}`);
}

/** The "Válido até" of a draft's PDF made at `madeAt`, as an instant. */
export async function draftPdfValidUntil(db: QuoteDb, madeAt: Date): Promise<Date> {
  const { validityDays } = await loadQuoteSettings(db, madeAt);
  return endOfLocalDay(addDays(localDate(madeAt), validityDays));
}

export async function assertCanIssue(db: QuoteDb, actorId: string): Promise<{ role: string }> {
  const [actor] = await db
    .select({ role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, actorId));
  // The role comes from the database, never from the caller; a deactivated person loses access at once (§7).
  // Making the client PDF is an edit of Orders in the role matrix, as pricing the quote (B-10).
  if (
    !actor ||
    actor.status !== "active" ||
    !allows(await loadPermissionMatrix(db), actor.role, "orders", "edit")
  )
    throw new QuoteError("FORBIDDEN", "Only an active person with edit rights on Orders may make quote PDFs");
  // Row-level security (B-11): the rest of the transaction reads and writes as this person.
  await setRowScope(db, rowScopeOf({ role: actor.role, personId: actorId }));
  return actor;
}

async function storedPdf(
  tx: QuoteDb,
  storage: FileStorage,
  fileId: string,
): Promise<{ id: string; bytes: Uint8Array; createdAt: Date } | null> {
  const [file] = await tx
    .select({ id: files.id, s3Key: files.s3Key, createdAt: files.createdAt })
    .from(files)
    .where(and(eq(files.id, fileId), isNull(files.deletedAt)));
  if (!file) return null;
  const bytes = await storage.get(file.s3Key);
  return bytes ? { id: file.id, bytes, createdAt: file.createdAt } : null;
}

/**
 * The PDF of the newest quote of order `orderNumber`, made now or reused,
 * with its client link. Throws QuoteError: FORBIDDEN, QUOTE_NOT_FOUND,
 * QUOTE_EMPTY, QUOTE_TOTALS_MISMATCH, SETTINGS_INVALID, PDF_FILE_MISSING, and for a
 * draft QUOTE_OUTDATED (B-17a) or ORDER_CLOSED.
 */
export async function issueQuotePdf(
  deps: QuotePdfDeps,
  context: AuditContext,
  actorId: string,
  orderNumber: number,
  now: Date = new Date(),
): Promise<IssuedQuotePdf> {
  return withAudit(deps.db, context, async (tx, audit) => {
    await assertCanIssue(tx, actorId);
    const source = await loadQuotePdfSource(tx, orderNumber, now);
    if (!source) throw new QuoteError("QUOTE_NOT_FOUND", "This order has no quote", { orderNumber });
    return issuePdfFor(tx, audit, deps, source, actorId, now);
  });
}

/**
 * `issueQuotePdf` inside a transaction the caller holds (sending a quote,
 * B-17b): the person is checked (`assertCanIssue`) and the quote row locked
 * (`loadQuotePdfSource`) by the caller.
 */
export async function issuePdfFor(
  tx: QuoteDb,
  audit: AuditRecorder,
  deps: Pick<QuotePdfDeps, "storage" | "linkKey" | "baseUrl">,
  source: QuotePdfSource,
  actorId: string,
  now: Date,
  options: { madeToday?: boolean } = {},
): Promise<IssuedQuotePdf> {
  const { quote } = source;
  const label = orderLabel(source.orderNumber);
  const fileName = quotePdfFileName(label);
  const sent = quote.sentAt !== null;
  // A draft goes to the client only at today's prices (B-17a): an ended price step or a
  // changed price list stops it until the draft is saved again (QUOTE_OUTDATED).
  if (!sent) await assertDraftCurrent(tx, quote.id, now);

  let fileId: string;
  let bytes: Uint8Array;
  let validUntil: Date;
  let reused = false;
  const current = quote.pdfFileId ? await storedPdf(tx, deps.storage, quote.pdfFileId) : null;

  if (sent && current && quote.validUntil) {
    // The client got this file: it is never made again, even after its validity.
    ({ id: fileId, bytes } = current);
    validUntil = quote.validUntil;
    reused = true;
  } else if (sent && quote.pdfFileId) {
    // Making another would show the client different dates.
    throw new QuoteError("PDF_FILE_MISSING", "The sent quote's PDF is missing from storage", {
      quoteId: quote.id,
    });
  } else {
    const currentUntil = current && !sent ? await draftPdfValidUntil(tx, current.createdAt) : null;
    // `madeToday` (sending, B-17b): only a PDF of today counts, so the client gets the whole validity.
    const latest = options.madeToday ? (await draftPdfValidUntil(tx, now)).getTime() : now.getTime() + 1;
    if (
      current &&
      currentUntil &&
      currentUntil.getTime() > now.getTime() &&
      currentUntil.getTime() >= latest
    ) {
      ({ id: fileId, bytes } = current);
      validUntil = currentUntil;
      reused = true;
    } else {
      ({ fileId, bytes, validUntil } = await makePdf(tx, deps.storage, source, actorId, now));
    }
  }

  audit.record({
    section: "orders",
    action: "export",
    entityType: "quote_pdf",
    entityId: fileName,
    summaryRu: `Экспорт PDF «${fileName}»: смета заказа ${label}, ${formatMoney(quote.totalCents)}, действует до ${formatDate(localDate(validUntil))}${reused ? "" : " (новый файл)"}`,
    diff: {
      after: {
        format: "pdf",
        rows: 1,
        quoteId: quote.id,
        fileId,
        totalCents: quote.totalCents,
        validUntil: validUntil.toISOString(),
        reused,
      },
    },
  });

  const token = signQuotePdfToken(deps.linkKey, fileId, validUntil);
  return {
    quoteId: quote.id,
    fileId,
    fileName,
    bytes,
    totalCents: quote.totalCents,
    validUntil,
    clientLink: quotePdfLink(deps.baseUrl, token),
    reused,
  };
}

/**
 * Renders and stores a new PDF. A draft gets today's date and a new validity
 * (`quote.rules` validityDays, 7 by default); a sent quote that has no PDF
 * yet (sent before B-16) keeps the dates it was sent with.
 */
async function makePdf(
  tx: QuoteDb,
  storage: FileStorage,
  source: QuotePdfSource,
  actorId: string,
  now: Date,
): Promise<{ fileId: string; bytes: Uint8Array; validUntil: Date }> {
  const { quote } = source;
  let issuedOn: string;
  let validUntil: Date;
  if (quote.sentAt && quote.validUntil) {
    issuedOn = localDate(quote.sentAt);
    validUntil = quote.validUntil;
  } else {
    issuedOn = localDate(now);
    validUntil = await draftPdfValidUntil(tx, now);
  }
  const data = quotePdfData(source, { issuedOn, validUntil: localDate(validUntil) });
  const bytes = await renderQuotePdf(data);
  const fileId = randomUUID();
  const s3Key = `quotes/${quote.id}/${fileId}.pdf`;
  await storage.put(s3Key, bytes, QUOTE_PDF_MIME);
  await tx.insert(files).values({
    id: fileId,
    s3Key,
    mime: QUOTE_PDF_MIME,
    sizeBytes: bytes.byteLength,
    entityType: "quote",
    entityId: quote.id,
    uploadedBy: actorId,
    // The draft's validity is read back from this moment, so it is the issue time, not the commit time.
    createdAt: now,
  });
  await tx.update(quotes).set({ pdfFileId: fileId }).where(eq(quotes.id, quote.id));
  return { fileId, bytes, validUntil };
}

/**
 * What the client's link opens: the PDF when the token is signed, not expired
 * and still the quote's current PDF (a draft changed since then voids it);
 * null otherwise. Reads only, so it writes no journal entry.
 */
export async function openClientQuotePdf(
  deps: Pick<QuotePdfDeps, "db" | "storage" | "linkKey">,
  token: string,
  now: Date = new Date(),
): Promise<{ fileName: string; bytes: Uint8Array } | null> {
  // The token's expiry is the PDF's validity, signed when the link was made.
  const fileId = verifyQuotePdfToken(deps.linkKey, token, now);
  if (!fileId) return null;
  // The client has no account: the signed token is the right to read this one file, so the
  // lookup runs as the server (B-11 row-level security).
  const [row] = await withRowScope(deps.db, systemScope, (tx) =>
    tx
      .select({ s3Key: files.s3Key, validUntil: quotes.validUntil, orderNumber: orders.number })
      .from(files)
      .innerJoin(quotes, and(eq(quotes.pdfFileId, files.id), isNull(quotes.deletedAt)))
      .innerJoin(orders, and(eq(orders.id, quotes.orderId), isNull(orders.deletedAt)))
      .where(and(eq(files.id, fileId), eq(files.entityType, "quote"), isNull(files.deletedAt))),
  );
  if (!row) return null;
  if (row.validUntil && row.validUntil.getTime() <= now.getTime()) return null;
  const bytes = await deps.storage.get(row.s3Key);
  if (!bytes) return null;
  return { fileName: quotePdfFileName(orderLabel(row.orderNumber)), bytes };
}
