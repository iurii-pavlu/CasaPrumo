"use server";

/**
 * The client's answer about job photos in marketing, set by the owner or a
 * manager in the order (C-03, docs/BACKEND.md §10): the server checks the
 * person again, saves the answer and writes the journal (`setPhotoConsent`).
 * Only a status comes back.
 */
import { headers } from "next/headers";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { PhotoConsentError } from "@/server/photo-consent/errors";
import { photoConsentInput, setPhotoConsent } from "@/server/photo-consent/service";
import { appDb, dataSource } from "@/server/repositories";

export type PhotoConsentResult = {
  status: "ok" | "unchanged" | "invalid" | "not_found" | "demo" | "signed_out" | "forbidden" | "error";
};

/** Saves the answer; `input` comes from the browser and is validated here. */
export async function setPhotoConsentAction(input: unknown): Promise<PhotoConsentResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("orders", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  if (!viewer) return { status: "signed_out" };
  const parsed = photoConsentInput.safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    await withAudit(db, context, (tx, audit) => setPhotoConsent(tx, audit, viewer.personId, parsed.data));
    return { status: "ok" };
  } catch (error) {
    if (error instanceof PhotoConsentError) {
      if (error.code === "UNCHANGED") return { status: "unchanged" };
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      if (error.code === "ORDER_NOT_FOUND") return { status: "not_found" };
      if (error.code === "INVALID") return { status: "invalid" };
    }
    console.error("[orders] photo consent failed:", errorLabel(error));
    return { status: "error" };
  }
}
