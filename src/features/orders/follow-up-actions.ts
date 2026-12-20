"use server";

/**
 * «К дожиму сегодня» (B-18b): with the database «Открыть WhatsApp» and
 * «Клиент ответил» are saved on the server (`openFollowUp`,
 * `markClientReplied`, docs/BACKEND.md §4.3); in the demo the actions answer
 * "demo" and the screen keeps the change on this page. «Открыть WhatsApp»
 * returns the wa.me link the server prepared, nothing else.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { FollowUpError, markClientReplied, openFollowUp } from "@/server/follow-ups/service";
import { appDb, dataSource } from "@/server/repositories";

type Common = { status: "demo" | "signed_out" | "forbidden" | "not_found" | "error" };

export type OpenFollowUpResult =
  { status: "ok"; waLink: string } | { status: "not_pending" | "not_waiting" } | Common;

export type FollowUpRepliedResult = { status: "ok"; cancelled: number } | { status: "none_pending" } | Common;

type Viewer = NonNullable<Awaited<ReturnType<typeof authorize>>>;

async function viewerFor(): Promise<{ viewer: Viewer } | { status: "signed_out" | "forbidden" }> {
  try {
    const viewer = await authorize("orders", "edit");
    // Without the real sign-in nobody can be named in the journal, so nothing is saved.
    return viewer ? { viewer } : { status: "signed_out" };
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
}

/** «Открыть WhatsApp» on follow-up `followUpId`. */
export async function openFollowUpAction(followUpId: string): Promise<OpenFollowUpResult> {
  if (dataSource() !== "db") return { status: "demo" };
  const access = await viewerFor();
  if (!("viewer" in access)) return access;
  const id = z.string().max(64).safeParse(followUpId);
  if (!id.success) return { status: "error" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(access.viewer));
    const opened = await withAudit(db, context, (tx, audit) =>
      openFollowUp(tx, audit, access.viewer.personId, id.data),
    );
    return { status: "ok", waLink: opened.waLink };
  } catch (error) {
    if (error instanceof FollowUpError) {
      if (error.code === "NOT_PENDING") return { status: "not_pending" };
      if (error.code === "NOT_WAITING") return { status: "not_waiting" };
      if (error.code === "NOT_FOUND") return { status: "not_found" };
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
    }
    console.error("[orders] follow-up open failed:", errorLabel(error));
    return { status: "error" };
  }
}

/** «Клиент ответил» for order `orderNumber` («#0142»). */
export async function followUpRepliedAction(orderNumber: string): Promise<FollowUpRepliedResult> {
  if (dataSource() !== "db") return { status: "demo" };
  const access = await viewerFor();
  if (!("viewer" in access)) return access;
  const number = z.string().max(12).safeParse(orderNumber);
  if (!number.success) return { status: "error" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(access.viewer));
    const replied = await withAudit(db, context, (tx, audit) =>
      markClientReplied(tx, audit, access.viewer.personId, number.data),
    );
    return { status: "ok", cancelled: replied.cancelled };
  } catch (error) {
    if (error instanceof FollowUpError) {
      if (error.code === "NONE_PENDING") return { status: "none_pending" };
      if (error.code === "NOT_FOUND") return { status: "not_found" };
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
    }
    console.error("[orders] follow-up reply failed:", errorLabel(error));
    return { status: "error" };
  }
}
