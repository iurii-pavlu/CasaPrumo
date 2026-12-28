"use server";

/**
 * Opening the closed archive of an erased client (LGPD, C-30c): the owner names a reason, the server
 * writes it down (`openArchive`, src/server/clients/archive.ts) and only then reads the archive.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { ArchiveError, openArchive, readArchive } from "@/server/clients/archive";
import { archiveStore } from "@/server/clients/archive-store";
import { fileStorage } from "@/server/files";
import { appDb, dataSource } from "@/server/repositories";
import { orderNumber } from "@/server/repositories/db/shared";
import { SecretError } from "@/server/secrets";
import { ARCHIVE_REASONS, type OpenedArchive } from "./archive";

export type ArchiveRefusal =
  "demo" | "signed_out" | "forbidden" | "not_found" | "storage" | "unreadable" | "error";
export type OpenArchiveResult = { status: "ok"; archive: OpenedArchive } | { status: ArchiveRefusal };

const input = z.object({ clientId: z.uuid(), reason: z.enum(ARCHIVE_REASONS) }).strict();

export async function openArchiveAction(request: z.input<typeof input>): Promise<OpenArchiveResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("settings", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is opened.
  if (!viewer) return { status: "signed_out" };
  const parsed = input.safeParse(request);
  if (!parsed.success) return { status: "error" };
  const { clientId, reason } = parsed.data;
  try {
    const store = archiveStore(fileStorage());
    if (!store) return { status: "storage" };
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const openingId = await openArchive(db, context, viewer.personId, clientId, reason);
    const record = await readArchive(db, store, viewer.personId, openingId);
    return {
      status: "ok",
      archive: {
        openingId,
        name: record.name,
        phone: record.phone,
        messages: record.messages.map((m) => ({
          orderLabel: m.orderNumber === null ? null : orderNumber(m.orderNumber),
          text: m.text,
          at: m.sentAt ?? m.preparedAt,
          sent: m.sentAt !== null,
        })),
        photos: record.photos.map((p) => ({
          orderLabel: p.orderNumber === null ? null : orderNumber(p.orderNumber),
          kind: p.kind === "before" || p.kind === "after" ? p.kind : "measurement",
          at: p.takenAt,
        })),
      },
    };
  } catch (error) {
    if (error instanceof ArchiveError)
      return { status: error.code === "FORBIDDEN" ? "forbidden" : "not_found" };
    console.error("[lgpd] archive not opened:", errorLabel(error));
    return { status: error instanceof SecretError ? "unreadable" : "error" };
  }
}
