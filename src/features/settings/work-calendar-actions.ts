"use server";

/**
 * Server actions of Settings → «Компания» → «Рабочие часы» and «Праздники» (C-02). With the
 * database the owner's change is stored as the next version of its setting and journalled; in the
 * demo they answer "demo" and nothing is kept.
 */
import { headers } from "next/headers";
import { z } from "zod";
import type { HolidayChange, HolidayChangeError, HolidaySettings } from "@/lib/holidays";
import { weekdays, type WorkingHours } from "@/lib/working-time";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { appDb, dataSource } from "@/server/repositories";
import { CompanySettingsError } from "@/server/settings";
import { changeHolidays, HolidayChangeRefused, saveWorkingHours } from "@/server/settings/work-calendar";
import { parseHoursDraft, type HoursChange, type HoursDraft, type HoursErrors } from "./work-calendar-logic";

type Refusal = { status: "unchanged" | "demo" | "signed_out" | "forbidden" | "error" };
export type HoursSaveResult =
  | { status: "ok"; hours: WorkingHours; changes: HoursChange[] }
  | { status: "invalid"; errors: HoursErrors }
  | Refusal;
export type HolidayChangeActionResult =
  { status: "ok"; holidays: HolidaySettings } | { status: "invalid"; error: HolidayChangeError } | Refusal;

/** Runs the owner's save in one journalled transaction; a refusal comes back as its status. */
async function ownerSave<T>(
  work: (tx: DbExecutor, audit: AuditRecorder, personId: string) => Promise<T>,
): Promise<{ saved: T } | Refusal> {
  let viewer;
  try {
    viewer = await authorize("settings", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return { status: "signed_out" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    return { saved: await withAudit(db, context, (tx, audit) => work(tx, audit, viewer.personId)) };
  } catch (error) {
    if (error instanceof HolidayChangeRefused) throw error;
    if (error instanceof CompanySettingsError && error.code !== "INVALID")
      return { status: error.code === "UNCHANGED" ? "unchanged" : "forbidden" };
    console.error("[settings] work calendar save failed:", errorLabel(error));
    return { status: "error" };
  }
}

// What the forms send: strings of bounded size, nothing else.
const time = z.string().max(10);
const hoursInput = z
  .object(
    Object.fromEntries(
      weekdays.map((d) => [d, z.object({ open: z.boolean(), from: time, to: time }).strict()]),
    ),
  )
  .strict();
const holidayInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("work"), id: z.string().max(80), working: z.boolean() }).strict(),
  z.object({ type: z.literal("remove"), id: z.string().max(80) }).strict(),
  z
    .object({
      type: z.literal("add"),
      date: z.string().max(10),
      scope: z.string().max(60),
      name: z.string().max(200),
    })
    .strict(),
]);

/** Saves the form of «Рабочие часы». */
export async function saveWorkingHoursAction(draft: HoursDraft): Promise<HoursSaveResult> {
  if (dataSource() !== "db") return { status: "demo" };
  const input = hoursInput.safeParse(draft);
  if (!input.success) return { status: "error" };
  const parsed = parseHoursDraft(input.data as HoursDraft);
  if (!parsed.ok) return { status: "invalid", errors: parsed.errors };
  const result = await ownerSave((tx, audit, personId) =>
    saveWorkingHours(tx, audit, personId, parsed.value),
  );
  return "saved" in result ? { status: "ok", hours: parsed.value, changes: result.saved } : result;
}

/** One tap in «Праздники»: work on an official day or not, add or remove a day of the owner's. */
export async function changeHolidaysAction(change: HolidayChange): Promise<HolidayChangeActionResult> {
  if (dataSource() !== "db") return { status: "demo" };
  const input = holidayInput.safeParse(change);
  if (!input.success) return { status: "error" };
  try {
    const result = await ownerSave((tx, audit, personId) => changeHolidays(tx, audit, personId, input.data));
    return "saved" in result ? { status: "ok", holidays: result.saved } : result;
  } catch (error) {
    if (error instanceof HolidayChangeRefused) return { status: "invalid", error: error.reason };
    throw error;
  }
}
