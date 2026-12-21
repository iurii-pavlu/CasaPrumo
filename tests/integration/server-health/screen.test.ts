import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/server/audit";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { HostReading } from "@/server/server-health/host";
import { collectServerMetrics } from "@/server/server-health/metrics";
import { loadServerHealth } from "@/server/repositories/db/server-health";
import { asOwner, inWorld } from "../installer/world";

// B-44b on a real PostgreSQL, as the app role: Settings → Server reads the
// newest minute, the last day in 15-minute steps and the alerts of 30 days,
// for the owner only; with no row yet it says so.

const host = (patch: Partial<HostReading> = {}): HostReading => ({
  load1X100: 200,
  load5X100: 150,
  load15X100: 100,
  cores: 4,
  memUsedMib: 4096,
  memTotalMib: 8192,
  swapUsedMib: 0,
  swapTotalMib: 0,
  diskUsedMib: 20_480,
  diskTotalMib: 81_920,
  uptimeSeconds: 2 * 86_400,
  ...patch,
});

const ownerOf = async (tx: DbExecutor) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ id: string }>(
      sql`select id from users where role = 'owner' and status = 'active' limit 1`,
    );
    return rows[0]!.id;
  });

describe("Settings → Server on the database (B-44b)", () => {
  it("says there is nothing yet before the first minute", async () => {
    await inWorld(async (tx) => {
      await setRowScope(tx, rowScopeOf({ role: "owner", personId: await ownerOf(tx) }));
      const live = await loadServerHealth(tx, new Date("2026-12-21T15:00:00Z"));
      expect(live).toMatchObject({ at: null, stale: true, now: null, incidents30d: 0, lastIncident: null });
      expect(live.day.every((p) => p.cpu === null)).toBe(true);
    });
  });

  it("shows the newest minute, the day in 15-minute steps and the last alert", async () => {
    await inWorld(async (tx) => {
      await collectServerMetrics(tx, host({ load1X100: 100 }), new Date("2026-12-21T14:31:00Z"));
      await collectServerMetrics(tx, host({ load1X100: 300 }), new Date("2026-12-21T14:32:00Z"));
      // A disk alert at 14:58.
      await collectServerMetrics(tx, host({ diskUsedMib: 72_704 }), new Date("2026-12-21T14:58:00Z"));

      const owner = await ownerOf(tx);
      await setRowScope(tx, rowScopeOf({ role: "owner", personId: owner }));
      const now = new Date("2026-12-21T15:00:30Z");
      const live = await loadServerHealth(tx, now);
      expect(live.at).toBe("2026-12-21T14:58:00.000Z");
      expect(live.stale).toBe(false);
      expect(live.now).toMatchObject({ cpuLoad: 2, cores: 4, memoryUsedMiB: 4096, diskUsedMiB: 72_704 });
      expect(live.now!.dbSizeMiB).toBeGreaterThan(0);

      // 24 hours in 15-minute steps, oldest first; 14:30–14:45 averages the load 25% and 75%.
      expect(live.day.length).toBeGreaterThanOrEqual(96);
      const step = live.day.find((p) => p.at === "2026-12-21T14:30:00.000Z")!;
      expect(step).toEqual({ at: "2026-12-21T14:30:00.000Z", cpu: 50, memory: 50, disk: 25 });
      expect(live.incidents30d).toBe(1);
      expect(live.lastIncident).toEqual({ kind: "disk", at: expect.stringMatching(/^2026-12-21T14:58/) });

      // Ten minutes later without a new row the numbers are stale.
      expect((await loadServerHealth(tx, new Date("2026-12-21T15:10:00Z"))).stale).toBe(true);

      // Anyone but the owner reads nothing.
      const { rows } = await asOwner(tx, () =>
        tx.execute<{ id: string }>(
          sql`select id from users where role = 'installer' and status = 'active' limit 1`,
        ),
      );
      await setRowScope(tx, rowScopeOf({ role: "installer", personId: rows[0]!.id }));
      expect((await loadServerHealth(tx, now)).now).toBeNull();
    });
  });
});
