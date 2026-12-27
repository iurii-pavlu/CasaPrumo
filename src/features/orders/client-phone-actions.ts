"use server";

/**
 * «Изменить» next to the client's phone (C-29): the owner or a manager types
 * the new number; the server checks the person and the number again, saves it
 * and writes the journal (`changeClientPhone`, docs/BACKEND.md §4.1). No phone
 * comes back: the page reloads its data with the new number masked.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { changeClientPhone, ClientPhoneError } from "@/server/clients/phone";
import { appDb, dataSource } from "@/server/repositories";
import type { PhoneError } from "./new-lead";

export type ClientPhoneResult =
  | { status: "ok" }
  | { status: "invalid"; field: PhoneError }
  /** Another client has the number. */
  | { status: "taken"; name: string }
  | {
      status: "erased" | "stale" | "unchanged" | "not_found" | "demo" | "signed_out" | "forbidden" | "error";
    };

const input = z
  .object({ clientId: z.string().max(64), phone: z.string().max(40), version: z.string().max(40) })
  .strict();

/** Changes the phone of client `clientId`, if the client is still at the `version` the screen shows. */
export async function changeClientPhoneAction(
  clientId: string,
  phone: string,
  version: string,
): Promise<ClientPhoneResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("orders", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  if (!viewer) return { status: "signed_out" };
  const parsed = input.safeParse({ clientId, phone, version });
  if (!parsed.success) return { status: "invalid", field: "invalid" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    await withAudit(db, context, (tx, audit) => changeClientPhone(tx, audit, viewer.personId, parsed.data));
    return { status: "ok" };
  } catch (error) {
    if (error instanceof ClientPhoneError) {
      if (error.code === "INVALID") return { status: "invalid", field: error.field ?? "invalid" };
      if (error.code === "PHONE_TAKEN") return { status: "taken", name: error.takenBy ?? "" };
      const map = {
        FORBIDDEN: "forbidden",
        NOT_FOUND: "not_found",
        UNCHANGED: "unchanged",
        STALE: "stale",
        PHONE_ERASED: "erased",
      } as const;
      return { status: map[error.code] };
    }
    // Only the error's kind: a database error's message could carry the phone.
    console.error("[orders] client phone change failed:", errorLabel(error));
    return { status: "error" };
  }
}
