"use server";

/**
 * Partners on the server (B-42b): «+ Партнёр», the owner's terms, and paying
 * or cancelling a partner's commissions or undoing a payout, a partner's
 * status and the clients a partner brought (B-42c). With the database each call is
 * saved with its journal entry by the services of B-42a
 * (`src/server/partners/*`), which check the person again; in the demo the
 * actions answer "demo" and the screen keeps the change on this page.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import {
  cancelPartnerCommission,
  CommissionError,
  correctPartnerCommission,
  payPartnerCommissions,
  undoPartnerPayout,
  type CommissionErrorCode,
} from "@/server/partners/commissions";
import { setClientPartner, setPartnerStatus } from "@/server/partners/links";
import { createPartner } from "@/server/partners/partners";
import { setPartnerTerms } from "@/server/partners/terms";
import { appDb, dataSource } from "@/server/repositories";
import type { NewPartnerForm } from "./logic";

type Common = { status: "demo" | "signed_out" | "forbidden" | "error" };
type Refused = { status: Exclude<Lowercase<CommissionErrorCode>, "forbidden"> };
export type PartnerActionResult = { status: "ok" } | Refused | Common;
export type CreatePartnerResult = { status: "ok"; id: string } | Refused | Common;

type Viewer = NonNullable<Awaited<ReturnType<typeof authorize>>>;

/** A terms change that changes nothing leaves `withAudit` with this: no write, no entry. */
class Unchanged extends Error {}

async function act<T>(
  what: string,
  work: (viewer: Viewer, journal: <R>(fn: Parameters<typeof withAudit<R>>[2]) => Promise<R>) => Promise<T>,
): Promise<{ ok: T } | { status: "unchanged" } | Refused | Common> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer: Viewer | null;
  try {
    viewer = await authorize("partners", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return { status: "signed_out" };
  const signedIn = viewer;
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(signedIn));
    return { ok: await work(signedIn, (fn) => withAudit(db, context, fn)) };
  } catch (error) {
    if (error instanceof Unchanged) return { status: "unchanged" };
    if (error instanceof CommissionError) {
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      return { status: error.code.toLowerCase() as Refused["status"] };
    }
    console.error(`[partners] ${what} failed:`, errorLabel(error));
    return { status: "error" };
  }
}

const text = (max: number) => z.string().max(max);
const formInput = z
  .object({
    name: text(200),
    type: text(40),
    cityId: text(40),
    contactName: text(200),
    phone: text(40),
    commission: text(10),
    note: text(1000),
  })
  .strict();

/** «+ Партнёр»: the new partner's id. */
export async function createPartnerAction(form: NewPartnerForm): Promise<CreatePartnerResult> {
  const parsed = formInput.safeParse(form);
  if (!parsed.success) return { status: "invalid" };
  const result = await act("create", (viewer, journal) =>
    journal((tx, audit) => createPartner(tx, audit, viewer.personId, parsed.data as NewPartnerForm)),
  );
  if ("ok" in result) return { status: "ok", id: result.ok.id };
  return result.status === "unchanged" ? { status: "error" } : result;
}

const termsInput = z
  .object({ commissionBp: z.number().int(), b2bPrices: z.boolean(), since: text(10) })
  .strict()
  .nullable();

/** The owner's «Условия договора» (null removes them). "unchanged" when nothing differs. */
export async function setPartnerTermsAction(
  partnerId: string,
  terms: { commissionBp: number; b2bPrices: boolean; since: string } | null,
): Promise<PartnerActionResult | { status: "unchanged" }> {
  const id = text(64).safeParse(partnerId);
  const parsed = termsInput.safeParse(terms);
  if (!id.success || !parsed.success) return { status: "invalid" };
  const result = await act("terms", (viewer, journal) =>
    journal(async (tx, audit) => {
      const { changed } = await setPartnerTerms(tx, audit, viewer.personId, id.data, parsed.data);
      if (!changed) throw new Unchanged();
    }),
  );
  return "ok" in result ? { status: "ok" } : result;
}

const payInput = z
  .object({
    partnerId: text(64),
    commissionIds: z.array(text(64)).min(1).max(200),
    expectedTotalCents: z.number().int().min(0),
    method: text(20),
    paidOn: text(10),
  })
  .strict();

/** «Выплатить»: the chosen accrued commissions, the total the screen showed. */
export async function payCommissionsAction(request: {
  partnerId: string;
  commissionIds: string[];
  expectedTotalCents: number;
  method: string;
  paidOn: string;
}): Promise<PartnerActionResult> {
  const parsed = payInput.safeParse(request);
  if (!parsed.success) return { status: "invalid" };
  const result = await act("pay", (viewer, journal) =>
    journal((tx, audit) => payPartnerCommissions(tx, audit, viewer.personId, parsed.data)),
  );
  if ("ok" in result) return { status: "ok" };
  return result.status === "unchanged" ? { status: "error" } : result;
}

/** «Отменить» an accrued commission, with the owner's reason. */
export async function cancelCommissionAction(
  commissionId: string,
  reason: string,
): Promise<PartnerActionResult> {
  const parsed = z.object({ id: text(64), reason: text(600) }).safeParse({ id: commissionId, reason });
  if (!parsed.success) return { status: "invalid" };
  const result = await act("cancel", (viewer, journal) =>
    journal((tx, audit) =>
      cancelPartnerCommission(tx, audit, viewer.personId, {
        commissionId: parsed.data.id,
        reason: parsed.data.reason,
      }),
    ),
  );
  if ("ok" in result) return { status: "ok" };
  return result.status === "unchanged" ? { status: "error" } : result;
}

/** «Отменить выплату»: every commission of that payout is due again, its expense removed. */
export async function undoPayoutAction(payoutId: string, reason: string): Promise<PartnerActionResult> {
  const parsed = z.object({ id: text(64), reason: text(600) }).safeParse({ id: payoutId, reason });
  if (!parsed.success) return { status: "invalid" };
  const result = await act("undo payout", (viewer, journal) =>
    journal((tx, audit) =>
      undoPartnerPayout(tx, audit, viewer.personId, {
        ledgerEntryId: parsed.data.id,
        reason: parsed.data.reason,
      }),
    ),
  );
  if ("ok" in result) return { status: "ok" };
  return result.status === "unchanged" ? { status: "error" } : result;
}

/** The owner's partner status (prospect, active, paused). "unchanged" when it is already that. */
export async function setPartnerStatusAction(
  partnerId: string,
  status: string,
): Promise<PartnerActionResult | { status: "unchanged" }> {
  const parsed = z.object({ id: text(64), status: text(20) }).safeParse({ id: partnerId, status });
  if (!parsed.success) return { status: "invalid" };
  const result = await act("status", (viewer, journal) =>
    journal(async (tx, audit) => {
      const { changed } = await setPartnerStatus(
        tx,
        audit,
        viewer.personId,
        parsed.data.id,
        parsed.data.status,
      );
      if (!changed) throw new Unchanged();
    }),
  );
  return "ok" in result ? { status: "ok" } : result;
}

/** Links a client to a partner (moving it from another one), or unlinks it with `partnerId` null. */
export async function setClientPartnerAction(
  clientId: string,
  partnerId: string | null,
  /** The client's partner the page showed; another one now is "stale". */
  expectedPartnerId: string | null,
): Promise<PartnerActionResult | { status: "unchanged" }> {
  const parsed = z
    .object({ client: text(64), partner: text(64).nullable(), expected: text(64).nullable() })
    .safeParse({ client: clientId, partner: partnerId, expected: expectedPartnerId });
  if (!parsed.success) return { status: "invalid" };
  const result = await act("client link", (viewer, journal) =>
    journal(async (tx, audit) => {
      const { changed } = await setClientPartner(
        tx,
        audit,
        viewer.personId,
        parsed.data.client,
        parsed.data.partner,
        parsed.data.expected,
      );
      if (!changed) throw new Unchanged();
    }),
  );
  return "ok" in result ? { status: "ok" } : result;
}

/** The owner's correction of an order's commission (cents plus or minus), with a reason. */
export async function correctCommissionAction(
  commissionId: string,
  amountCents: number,
  reason: string,
  /** The order's commission total the page showed; another one now is "stale". */
  expectedOrderTotalCents: number,
): Promise<PartnerActionResult> {
  const parsed = z
    .object({ id: text(64), amount: z.number().int(), reason: text(600), expected: z.number().int() })
    .safeParse({ id: commissionId, amount: amountCents, reason, expected: expectedOrderTotalCents });
  if (!parsed.success) return { status: "invalid" };
  const result = await act("correct", (viewer, journal) =>
    journal((tx, audit) =>
      correctPartnerCommission(tx, audit, viewer.personId, {
        commissionId: parsed.data.id,
        amountCents: parsed.data.amount,
        reason: parsed.data.reason,
        expectedOrderTotalCents: parsed.data.expected,
      }),
    ),
  );
  if ("ok" in result) return { status: "ok" };
  return result.status === "unchanged" ? { status: "error" } : result;
}
