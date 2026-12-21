"use server";

/**
 * «+ Новая заявка» (B-13b): with the database the server checks the form
 * again, finds the client by phone and saves the lead and its order with the
 * journal (`intakeLead`, docs/BACKEND.md §4.1) and queues the owner's
 * Telegram message (`queueNewLeadNotification`); in the demo the action answers
 * "demo" and the screen keeps the lead on this page. Only the new order's
 * number comes back.
 */
import { headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { intakeLead, LeadIntakeError } from "@/server/leads/intake";
import { queueNewLeadNotification } from "@/server/leads/lead-alert";
import { appDb, dataSource } from "@/server/repositories";
import type { LeadDraft, LeadDraftErrors } from "./new-lead";

export type NewLeadResult =
  | { status: "ok"; orderNumber: string; isNewClient: boolean }
  | { status: "invalid"; errors: LeadDraftErrors }
  | { status: "client_erased" | "demo" | "signed_out" | "forbidden" | "error" };

const input = z
  .object({
    phone: z.string().max(40),
    name: z.string().max(200),
    cityId: z.string().max(60),
    district: z.string().max(200),
    task: z.string().max(400),
    source: z.string().max(30),
    campaignCode: z.string().max(30),
    consent: z.boolean(),
  })
  .strict();

/** Saves a new lead typed by the owner or a manager. */
export async function newLeadAction(draft: LeadDraft): Promise<NewLeadResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("orders", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return { status: "signed_out" };
  const parsed = input.safeParse(draft);
  if (!parsed.success) return { status: "error" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const saved = await withAudit(db, context, (tx, audit) =>
      intakeLead(tx, audit, viewer.personId, parsed.data),
    );
    // The owner's Telegram «новая заявка» (B-31b), after the answer; it never fails the intake.
    after(() => queueNewLeadNotification(db, saved));
    return { status: "ok", orderNumber: saved.orderNumber, isNewClient: saved.isNewClient };
  } catch (error) {
    if (error instanceof LeadIntakeError) {
      if (error.code === "INVALID") return { status: "invalid", errors: error.errors };
      return { status: error.code === "CLIENT_ERASED" ? "client_erased" : "forbidden" };
    }
    console.error("[orders] new lead failed:", errorLabel(error));
    return { status: "error" };
  }
}
