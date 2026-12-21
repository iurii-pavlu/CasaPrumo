import { and, eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { loadMorningDigest, morningDigestText, saoPauloDay } from "@/server/digest/morning";
import { loadRule, queueNotification } from "@/server/notifications/outbox";
import { dueAt } from "@/server/notifications/rules";
import { loadQuietHours } from "@/server/notifications/settings";
import type { JobDefinition } from "./types";

/** The digest is built at most this long before the time its rule sends it. */
export const DIGEST_LEAD_MINUTES = 70;

export type DigestQueueResult =
  | { status: "queued"; day: string; dueAt: Date; queued: number }
  | { status: "disabled" | "not_yet" }
  | { status: "already"; day: string };

/**
 * BACKEND §4.6 (B-33): when the rule `morningDigest` (Settings → Notifications; default daily at
 * 07:00, owner) sends next within DIGEST_LEAD_MINUTES, builds the digest for that São Paulo day
 * and queues it once (`notification_outbox`, entity `digest` + the day). The dispatch job then
 * sends it at the rule's time in each owner's language. The owner may move the time or switch the
 * digest off: this follows. Idempotent: a day already queued is not queued again.
 */
export async function queueMorningDigest(db: DbExecutor, now: Date = new Date()): Promise<DigestQueueResult> {
  const plan = await db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    const rule = await loadRule(tx, "morningDigest");
    if (!rule.enabled) return { status: "disabled" as const };
    const slot = dueAt(rule, now, await loadQuietHours(tx, now));
    if (slot.getTime() - now.getTime() > DIGEST_LEAD_MINUTES * 60_000) return { status: "not_yet" as const };
    const day = saoPauloDay(slot);
    const [done] = await tx
      .select({ id: schema.notificationOutbox.id })
      .from(schema.notificationOutbox)
      .where(
        and(
          eq(schema.notificationOutbox.eventType, "morningDigest"),
          eq(schema.notificationOutbox.entityId, day),
        ),
      )
      .limit(1);
    if (done) return { status: "already" as const, day };
    return { status: "build" as const, day, slot };
  });
  if (plan.status !== "build") return plan;
  const digest = await loadMorningDigest(db, plan.slot);
  const result = await queueNotification(
    db,
    {
      event: "morningDigest",
      entityType: "digest",
      entityId: plan.day,
      texts: { ru: morningDigestText(digest, "ru"), "pt-BR": morningDigestText(digest, "pt-BR") },
    },
    now,
  );
  return { status: "queued", day: plan.day, dueAt: plan.slot, queued: result.queued };
}

/**
 * BACKEND §5 `morning_digest`: every hour at :50 it checks whether the digest is due within the
 * next 70 minutes (07:00 by default) and queues it once a day.
 */
export const morningDigest: JobDefinition = {
  name: "morning_digest",
  description: "Builds the owner's morning digest (template, no AI) and queues it for the rule's time",
  schedule: "50 * * * *",
  timeoutSeconds: 120,
  async run({ db }) {
    const result = await queueMorningDigest(db);
    if (result.status === "queued")
      console.log(JSON.stringify({ level: "info", msg: "morning digest queued", day: result.day }));
  },
};
