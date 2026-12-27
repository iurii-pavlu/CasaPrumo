"use server";

/**
 * Marketing → «Кампании» (C-01, C-04): create a campaign, close it or open it
 * again, and enter its ad spend by hand or from a CSV. With the database the
 * services of `src/server/marketing/` save the change with its journal entry
 * and check the person again; in the demo the actions answer "demo" and the
 * screen keeps the change on this page.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor, type SignedInViewer } from "@/server/access";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import { auditContextFromRequest, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { importSpend, saveSpendDay, SpendError } from "@/server/marketing/ad-spend";
import { loadSavedDays } from "@/server/marketing/ad-spend-read";
import { CampaignError, createCampaign, setCampaignActive } from "@/server/marketing/campaigns";
import { appDb, dataSource } from "@/server/repositories";
import { isCalendarDay } from "@/features/finance/opening-cash";
import { parseCsvColumns, type CsvColumns } from "./ad-csv";
import {
  csvChannels,
  MAX_IMPORT_DAYS,
  type CsvChannel,
  type SpendDay,
  type SpendEntry,
  type SpendForm,
  type SpendFormErrors,
} from "./ad-spend";
import type { CampaignForm, CampaignFormErrors } from "./campaign-logic";

type Refused =
  | { status: "invalid"; errors: CampaignFormErrors }
  | { status: "not_found" | "unchanged" | "demo" | "signed_out" | "forbidden" | "error" };
export type CreateCampaignResult = { status: "ok"; id: string } | Refused;
export type CampaignActiveResult = { status: "ok" } | Refused;

/** Who may change Marketing, or the refusal the screen shows. */
async function editor(): Promise<
  { viewer: SignedInViewer } | { status: "demo" | "signed_out" | "forbidden" }
> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("marketing", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  return viewer ? { viewer } : { status: "signed_out" };
}

async function act<T>(
  what: string,
  work: (actorId: string, tx: DbExecutor, audit: AuditRecorder) => Promise<T>,
): Promise<{ ok: T } | Refused> {
  const found = await editor();
  if (!("viewer" in found)) return found;
  const { viewer } = found;
  const { personId } = viewer;
  try {
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    return { ok: await withAudit(await appDb(), context, (tx, audit) => work(personId, tx, audit)) };
  } catch (error) {
    // The spend actions answer these in their own words.
    if (error instanceof SpendError) throw error;
    if (error instanceof CampaignError) {
      if (error.code === "INVALID") return { status: "invalid", errors: error.errors };
      return { status: error.code.toLowerCase() as "forbidden" | "not_found" | "unchanged" };
    }
    console.error(`[marketing] ${what} failed:`, errorLabel(error));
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
  const result = await act("campaign create", (actorId, tx, audit) =>
    createCampaign(tx, audit, actorId, parsed.data),
  );
  return "ok" in result ? { status: "ok", id: result.ok.id } : result;
}

/** «Закрыть кампанию» and «Открыть снова». */
export async function setCampaignActiveAction(id: string, active: boolean): Promise<CampaignActiveResult> {
  const parsed = z.object({ id: z.string().max(64), active: z.boolean() }).safeParse({ id, active });
  if (!parsed.success) return { status: "error" };
  const result = await act("campaign open/close", (actorId, tx, audit) =>
    setCampaignActive(tx, audit, actorId, parsed.data.id, parsed.data.active),
  );
  return "ok" in result ? { status: "ok" } : result;
}

type SpendRefused = { status: "not_found" | "unchanged" | "demo" | "signed_out" | "forbidden" | "error" };
export type SaveSpendResult =
  | { status: "ok" }
  | { status: "invalid"; errors: SpendFormErrors }
  /** The day changed since the form showed it; `current` is how it is saved now. */
  | { status: "stale"; current: SpendDay | null }
  | SpendRefused;
export type SavedSpendResult = { status: "ok"; days: SpendDay[] } | SpendRefused;
export type ImportSpendResult =
  { status: "ok"; saved: number; unchanged: number } | { status: "invalid" | "stale" } | SpendRefused;

const spendInput = z
  .object({
    campaignId: z.string().max(64),
    date: z.string().max(20),
    spend: z.string().max(40),
    impressions: z.string().max(20),
    clicks: z.string().max(20),
    conversations: z.string().max(20),
  })
  .strict();
const version = z.number().int().positive().nullable();

/** «Внести расход»: one day of one campaign; `seen` is the version the form showed, null for a new day. */
export async function saveSpendAction(form: SpendForm, seen: number | null): Promise<SaveSpendResult> {
  const parsed = z.object({ form: spendInput, seen: version }).safeParse({ form, seen });
  if (!parsed.success) return { status: "error" };
  try {
    const result = await act("ad spend save", (actorId, tx, audit) =>
      saveSpendDay(tx, audit, actorId, parsed.data.form, parsed.data.seen),
    );
    if ("ok" in result) return { status: "ok" };
    // `act` answers "invalid" for a campaign form only.
    return result.status === "invalid" ? { status: "error" } : result;
  } catch (error) {
    if (!(error instanceof SpendError)) throw error;
    if (error.code === "INVALID") return { status: "invalid", errors: error.errors };
    if (error.code === "STALE") return { status: "stale", current: error.current };
    return { status: error.code === "NOT_FOUND" ? "not_found" : "unchanged" };
  }
}

const count = z.number().int().nonnegative().nullable();
const entryInput = z
  .object({
    // The demo's ids are codes; the service refuses an id that no campaign has.
    campaignId: z.string().max(64),
    date: z.string().max(10),
    spendCents: z.number().int().nonnegative(),
    impressions: count,
    clicks: count,
    conversations: count,
  })
  .strict();
const keyInput = entryInput.pick({ campaignId: true, date: true });

/** What is already saved for the days of a CSV, for its preview. */
export async function savedSpendAction(
  keys: Pick<SpendEntry, "campaignId" | "date">[],
): Promise<SavedSpendResult> {
  const parsed = z.array(keyInput).min(1).max(MAX_IMPORT_DAYS).safeParse(keys);
  if (!parsed.success || !parsed.data.every(({ date }) => isCalendarDay(date))) return { status: "error" };
  const found = await editor();
  if (!("viewer" in found)) return found;
  const { role, personId } = found.viewer;
  try {
    const days = await withRowScope(await appDb(), rowScopeOf({ role, personId }), (tx) =>
      loadSavedDays(tx, parsed.data),
    );
    return { status: "ok", days };
  } catch (error) {
    console.error("[marketing] ad spend read failed:", errorLabel(error));
    return { status: "error" };
  }
}

/** «Загрузить CSV»: every day of the preview, or none. */
export async function importSpendAction(
  channel: CsvChannel,
  columns: CsvColumns,
  entries: (SpendEntry & { seen: number | null })[],
): Promise<ImportSpendResult> {
  const parsed = z
    .object({
      channel: z.enum(csvChannels),
      entries: z
        .array(entryInput.extend({ seen: version }))
        .min(1)
        .max(MAX_IMPORT_DAYS),
    })
    .safeParse({ channel, entries });
  const csvColumns = parseCsvColumns(columns);
  if (!parsed.success || !csvColumns) return { status: "invalid" };
  try {
    const result = await act("ad spend import", (actorId, tx, audit) =>
      importSpend(tx, audit, actorId, parsed.data.channel, csvColumns, parsed.data.entries),
    );
    return "ok" in result
      ? { status: "ok", ...result.ok }
      : result.status === "invalid"
        ? { status: "invalid" }
        : result;
  } catch (error) {
    if (!(error instanceof SpendError)) throw error;
    return { status: error.code.toLowerCase() as "invalid" | "not_found" | "stale" | "unchanged" };
  }
}
