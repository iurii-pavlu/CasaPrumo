"use server";

/**
 * The order's distance for the fuel by distance (B-49): the owner or a manager
 * enters it in the client panel; the server checks the person again, saves it
 * and writes the journal (`saveTravelDistance`, docs/BACKEND.md §4.5). Only a
 * status comes back.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { FUEL_LIMITS } from "@/lib/fuel";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { saveTravelDistance, TravelDistanceError } from "@/server/orders/travel-distance";
import { appDb, dataSource } from "@/server/repositories";

export type TravelDistanceResult = {
  status:
    | "ok"
    | "unchanged"
    | "invalid"
    | "not_found"
    | "demo"
    | "signed_out"
    | "forbidden"
    | "paid_owner_only"
    | "error";
};

const input = z
  .object({
    orderNumber: z.string().max(12),
    metres: z.int().min(0).max(FUEL_LIMITS.maxDistanceM).nullable(),
  })
  .strict();

/** Saves the one-way distance of order `orderNumber` («#0142») in metres; null clears it. */
export async function saveTravelDistanceAction(
  orderNumber: string,
  metres: number | null,
): Promise<TravelDistanceResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("orders", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  if (!viewer) return { status: "signed_out" };
  const parsed = input.safeParse({ orderNumber, metres });
  if (!parsed.success) return { status: "invalid" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    await withAudit(db, context, (tx, audit) =>
      saveTravelDistance(tx, audit, viewer.personId, parsed.data.orderNumber, parsed.data.metres),
    );
    return { status: "ok" };
  } catch (error) {
    if (error instanceof TravelDistanceError) {
      const map = {
        FORBIDDEN: "forbidden",
        NOT_FOUND: "not_found",
        INVALID: "invalid",
        UNCHANGED: "unchanged",
        PAID_OWNER_ONLY: "paid_owner_only",
      } as const;
      return { status: map[error.code] };
    }
    console.error("[orders] travel distance failed:", errorLabel(error));
    return { status: "error" };
  }
}
