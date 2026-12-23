"use server";

/**
 * Server action of the price list in Settings → «Компания» (B-48b). With the database the owner's
 * changes are written to `services` and journalled; in the demo it answers "demo". Only a status
 * and the changes written come back.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { errorLabel } from "@/server/auth";
import { appDb, dataSource } from "@/server/repositories";
import { PriceListError, savePriceList } from "@/server/settings/price-list";
import type { PriceChange } from "./price-list-logic";

export type PriceListActionResult =
  | { status: "ok"; changes: PriceChange[] }
  | {
      status: "unchanged" | "stale" | "last_service" | "demo" | "signed_out" | "forbidden" | "error";
    };

const cents = z.int().min(0).max(100_000_000);
const values = z
  .object({ basePriceCents: cents, b2bPriceCents: cents, consumablesCents: cents, active: z.boolean() })
  .strict();
const changesInput = z
  .array(z.object({ code: z.string().max(60), from: values, to: values }).strict())
  .min(1)
  .max(500);

/** Saves the changed services of the price list. */
export async function savePriceListAction(changes: PriceChange[]): Promise<PriceListActionResult> {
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

  const input = changesInput.safeParse(changes);
  if (!input.success) return { status: "error" };

  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const written = await withAudit(db, context, (tx, audit) =>
      savePriceList(tx, audit, viewer.personId, input.data),
    );
    return { status: "ok", changes: written };
  } catch (error) {
    if (error instanceof PriceListError) {
      if (error.code === "UNCHANGED") return { status: "unchanged" };
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      if (error.code === "STALE") return { status: "stale" };
      if (error.code === "LAST_SERVICE") return { status: "last_service" };
    }
    console.error("[settings] price list save failed:", errorLabel(error));
    return { status: "error" };
  }
}
