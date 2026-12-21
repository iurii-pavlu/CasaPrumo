import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/server/audit";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { HostReading } from "@/server/server-health/host";
import { collectServerMetrics, rollupServerMetrics } from "@/server/server-health/metrics";
import { asOwner, inWorld } from "../installer/world";

// B-44a on a real PostgreSQL, as the app role with row-level security: the
// minute job stores the host's and the database's numbers once per minute,
// alerts the owner once when the disk runs short (and not again within 6
// hours), the hourly rollup averages finished hours and removes old rows, and
// only the owner and the server read the table.

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const host = (patch: Partial<HostReading> = {}): HostReading => ({
  load1X100: 42,
  load5X100: 38,
  load15X100: 30,
  cores: 4,
  memUsedMib: 3174,
  memTotalMib: 8192,
  swapUsedMib: 0,
  swapTotalMib: 2048,
  diskUsedMib: 19_456,
  diskTotalMib: 81_920,
  uptimeSeconds: 86_400,
  ...patch,
});

const alertsQueued = (tx: DbExecutor) =>
  rows<{ entity_id: string; urgent: boolean; texts: { ru: string } }>(
    tx,
    sql`select entity_id, urgent, texts from notification_outbox where event_type = 'serverHealth' order by created_at`,
  );

describe("server health (B-44a)", () => {
  it("stores one row a minute with the database's own numbers", async () => {
    await inWorld(async (tx) => {
      const now = new Date("2026-12-21T15:00:20Z");
      const { row, alerts } = await collectServerMetrics(tx, host(), now);
      expect(alerts).toEqual([]);
      expect(row).toMatchObject({ resolution: "minute", load1X100: 42, cores: 4, memUsedMib: 3174 });
      expect(row.ts.toISOString()).toBe("2026-12-21T15:00:00.000Z");
      expect(row.dbSizeMib).toBeGreaterThan(0);
      expect(row.dbConnections).toBeGreaterThan(0);

      // The same minute again replaces the row.
      await collectServerMetrics(tx, host({ load1X100: 50 }), new Date("2026-12-21T15:00:50Z"));
      const stored = await rows<{ n: number; load: number }>(
        tx,
        sql`select count(*)::int as n, max(load1_x100) as load from server_metrics where resolution = 'minute'`,
      );
      expect(stored[0]).toEqual({ n: 1, load: 50 });
    });
  });

  it("alerts the owner once when the disk runs short, again only after 6 hours", async () => {
    await inWorld(async (tx) => {
      const full = host({ diskUsedMib: 72_704, diskTotalMib: 81_920 });
      const first = await collectServerMetrics(tx, full, new Date("2026-12-21T15:00:00Z"));
      expect(first.alerts).toEqual(["disk"]);
      const next = await collectServerMetrics(tx, full, new Date("2026-12-21T15:01:00Z"));
      expect(next.alerts).toEqual([]);
      const later = await collectServerMetrics(tx, full, new Date("2026-12-21T21:01:00Z"));
      expect(later.alerts).toEqual(["disk"]);

      const queued = await alertsQueued(tx);
      expect(queued.length).toBeGreaterThanOrEqual(2);
      expect(queued.every((q) => q.entity_id === "disk" && q.urgent)).toBe(true);
      expect(queued[0]!.texts.ru).toContain("мало места на диске, свободно 11% (9,0 ГБ)");
    });
  });

  it("averages finished hours and removes old rows", async () => {
    await inWorld(async (tx) => {
      await collectServerMetrics(tx, host({ load1X100: 10 }), new Date("2026-12-21T14:10:00Z"));
      await collectServerMetrics(tx, host({ load1X100: 30 }), new Date("2026-12-21T14:50:00Z"));
      // A minute 31 days old and an hour 366 days old.
      await asOwner(tx, () =>
        tx.execute(sql`insert into server_metrics (resolution, ts) values
          ('minute', '2026-11-20T10:00:00Z'), ('hour', '2025-12-20T10:00:00Z')`),
      );
      const result = await rollupServerMetrics(tx, new Date("2026-12-21T15:05:00Z"));
      expect(result.hours).toBe(1);
      expect(result.removed).toBe(2);
      const hour = await rows<{ samples: number; load: number }>(
        tx,
        sql`select samples, load1_x100 as load from server_metrics where resolution = 'hour' and ts = '2026-12-21T14:00:00Z'`,
      );
      expect(hour).toEqual([{ samples: 2, load: 20 }]);
    });
  });

  it("is read by the owner and the server only", async () => {
    await inWorld(async (tx) => {
      await collectServerMetrics(tx, host(), new Date("2026-12-21T15:00:00Z"));
      const people = await rows<{ id: string; role: string }>(
        tx,
        sql`select distinct on (role) id, role from users where status = 'active' order by role, created_at`,
      );
      for (const person of people) {
        await setRowScope(tx, rowScopeOf({ role: person.role as "owner", personId: person.id }));
        const { rows: seen } = await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from server_metrics`,
        );
        expect(seen[0]!.n, person.role).toBe(person.role === "owner" ? 1 : 0);
      }
    });
  });
});
