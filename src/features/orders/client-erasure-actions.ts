"use server";

/**
 * «Удалить по запросу» in the client panel (LGPD, C-30): the owner first sees
 * what is there and what stands in the way, then erases. The server checks the
 * person, the orders, the cases, the money and the typed name again
 * (`eraseClient`, docs/LGPD.md) and writes the journal; the messages and the
 * photos go into a closed archive for five years (C-30c); the files leave their
 * folders right after the commit, or within the hour by the job
 * `client_files_erase` when the storage does not answer. A Pix QR code of a
 * lost order that can still be paid is withdrawn at the bank the same way.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { isLive } from "@/server/clients/archive";
import { archiveStore, dropRecord } from "@/server/clients/archive-store";
import { ClientErasureError, eraseClient, previewClientErasure } from "@/server/clients/erase";
import { closeErasedCharges } from "@/server/clients/erase-charges";
import { eraseClientFiles } from "@/server/clients/erase-files";
import { fileStorage } from "@/server/files";
import { appPixProvider } from "@/server/payments/app-provider";
import { appDb, dataSource } from "@/server/repositories";
import { SecretError } from "@/server/secrets";
import type { ErasurePreview } from "./erasure";

export type ErasureRefusal =
  | "name"
  | "open_orders"
  | "open_cases"
  | "money"
  | "archive"
  | "not_found"
  | "demo"
  | "signed_out"
  | "forbidden"
  | "error";

export type ErasurePreviewResult = { status: "ok"; preview: ErasurePreview } | { status: ErasureRefusal };

/** `filesLeft`: the files are still in the storage; the job removes them within the hour. */
export type EraseClientResult = { status: "ok"; filesLeft: boolean } | { status: ErasureRefusal };

const codeStatus = {
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not_found",
  NAME: "name",
  OPEN_ORDERS: "open_orders",
  OPEN_CASES: "open_cases",
  MONEY: "money",
  ARCHIVE: "archive",
} as const;

/** The signed-in person who may edit Orders, or why not. The service lets only the owner go on. */
async function person() {
  if (dataSource() !== "db") return { status: "demo" as const };
  try {
    const viewer = await authorize("orders", "edit");
    // Without the real sign-in nobody can be named in the journal, so nothing is erased.
    return viewer ? { status: "ok" as const, viewer } : { status: "signed_out" as const };
  } catch (error) {
    if (error instanceof AccessDenied)
      return { status: error.status === 401 ? ("signed_out" as const) : ("forbidden" as const) };
    throw error;
  }
}

const clientId = z.uuid();

export async function previewErasureAction(id: string): Promise<ErasurePreviewResult> {
  const who = await person();
  if (who.status !== "ok") return who;
  const parsed = clientId.safeParse(id);
  if (!parsed.success) return { status: "not_found" };
  try {
    const db = await appDb();
    const preview = await db.transaction((tx) => previewClientErasure(tx, who.viewer.personId, parsed.data));
    return { status: "ok", preview };
  } catch (error) {
    if (error instanceof ClientErasureError) return { status: codeStatus[error.code] };
    console.error("[lgpd] erasure preview failed:", errorLabel(error));
    return { status: "error" };
  }
}

const input = z
  .object({ clientId: z.uuid(), typedName: z.string().max(200), moneySettled: z.boolean() })
  .strict();

/** Where the photos and messages are kept, or null when the server has no place for them. */
function archive() {
  try {
    return archiveStore(fileStorage());
  } catch (error) {
    if (error instanceof SecretError) return null;
    throw error;
  }
}

/** Erases the client's personal data for good. */
export async function eraseClientAction(request: z.input<typeof input>): Promise<EraseClientResult> {
  const who = await person();
  if (who.status !== "ok") return who;
  const parsed = input.safeParse(request);
  if (!parsed.success) return { status: "error" };
  const db = await appDb();
  const context = auditContextFromRequest(await headers(), routeActor(who.viewer));
  try {
    await withAudit(db, context, (tx, audit) =>
      eraseClient(tx, audit, who.viewer.personId, parsed.data, archive()),
    );
  } catch (error) {
    if (error instanceof ClientErasureError) return { status: codeStatus[error.code] };
    console.error("[lgpd] erasure failed:", errorLabel(error));
    // The messages may be in the archive already, and the client is still here with all of them.
    try {
      const storage = fileStorage();
      if (storage && (await isLive(db, parsed.data.clientId)))
        await dropRecord(storage, parsed.data.clientId);
    } catch (left) {
      console.error("[lgpd] unused archive record left:", errorLabel(left));
    }
    return { status: "error" };
  }
  // Committed: from here nothing may answer «not erased».
  try {
    await closeErasedCharges(db, appPixProvider, context, parsed.data.clientId);
  } catch (error) {
    console.error("[lgpd] Pix QR of an erased client left for the job:", errorLabel(error));
  }
  try {
    const storage = fileStorage();
    // Without a file storage there were never any files.
    if (!storage) return { status: "ok", filesLeft: false };
    const { failed } = await eraseClientFiles(db, storage, context, { clientId: parsed.data.clientId });
    return { status: "ok", filesLeft: failed > 0 };
  } catch (error) {
    console.error("[lgpd] files of an erased client left for the job:", errorLabel(error));
    return { status: "ok", filesLeft: true };
  }
}
