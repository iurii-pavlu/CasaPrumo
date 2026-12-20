/**
 * Receipts of ledger rows from the browser (B-27b): the address that opens
 * one and the upload to `POST /api/finance/ledger/<id>/receipt`. Only a status
 * comes back, so the screen shows its own words, never the server's.
 */

/** The server's limit (MAX_UPLOAD_BYTES): bigger files are not sent at all. */
export const RECEIPT_MAX_BYTES = 15 * 1024 * 1024;

export type ReceiptUploadStatus =
  | "ok"
  | "too_large"
  | "unsupported"
  | "stale"
  | "not_found"
  | "no_receipt"
  | "storage_off"
  | "forbidden"
  | "error";

/** Where a row's receipt opens (owner and accountant). */
export const receiptPath = (entryId: string) => `/api/finance/ledger/${encodeURIComponent(entryId)}/receipt`;

/** The answer's status and error code to the screen's status. */
export function receiptStatusOf(httpStatus: number, code: string | undefined): ReceiptUploadStatus {
  if (httpStatus >= 200 && httpStatus < 300) return "ok";
  if (httpStatus === 413) return "too_large";
  if (httpStatus === 415) return "unsupported";
  if (httpStatus === 409) return code === "NO_RECEIPT" ? "no_receipt" : "stale";
  if (httpStatus === 404) return "not_found";
  if (httpStatus === 503) return "storage_off";
  if (httpStatus === 401 || httpStatus === 403) return "forbidden";
  return "error";
}

/** Sends one file for the row at `version`; answers the status and the row's new version. */
export async function uploadReceipt(
  entryId: string,
  version: string,
  file: File,
): Promise<{ status: ReceiptUploadStatus; version?: string }> {
  if (file.size > RECEIPT_MAX_BYTES) return { status: "too_large" };
  const body = new FormData();
  body.set("version", version);
  body.set("file", file);
  let response: Response;
  try {
    response = await fetch(receiptPath(entryId), { method: "POST", body });
  } catch {
    return { status: "error" };
  }
  const answer = (await response.json().catch(() => null)) as {
    entry?: { version?: string };
    error?: { code?: string };
  } | null;
  const status = receiptStatusOf(response.status, answer?.error?.code);
  return status === "ok" ? { status, version: answer?.entry?.version } : { status };
}
