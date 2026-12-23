"use server";

/**
 * Server action of Settings → «Компания» → «Реквизиты» (B-48a). With the database the owner's save
 * is stored as the next version of `company.legal` and journalled; in the demo it answers "demo"
 * and nothing is kept. Only a status and the saved data come back.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { errorLabel } from "@/server/auth";
import { appDb, dataSource } from "@/server/repositories";
import { CompanySettingsError, saveCompanyLegal } from "@/server/settings";
import {
  parseLegalDraft,
  type CompanyLegal,
  type LegalChange,
  type LegalDraft,
  type LegalErrors,
} from "./legal-logic";

export type LegalSaveActionResult =
  | { status: "ok"; legal: CompanyLegal; changes: LegalChange[] }
  | { status: "invalid"; errors: LegalErrors }
  | { status: "unchanged" | "demo" | "signed_out" | "forbidden" | "error" };

// What the form sends: six strings of bounded size, nothing else.
const field = z.string().max(200);
const draftInput = z
  .object({ tradeName: field, legalName: field, cnpj: field, phone: field, email: field, city: field })
  .strict();

/** Saves the form of «Реквизиты». */
export async function saveCompanyLegalAction(draft: LegalDraft): Promise<LegalSaveActionResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("settings", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return { status: "signed_out" };

  const input = draftInput.safeParse(draft);
  if (!input.success) return { status: "error" };
  const parsed = parseLegalDraft(input.data);
  if (!parsed.ok) return { status: "invalid", errors: parsed.errors };

  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const saved = await withAudit(db, context, (tx, audit) =>
      saveCompanyLegal(tx, audit, viewer.personId, parsed.value),
    );
    return { status: "ok", legal: saved.legal, changes: saved.changes };
  } catch (error) {
    if (error instanceof CompanySettingsError) {
      if (error.code === "UNCHANGED") return { status: "unchanged" };
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      if (error.code === "INVALID") return { status: "error" };
    }
    console.error("[settings] legal data save failed:", errorLabel(error));
    return { status: "error" };
  }
}
