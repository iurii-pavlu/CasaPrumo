"use server";

/**
 * Server actions of «Уведомления в Telegram» (Settings → «ИИ и уведомления»,
 * B-32b, docs/BACKEND.md §16.3). With the database each change is saved at
 * once as the signed-in owner and journalled in the same transaction; the
 * answer carries the rules and quiet hours as stored. In the demo the action
 * answers "demo" and the card keeps the change on the device, as in Phase A.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { deliveries } from "@/demo/settings";
import { AccessDenied, authorize, routeActor, type SignedInViewer } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import {
  NotificationSettingsError,
  saveNotificationRule,
  saveQuietHours,
  type QuietHours,
} from "@/server/notifications";
import { appDb, dataSource } from "@/server/repositories";
import { loadNotificationScreen, type NotificationScreen } from "@/server/settings";

export type NotificationActionResult =
  | { status: "ok"; screen: NotificationScreen }
  | { status: "demo" | "signed_out" | "forbidden" | "invalid" | "unchanged" | "error" };

type Save = (
  tx: Parameters<Parameters<typeof withAudit>[2]>[0],
  audit: Parameters<Parameters<typeof withAudit>[2]>[1],
  personId: string,
) => Promise<unknown>;

async function asOwner(save: Save): Promise<NotificationActionResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer: SignedInViewer | null;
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
    await withAudit(db, context, (tx, audit) => save(tx, audit, viewer.personId));
    return { status: "ok", screen: await loadNotificationScreen(db, viewer) };
  } catch (error) {
    if (error instanceof NotificationSettingsError) {
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      if (error.code === "INVALID") return { status: "invalid" };
      if (error.code === "UNCHANGED") return { status: "unchanged" };
    }
    console.error("[settings] notification save failed:", errorLabel(error));
    return { status: "error" };
  }
}

const ruleInput = z
  .object({
    event: z.string().max(40),
    enabled: z.boolean().optional(),
    delivery: z.enum(deliveries as [string, ...string[]]).optional(),
    at: z.string().max(20).nullable().optional(),
  })
  .strict();

/** One row of the card: on/off, how often, when. */
export async function saveNotificationRuleAction(input: {
  event: string;
  enabled?: boolean;
  delivery?: string;
  at?: string | null;
}): Promise<NotificationActionResult> {
  const parsed = ruleInput.safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  const { event, ...patch } = parsed.data;
  return asOwner((tx, audit, personId) =>
    saveNotificationRule(tx, audit, personId, event, patch as Parameters<typeof saveNotificationRule>[4]),
  );
}

const quietInput = z.object({ from: z.string().max(5), to: z.string().max(5) }).strict();

/** The quiet hours (non-urgent messages wait for their end). */
export async function saveQuietHoursAction(input: QuietHours): Promise<NotificationActionResult> {
  const parsed = quietInput.safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  return asOwner((tx, audit, personId) => saveQuietHours(tx, audit, personId, parsed.data));
}
