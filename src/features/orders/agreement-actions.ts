"use server";

/**
 * «Клиент согласился» and the changes after it on the server (B1b; services
 * of B1a, docs/BACKEND.md §4.4 «Agreement»). Each action checks the person's
 * rights, then the service checks everything again and writes the journal.
 * In the demo the actions answer "demo" and the screens keep their own state.
 * Only a status comes back, never another order's data.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import {
  AgreementError,
  agreeOrder,
  changeAgreedAmount,
  changeTeam,
  rescheduleVisit,
  type AgreementErrorCode,
} from "@/server/orders/agreement";
import { appDb, dataSource } from "@/server/repositories";
import type { AgreementDraft, AgreementErrors, TeamMemberDraft } from "./agreement-form";

export type AgreementErrorStatus = Exclude<Lowercase<AgreementErrorCode>, "invalid" | "forbidden">;

export type AgreementResult =
  | { status: "ok" }
  | { status: "invalid"; errors: AgreementErrors }
  | { status: AgreementErrorStatus | "demo" | "signed_out" | "forbidden" | "error" };

const member = z.object({ userId: z.string().max(40), shareBp: z.number().int() }).strict();
const team = z.array(member).max(10);
const label = z.string().max(12);
const date = z.string().max(10);
const time = z.string().max(5);
const minutes = z.number().int().nullable().optional();

const agreeInput = z
  .object({
    orderNumber: label,
    draft: z
      .object({
        quoteId: z.string().max(40).nullable(),
        amountCents: z.number(),
        amountReason: z.string().max(600).optional(),
        team,
        visitDate: date,
        visitTime: time,
        plannedMinutes: minutes,
      })
      .strict(),
  })
  .strict();
const amountInput = z
  .object({
    orderNumber: label,
    expectedCents: z.number(),
    amountCents: z.number(),
    reason: z.string().max(600),
  })
  .strict();
const rescheduleInput = z
  .object({
    orderNumber: label,
    expectedAt: z.string().max(40).nullable(),
    visitDate: date,
    visitTime: time,
    plannedMinutes: minutes,
  })
  .strict();
const teamInput = z.object({ orderNumber: label, expected: team, team }).strict();

/** Runs one service as the signed-in person, mapping its refusals to statuses. */
async function run(
  module: "orders" | "jobs",
  work: (tx: DbExecutor, audit: AuditRecorder, personId: string) => Promise<unknown>,
): Promise<AgreementResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize(module, "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return { status: "signed_out" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    await withAudit(db, context, (tx, audit) => work(tx, audit, viewer.personId));
    return { status: "ok" };
  } catch (error) {
    if (error instanceof AgreementError) {
      if (error.code === "INVALID") return { status: "invalid", errors: error.errors };
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      return { status: error.code.toLowerCase() as AgreementErrorStatus };
    }
    console.error("[orders] agreement step failed:", errorLabel(error));
    return { status: "error" };
  }
}

/** «Клиент согласился» for order `orderNumber` («#0142»). */
export async function agreeOrderAction(orderNumber: string, draft: AgreementDraft): Promise<AgreementResult> {
  const parsed = agreeInput.safeParse({ orderNumber, draft });
  if (!parsed.success) return dataSource() === "db" ? { status: "error" } : { status: "demo" };
  return run("orders", (tx, audit, personId) => agreeOrder(tx, audit, personId, parsed.data));
}

/** A new agreed amount, until Finish. */
export async function changeAmountAction(
  orderNumber: string,
  expectedCents: number,
  amountCents: number,
  reason: string,
): Promise<AgreementResult> {
  const parsed = amountInput.safeParse({ orderNumber, expectedCents, amountCents, reason });
  if (!parsed.success) return dataSource() === "db" ? { status: "error" } : { status: "demo" };
  return run("orders", (tx, audit, personId) => changeAgreedAmount(tx, audit, personId, parsed.data));
}

/** «Перенести» on Jobs: a new day and time for the order's visit. */
export async function rescheduleVisitAction(
  orderNumber: string,
  expectedAt: string | null,
  visitDate: string,
  visitTime: string,
): Promise<AgreementResult> {
  const parsed = rescheduleInput.safeParse({ orderNumber, expectedAt, visitDate, visitTime });
  if (!parsed.success) return dataSource() === "db" ? { status: "error" } : { status: "demo" };
  return run("jobs", (tx, audit, personId) => rescheduleVisit(tx, audit, personId, parsed.data));
}

/** «Сменить мастера» on Jobs: the team the screen showed and the new one, the lead first. */
export async function changeTeamAction(
  orderNumber: string,
  expected: TeamMemberDraft[],
  next: TeamMemberDraft[],
): Promise<AgreementResult> {
  const parsed = teamInput.safeParse({ orderNumber, expected, team: next });
  if (!parsed.success) return dataSource() === "db" ? { status: "error" } : { status: "demo" };
  return run("jobs", (tx, audit, personId) => changeTeam(tx, audit, personId, parsed.data));
}
