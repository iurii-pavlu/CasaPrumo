"use server";

/**
 * «Изменить» next to the client's address (MAP-1): the owner or a manager
 * types where the client is; the server checks the person and the fields
 * again, saves them and writes the journal (`saveClientPlace`,
 * docs/BACKEND.md §4.1). Only a status comes back: the page reloads its data.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { ClientPlaceError, saveClientPlace } from "@/server/clients/place";
import { appDb, dataSource } from "@/server/repositories";
import type { ClientPlace, PlaceErrors } from "./client-place";

export type ClientPlaceResult =
  | { status: "ok" }
  | { status: "invalid"; errors: PlaceErrors }
  | { status: "stale" | "unchanged" | "not_found" | "demo" | "signed_out" | "forbidden" | "error" };

const text = z.string().max(400).nullable();
const input = z
  .object({
    clientId: z.string().max(64),
    version: z.string().max(40),
    place: z
      .object({
        address: text,
        condo: text,
        district: text,
        accessStatus: z.string().max(20).nullable(),
        point: z.object({ lat: z.number(), lng: z.number() }).strict().nullable(),
      })
      .strict(),
  })
  .strict();

/** Saves where client `clientId` is, if the client is still at the `version` the screen shows. */
export async function saveClientPlaceAction(
  clientId: string,
  version: string,
  place: ClientPlace,
): Promise<ClientPlaceResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("orders", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  if (!viewer) return { status: "signed_out" };
  const parsed = input.safeParse({ clientId, version, place });
  if (!parsed.success) return { status: "invalid", errors: {} };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    await withAudit(db, context, (tx, audit) => saveClientPlace(tx, audit, viewer.personId, parsed.data));
    return { status: "ok" };
  } catch (error) {
    if (error instanceof ClientPlaceError) {
      if (error.code === "INVALID") return { status: "invalid", errors: error.fields };
      const map = {
        FORBIDDEN: "forbidden",
        NOT_FOUND: "not_found",
        UNCHANGED: "unchanged",
        STALE: "stale",
      } as const;
      return { status: map[error.code] };
    }
    // Only the error's kind: a database error's message could carry the address.
    console.error("[orders] client address change failed:", errorLabel(error));
    return { status: "error" };
  }
}
