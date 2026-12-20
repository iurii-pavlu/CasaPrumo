import { NextResponse, type NextRequest } from "next/server";
import { apiError, isCrossSite, routeActor } from "@/server/access";
import { AccessDenied, authorize } from "@/server/access/guard";
import { withAudit } from "@/server/audit";
import { auditContextFromRequest } from "@/server/audit/context";
import { errorLabel } from "@/server/auth";
import { fileStorage } from "@/server/files";
import { ImageError, prepareImage } from "@/server/files/images";
import { readCappedForm, UploadError } from "@/server/files/upload";
import {
  attachLedgerReceipt,
  LedgerError,
  looksLikePdf,
  openLedgerReceipt,
  preparePdf,
  type PreparedReceipt,
} from "@/server/finance";
import { appDb, dataSource } from "@/server/repositories";

/**
 * Receipts of ledger rows (B-27b, docs/BACKEND.md §4.10, §10).
 *
 * POST /api/finance/ledger/<row id>/receipt: the owner attaches or replaces
 * the receipt of an expense or an investment, as multipart/form-data with
 * `version` (the row's version the screen shows) and `file` (a JPEG, PNG,
 * WebP or HEIF picture, or a PDF, ≤ 15 MB). A picture is stored as WebP
 * without EXIF or GPS. Answers `{ entry: { id, version }, fileId }`, or the
 * errors of BACKEND §6. A request started by another site is refused (§14).
 *
 * GET: the receipt, for whoever may read the ledger (the owner and the
 * accountant); the row rules decide again. Pictures open in the browser, a
 * PDF downloads. No right, no row or no receipt all answer 404 alike.
 */
export async function POST(
  request: NextRequest,
  { params }: RouteContext<"/api/finance/ledger/[id]/receipt">,
) {
  if (isCrossSite(request)) return apiError(403, "CROSS_SITE", "Uploads start from the app itself.");
  if (dataSource() !== "db") return apiError(404, "DEMO", "The demo keeps receipts on this page only.");
  let viewer;
  try {
    viewer = await authorize("finance", "edit");
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    return error.status === 401
      ? apiError(401, "SIGNED_OUT", "Sign in first.")
      : apiError(403, "FORBIDDEN", "Only the owner attaches receipts.");
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return apiError(401, "SIGNED_OUT", "Sign in first.");

  const storage = fileStorage();
  if (!storage) return apiError(503, "FILE_STORAGE_OFF", "File storage is not set up (S3_* in .env).");

  const { id } = await params;
  let form: FormData;
  try {
    form = await readCappedForm(request);
  } catch (error) {
    if (!(error instanceof UploadError)) throw error;
    return error.code === "TOO_LARGE"
      ? apiError(413, "TOO_LARGE", "The file is over 15 MB.")
      : apiError(400, "BAD_FORM", error.message);
  }
  const version = form.get("version");
  const file = form.get("file");
  if (typeof version !== "string" || version.length > 40 || !(file instanceof File) || id.length > 64)
    return apiError(400, "INVALID_INPUT", "Send version and one file.");

  const bytes = new Uint8Array(await file.arrayBuffer());
  let receipt: PreparedReceipt;
  if (looksLikePdf(bytes)) {
    const pdf = preparePdf(bytes);
    if (!pdf) return apiError(413, "TOO_LARGE", "The file is over 15 MB.");
    receipt = pdf;
  } else {
    try {
      receipt = await prepareImage(bytes);
    } catch (error) {
      if (!(error instanceof ImageError)) throw error;
      return apiError(error.code === "TOO_LARGE" ? 413 : 415, error.code, "Send a photo or a PDF.");
    }
  }

  try {
    const attached = await withAudit(
      await appDb(),
      auditContextFromRequest(request.headers, routeActor(viewer)),
      (tx, audit) =>
        attachLedgerReceipt(tx, audit, storage, viewer.personId, { entryId: id, version, receipt }),
    );
    return NextResponse.json(
      { entry: { id: attached.id, version: attached.version }, fileId: attached.fileId },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof LedgerError) {
      const status = { NOT_FOUND: 404, STALE: 409, NO_RECEIPT: 409, FORBIDDEN: 403 } as const;
      if (error.code in status)
        return apiError(status[error.code as keyof typeof status], error.code, error.message);
    }
    console.error("[finance] receipt upload failed:", errorLabel(error));
    return apiError(500, "FAILED", "The receipt was not saved.");
  }
}

export async function GET(
  request: NextRequest,
  { params }: RouteContext<"/api/finance/ledger/[id]/receipt">,
) {
  if (isCrossSite(request)) return apiError(403, "CROSS_SITE", "Receipts open from the app itself.");
  if (dataSource() !== "db") return apiError(404, "DEMO", "The demo has no stored receipts.");
  let viewer;
  try {
    viewer = await authorize("finance", "view");
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    return error.status === 401
      ? apiError(401, "SIGNED_OUT", "Sign in first.")
      : apiError(403, "FORBIDDEN", "This role may not see receipts.");
  }
  if (!viewer) return apiError(404, "DEMO", "The demo has no stored receipts.");

  const storage = fileStorage();
  if (!storage) return apiError(503, "FILE_STORAGE_OFF", "File storage is not set up (S3_* in .env).");

  const { id } = await params;
  const receipt = await openLedgerReceipt(await appDb(), storage, viewer, id);
  if (!receipt) return apiError(404, "NOT_FOUND", "No such receipt.");
  const pdf = receipt.mime === "application/pdf";
  return new NextResponse(Buffer.from(receipt.bytes), {
    headers: {
      "Content-Type": receipt.mime,
      // A PDF is saved, never shown inside the app; a picture opens in the browser.
      "Content-Disposition": pdf ? `attachment; filename="receipt-${receipt.fileId}.pdf"` : "inline",
      "Cache-Control": "private, max-age=900",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
