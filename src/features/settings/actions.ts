"use server";

/**
 * Server actions of Settings → «Компания» (B-06c). With the database the
 * owner's save is stored as the next version of the `settings` rows and
 * journalled; in the demo the action answers "demo" and the screen keeps the
 * values on the device, as in Phase A. Only a status and the saved values
 * come back, never another person's data.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { errorLabel } from "@/server/auth";
import { appDb, dataSource } from "@/server/repositories";
import { CompanySettingsError, saveCompanySettings } from "@/server/settings";
import {
  defaultCompanySettings,
  draftFrom,
  parseCompanyDraft,
  type CompanyDraft,
  type CompanyErrors,
  type CompanySettings,
  type SettingChange,
} from "./company-logic";

export type CompanySaveActionResult =
  | { status: "ok"; settings: CompanySettings; changes: SettingChange[] }
  | { status: "invalid"; errors: CompanyErrors }
  | { status: "unchanged" | "demo" | "signed_out" | "forbidden" | "error" };

// What the form sends: strings only, a bounded size, nothing else.
const field = z.string().max(40);
const draftInput = z
  .object({
    target: field,
    highCeiling: field,
    porcelain: field,
    urgent: field,
    washingMinimum: field,
    validityDays: field,
    minPhotosAfter: field,
    complaintHours: field,
    warrantyHours: field,
    travel: z.record(z.string().max(40), z.object({ fee: field, cost: field }).strict()),
  })
  .strict();

async function store(draft: CompanyDraft): Promise<CompanySaveActionResult> {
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
  const parsed = parseCompanyDraft(input.data);
  if (!parsed.ok) return { status: "invalid", errors: parsed.errors };

  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const saved = await withAudit(db, context, (tx, audit) =>
      saveCompanySettings(tx, audit, viewer.personId, parsed.value),
    );
    return { status: "ok", settings: saved.settings, changes: saved.changes };
  } catch (error) {
    if (error instanceof CompanySettingsError) {
      if (error.code === "UNCHANGED") return { status: "unchanged" };
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
    }
    console.error("[settings] company save failed:", errorLabel(error));
    return { status: "error" };
  }
}

/** Saves the form of «Смета и выезд». */
export async function saveCompanySettingsAction(draft: CompanyDraft): Promise<CompanySaveActionResult> {
  return store(draft);
}

/** «Вернуть демо-значения»: saves the Phase A values as a new version. */
export async function resetCompanySettingsAction(): Promise<CompanySaveActionResult> {
  return store(draftFrom(defaultCompanySettings));
}
