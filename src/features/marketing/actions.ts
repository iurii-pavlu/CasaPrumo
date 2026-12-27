"use server";

/**
 * Marketing → «Кампании» (C-01): create a campaign, close it or open it
 * again. With the database the services of `src/server/marketing/campaigns.ts`
 * save the change with its journal entry and check the person again; in the
 * demo the actions answer "demo" and the screen keeps the change on this page.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { CampaignError, createCampaign, setCampaignActive } from "@/server/marketing/campaigns";
import { appDb, dataSource } from "@/server/repositories";
import type { CampaignForm, CampaignFormErrors } from "./campaign-logic";

type Refused =
  | { status: "invalid"; errors: CampaignFormErrors }
  | { status: "not_found" | "unchanged" | "demo" | "signed_out" | "forbidden" | "error" };
export type CreateCampaignResult = { status: "ok"; id: string } | Refused;
export type CampaignActiveResult = { status: "ok" } | Refused;

async function act<T>(
  what: string,
  work: (actorId: string, tx: DbExecutor, audit: AuditRecorder) => Promise<T>,
): Promise<{ ok: T } | Refused> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("marketing", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return { status: "signed_out" };
  const { personId } = viewer;
  try {
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    return { ok: await withAudit(await appDb(), context, (tx, audit) => work(personId, tx, audit)) };
  } catch (error) {
    if (error instanceof CampaignError) {
      if (error.code === "INVALID") return { status: "invalid", errors: error.errors };
      return { status: error.code.toLowerCase() as "forbidden" | "not_found" | "unchanged" };
    }
    console.error(`[marketing] campaign ${what} failed:`, errorLabel(error));
    return { status: "error" };
  }
}

const formInput = z
  .object({
    code: z.string().max(40),
    name: z.string().max(200),
    channel: z.string().max(40),
    cityId: z.string().max(60),
    contractorId: z.string().max(64),
  })
  .strict();

/** «+ Кампания»: the new campaign's id. */
export async function createCampaignAction(form: CampaignForm): Promise<CreateCampaignResult> {
  const parsed = formInput.safeParse(form);
  if (!parsed.success) return { status: "error" };
  const result = await act("create", (actorId, tx, audit) => createCampaign(tx, audit, actorId, parsed.data));
  return "ok" in result ? { status: "ok", id: result.ok.id } : result;
}

/** «Закрыть кампанию» and «Открыть снова». */
export async function setCampaignActiveAction(id: string, active: boolean): Promise<CampaignActiveResult> {
  const parsed = z.object({ id: z.string().max(64), active: z.boolean() }).safeParse({ id, active });
  if (!parsed.success) return { status: "error" };
  const result = await act("open/close", (actorId, tx, audit) =>
    setCampaignActive(tx, audit, actorId, parsed.data.id, parsed.data.active),
  );
  return "ok" in result ? { status: "ok" } : result;
}
