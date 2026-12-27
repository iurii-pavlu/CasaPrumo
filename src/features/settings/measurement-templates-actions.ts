"use server";

/**
 * Settings → Компания → «Шаблоны замеров» (C-06): the owner's save of `measurements.templates`,
 * stored as its next version and journalled by `saveMeasurementTemplates` (docs/BACKEND.md §4.4).
 * Only a status comes back.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { MEASUREMENT_LIMITS, measurementUnits } from "@/lib/measurements";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { appDb, dataSource } from "@/server/repositories";
import { MeasurementTemplatesError, saveMeasurementTemplates } from "@/server/settings/measurement-templates";
import { parseTemplatesDraft, type TemplateErrors, type TemplatesDraft } from "./measurement-templates-logic";

export type TemplatesSaveResult =
  | { status: "ok" }
  | { status: "invalid"; errors: TemplateErrors }
  | { status: "unchanged" | "stale" | "signed_out" | "forbidden" | "error" };

// What the form sends: a bounded size, nothing else.
const fields = z
  .array(
    z
      .object({
        id: z.string().max(60),
        key: z.string().max(MEASUREMENT_LIMITS.maxKey),
        labelRu: z.string().max(200),
        labelPt: z.string().max(200),
        unit: z.enum(measurementUnits),
      })
      .strict(),
  )
  .max(100);
const draftInput = z
  .object({ curtains_blinds: fields, tv_mount: fields, furniture_assembly: fields })
  .strict();
const versionInput = z.int().min(0);

export async function saveMeasurementTemplatesAction(
  draft: TemplatesDraft,
  expectedVersion: number,
): Promise<TemplatesSaveResult> {
  // The card is shown with the database only.
  if (dataSource() !== "db") return { status: "error" };
  let viewer;
  try {
    viewer = await authorize("settings", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  if (!viewer) return { status: "signed_out" };
  const input = draftInput.safeParse(draft);
  const version = versionInput.safeParse(expectedVersion);
  if (!input.success || !version.success) return { status: "error" };
  const parsed = parseTemplatesDraft(input.data);
  if ("errors" in parsed) return { status: "invalid", errors: parsed.errors };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    await withAudit(db, context, (tx, audit) =>
      saveMeasurementTemplates(tx, audit, viewer.personId, parsed.templates, version.data),
    );
    return { status: "ok" };
  } catch (error) {
    if (error instanceof MeasurementTemplatesError) {
      if (error.code === "UNCHANGED") return { status: "unchanged" };
      if (error.code === "STALE") return { status: "stale" };
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
    }
    console.error("[settings] measurement templates save failed:", errorLabel(error));
    return { status: "error" };
  }
}
