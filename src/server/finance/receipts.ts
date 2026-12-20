/**
 * Receipts of ledger rows (B-27b, docs/BACKEND.md §4.10, §10): the owner
 * attaches a photo or a PDF of the receipt to an expense or an investment,
 * or replaces it; the owner and the accountant open it.
 *
 * - A picture is made safe first (`prepareImage`: WebP, ≤ 2000 px, no EXIF
 *   or GPS); a PDF is checked by its first bytes and kept as it is. Both are
 *   at most 15 MB.
 * - Any live expense or investment takes a receipt, payouts included (the
 *   transfer's proof): a receipt changes no amount. Income has none: it is
 *   proved by its payment.
 * - The attach names the version of the row the owner saw (`updated_at`); a
 *   row changed meanwhile is refused as STALE, so a receipt attached on
 *   another device is never replaced unseen. A replaced file is soft-deleted
 *   and stays readable in the journal by its id.
 * - The bucket write comes before the rows, so a failed transaction can
 *   leave an unused object but never a row pointing at nothing.
 * - Reading goes through the ledger row under the reader's own row scope
 *   (row security: the owner and the accountant read the ledger).
 */
import { and, eq, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { files, ledgerEntries } from "@/db/schema";
import type { Role } from "@/demo/types";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit";
import type { FileStorage } from "@/server/files";
import { MAX_UPLOAD_BYTES, type PreparedImage } from "@/server/files/images";
import {
  assertOwner,
  describeLedgerRow,
  LedgerError,
  nextVersion,
  versionOf,
  type SavedLedgerEntry,
} from "./ledger";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A receipt ready to store: a safe picture, or a PDF as it came. */
export type PreparedReceipt = PreparedImage | { bytes: Uint8Array; mime: "application/pdf" };

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

/** True when the bytes start like a PDF. */
export function looksLikePdf(bytes: Uint8Array): boolean {
  return PDF_MAGIC.every((b, i) => bytes[i] === b);
}

/** A PDF receipt, or null when the bytes are not one (or empty, or too large). */
export function preparePdf(bytes: Uint8Array): PreparedReceipt | null {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_UPLOAD_BYTES || !looksLikePdf(bytes)) return null;
  return { bytes, mime: "application/pdf" };
}

const extensionOf = (mime: PreparedReceipt["mime"]) => (mime === "application/pdf" ? "pdf" : "webp");

export interface ReceiptRequest {
  entryId: string;
  /** `updated_at` of the row the owner opened. */
  version: string;
  receipt: PreparedReceipt;
}

export interface AttachedReceipt extends SavedLedgerEntry {
  fileId: string;
}

/** Attaches or replaces a row's receipt, inside the caller's `withAudit` transaction. */
export async function attachLedgerReceipt(
  tx: DbExecutor,
  audit: AuditRecorder,
  storage: FileStorage,
  actorId: string,
  request: ReceiptRequest,
  at: Date = new Date(),
): Promise<AttachedReceipt> {
  await assertOwner(tx, actorId);
  const { entryId, version, receipt } = request;
  if (!UUID.test(entryId)) throw new LedgerError("NOT_FOUND", "No such ledger row");
  const [row] = await tx
    .select()
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.id, entryId), isNull(ledgerEntries.deletedAt)))
    .for("update");
  if (!row) throw new LedgerError("NOT_FOUND", "No such ledger row");
  if (row.type === "income") throw new LedgerError("NO_RECEIPT", "Income is proved by its payment");
  if (versionOf(row) !== version) throw new LedgerError("STALE", "The row changed since the owner opened it");

  const fileId = randomUUID();
  const s3Key = `ledger/${row.id}/${fileId}.${extensionOf(receipt.mime)}`;
  // The object first: a row never points at nothing. A failed insert leaves an unlisted object only.
  await storage.put(s3Key, receipt.bytes, receipt.mime);
  await tx.insert(files).values({
    id: fileId,
    s3Key,
    mime: receipt.mime,
    sizeBytes: receipt.bytes.byteLength,
    entityType: "ledger_entry",
    entityId: row.id,
    exifStripped: receipt.mime !== "application/pdf",
    uploadedBy: actorId,
    createdAt: at,
  });
  const previous = row.attachmentId;
  if (previous) await tx.update(files).set({ deletedAt: at }).where(eq(files.id, previous));
  const [saved] = await tx
    .update(ledgerEntries)
    .set({ attachmentId: fileId, updatedAt: nextVersion(row, at) })
    .where(eq(ledgerEntries.id, row.id))
    .returning();

  const kind = receipt.mime === "application/pdf" ? "PDF" : "фото";
  audit.record({
    section: "finance",
    action: "update",
    entityType: "ledger_entry",
    entityId: row.id,
    // As B-27a: the row by type, amount, day, category and order, never its free text (it may hold a name).
    summaryRu: `${previous ? "Чек заменён" : "Чек приложен"} (${kind}): ${await describeLedgerRow(tx, row)}`,
    diff: {
      before: { receiptFileId: previous },
      after: { receiptFileId: fileId, mime: receipt.mime, sizeBytes: receipt.bytes.byteLength },
    },
  });
  return { id: row.id, version: versionOf(saved!), fileId };
}

/**
 * The stored receipt of a row, or null when the reader may not see the row
 * (row rules), the row has no receipt, or the file is gone.
 */
export async function openLedgerReceipt(
  db: DbExecutor,
  storage: FileStorage,
  reader: { role: Role; personId: string },
  entryId: string,
): Promise<{ bytes: Uint8Array; mime: string; fileId: string } | null> {
  if (!UUID.test(entryId)) return null;
  const file = await withRowScope(db, rowScopeOf(reader), async (tx) => {
    const [row] = await tx
      .select({ id: files.id, s3Key: files.s3Key, mime: files.mime })
      .from(ledgerEntries)
      .innerJoin(files, eq(files.id, ledgerEntries.attachmentId))
      .where(
        and(
          eq(ledgerEntries.id, entryId),
          isNull(ledgerEntries.deletedAt),
          isNull(files.deletedAt),
          eq(files.entityType, "ledger_entry"),
          eq(files.entityId, ledgerEntries.id),
        ),
      );
    return row ?? null;
  });
  if (!file) return null;
  const bytes = await storage.get(file.s3Key);
  return bytes ? { bytes, mime: file.mime, fileId: file.id } : null;
}
