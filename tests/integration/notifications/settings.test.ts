import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AuditEventInput, DbExecutor } from "@/server/audit";
import { queueNotification } from "@/server/notifications/outbox";
import {
  loadNotificationSettings,
  NotificationSettingsError,
  saveNotificationRule,
  saveQuietHours,
} from "@/server/notifications/settings";
import { setRowScope, systemScope } from "@/server/access/rows";
import { asOwner, inWorld } from "../installer/world";

// B-32b on a real PostgreSQL, as the app role with row-level security: the
// owner's edits of Settings → «Уведомления в Telegram» are stored (one row per
// event, the quiet hours as the next version of a setting), journalled, and
// used by the queue; nobody else may edit, and the server's own alerts and
// times the screen does not offer are refused.

const sp = (local: string) => new Date(`${local}-03:00`);

async function personOf(tx: DbExecutor, role: string): Promise<string> {
  return asOwner(tx, async () => {
    const { rows } = await tx.execute<{ id: string }>(
      sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
    );
    return rows[0]!.id;
  });
}

function recorder() {
  const entries: AuditEventInput[] = [];
  return { entries, audit: { record: (e: AuditEventInput) => void entries.push(e) } };
}

const texts = { ru: "Casa Prumo: тест.", "pt-BR": "Casa Prumo: teste." };

async function clean(tx: DbExecutor) {
  await asOwner(tx, async () => {
    await tx.execute(sql`delete from notification_outbox`);
    await tx.execute(sql`delete from notification_rules`);
    await tx.execute(sql`delete from settings where key = 'notifications.quiet_hours'`);
  });
}

describe("Notification settings (B-32b)", () => {
  it("stores the owner's rule, journals it, and the queue follows it", async () => {
    await inWorld(async (tx) => {
      await clean(tx);
      const owner = await personOf(tx, "owner");
      const { entries, audit } = recorder();

      const daily = await saveNotificationRule(tx, audit, owner, "newLead", {
        delivery: "daily",
        at: "08:00",
      });
      expect(daily).toMatchObject({ event: "newLead", enabled: true, delivery: "daily", at: "08:00" });
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        section: "settings",
        action: "update",
        entityType: "notification_rule",
        entityId: "newLead",
      });
      expect(entries[0].summaryRu).toBe("Уведомление «newLead»: сразу → раз в день (08:00)");

      // The queue uses the stored rule: a lead at 10:00 waits for tomorrow 08:00.
      const queued = await queueNotification(
        tx,
        { event: "newLead", entityType: "lead", entityId: "l-1", texts },
        sp("2026-12-21T10:00:00"),
      );
      expect(queued.queued).toBeGreaterThanOrEqual(1);
      const due = await asOwner(tx, async () => {
        const { rows } = await tx.execute<{ due_at: Date }>(
          sql`select due_at from notification_outbox where entity_id = 'l-1' limit 1`,
        );
        return new Date(rows[0].due_at);
      });
      expect(due).toEqual(sp("2026-12-22T08:00:00"));

      // Switched off: nothing is queued.
      await saveNotificationRule(tx, audit, owner, "newLead", { enabled: false });
      const off = await queueNotification(
        tx,
        { event: "newLead", entityType: "lead", entityId: "l-2", texts },
        sp("2026-12-21T10:00:00"),
      );
      expect(off).toEqual({ queued: 0, deduped: 0, disabled: true });

      await setRowScope(tx, systemScope);
      const settings = await loadNotificationSettings(tx, new Date());
      expect(settings.rules.find((r) => r.event === "newLead")).toMatchObject({
        enabled: false,
        delivery: "daily",
        at: "08:00",
      });
      // The urgent mark and the recipients are not the screen's to change.
      expect(settings.rules.find((r) => r.event === "complaint")).toMatchObject({ urgent: true });
    });
  });

  it("refuses another role, the server's alerts, times the screen does not offer, and no change", async () => {
    await inWorld(async (tx) => {
      await clean(tx);
      const owner = await personOf(tx, "owner");
      const installer = await personOf(tx, "installer");
      const { entries, audit } = recorder();
      const code = (p: Promise<unknown>) =>
        p.then(
          () => "ok",
          (e: unknown) => (e instanceof NotificationSettingsError ? e.code : String(e)),
        );

      expect(await code(saveNotificationRule(tx, audit, installer, "newLead", { enabled: false }))).toBe(
        "FORBIDDEN",
      );
      expect(await code(saveNotificationRule(tx, audit, owner, "auditChainBroken", { enabled: false }))).toBe(
        "INVALID",
      );
      expect(await code(saveNotificationRule(tx, audit, owner, "nope", { enabled: false }))).toBe("INVALID");
      expect(
        await code(saveNotificationRule(tx, audit, owner, "newLead", { delivery: "daily", at: "03:17" })),
      ).toBe("INVALID");
      expect(await code(saveNotificationRule(tx, audit, owner, "newLead", { enabled: true }))).toBe(
        "UNCHANGED",
      );
      expect(await code(saveQuietHours(tx, audit, installer, { from: "22:00", to: "06:00" }))).toBe(
        "FORBIDDEN",
      );
      expect(await code(saveQuietHours(tx, audit, owner, { from: "22:30", to: "06:00" }))).toBe("INVALID");
      expect(await code(saveQuietHours(tx, audit, owner, { from: "06:00", to: "06:00" }))).toBe("INVALID");
      expect(await code(saveQuietHours(tx, audit, owner, { from: "21:00", to: "07:00" }))).toBe("UNCHANGED");
      expect(entries).toHaveLength(0);
    });
  });

  it("stores the quiet hours as the next version and the queue waits for their new end", async () => {
    await inWorld(async (tx) => {
      await clean(tx);
      const owner = await personOf(tx, "owner");
      const { entries, audit } = recorder();
      const at = sp("2026-12-20T12:00:00");
      await saveQuietHours(tx, audit, owner, { from: "22:00", to: "08:00" }, at);
      await saveQuietHours(tx, audit, owner, { from: "20:00", to: "09:00" }, at);
      expect(entries.map((e) => e.summaryRu)).toEqual([
        "Тихие часы уведомлений: 21:00–07:00 → 22:00–08:00",
        "Тихие часы уведомлений: 22:00–08:00 → 20:00–09:00",
      ]);
      const versions = await asOwner(tx, async () => {
        const { rows } = await tx.execute<{ version: number }>(
          sql`select version from settings where key = 'notifications.quiet_hours' order by version`,
        );
        return rows.map((r) => r.version);
      });
      expect(versions).toEqual([1, 2]);

      // A Pix at 20:30 is now inside quiet hours and waits for 09:00.
      await queueNotification(
        tx,
        { event: "pixReceived", entityType: "payment", entityId: "p-q", texts },
        sp("2026-12-21T20:30:00"),
      );
      const due = await asOwner(tx, async () => {
        const { rows } = await tx.execute<{ due_at: Date }>(
          sql`select due_at from notification_outbox where entity_id = 'p-q' limit 1`,
        );
        return new Date(rows[0].due_at);
      });
      expect(due).toEqual(sp("2026-12-22T09:00:00"));
    });
  });
});
