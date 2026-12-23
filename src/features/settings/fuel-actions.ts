"use server";

/**
 * Settings → Компания → «Топливо и машины» (B-49b): the owner's save of
 * `travel.fuel`, stored as its next version and journalled by
 * `saveFuelSettings` (docs/BACKEND.md §4.5). Only a status comes back.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { fuelTypes } from "@/lib/fuel";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { appDb, dataSource } from "@/server/repositories";
import { FuelSettingsError, saveFuelSettings } from "@/server/settings/fuel";
import { parseFuelDraft, type FuelDraft, type FuelErrors } from "./fuel-logic";

export type FuelSaveResult =
  | { status: "ok" }
  | { status: "invalid"; errors: FuelErrors }
  | { status: "unchanged" | "demo" | "signed_out" | "forbidden" | "error" };

// What the form sends: strings only, a bounded size, nothing else.
const field = z.string().max(200);
const draftInput = z
  .object({
    origin: field,
    litre: z.object(Object.fromEntries(fuelTypes.map((f) => [f, z.string().max(20)]))).strict(),
    vehicles: z
      .array(
        z
          .object({
            id: z.string().max(40),
            name: z.string().max(80),
            fuel: z.enum(fuelTypes),
            kmPerLitre: z.string().max(10),
            userId: z.string().max(40),
          })
          .strict(),
      )
      .max(50),
    policy: z.object({ trips: z.enum(["per_order", "per_visit"]), cars: z.enum(["lead", "each"]) }).strict(),
  })
  .strict();

export async function saveFuelSettingsAction(draft: FuelDraft): Promise<FuelSaveResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("settings", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  if (!viewer) return { status: "signed_out" };
  const input = draftInput.safeParse(draft);
  if (!input.success) return { status: "error" };
  const parsed = parseFuelDraft(input.data as FuelDraft);
  if ("errors" in parsed) return { status: "invalid", errors: parsed.errors };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    await withAudit(db, context, (tx, audit) =>
      saveFuelSettings(tx, audit, viewer.personId, parsed.settings),
    );
    return { status: "ok" };
  } catch (error) {
    if (error instanceof FuelSettingsError) {
      if (error.code === "UNCHANGED") return { status: "unchanged" };
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      // A car given to someone who is no longer an active installer, or a limit the form missed.
      if (error.code === "INVALID") return { status: "invalid", errors: {} };
    }
    console.error("[settings] fuel save failed:", errorLabel(error));
    return { status: "error" };
  }
}
