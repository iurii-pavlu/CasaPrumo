import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import { loadDataSources } from "@/server/metrics/sources";
import { inWorld } from "../installer/world";
import { NOW, personOf, rows, week } from "./week";

// C-13 on a real PostgreSQL: what the freshness strip reads, for both people who open Metrics.

describe("freshness strip (C-13)", () => {
  it("reads the last spend, lead and good job run, the same for the owner and a manager", async () => {
    await inWorld(async (tx) => {
      await week(tx);
      await rows(tx, sql`update ad_spend_daily set updated_at = '2027-03-10T12:00:00Z'`);
      await rows(
        tx,
        sql`update leads set created_at = '2027-03-10T15:00:00Z' where first_message_at = '2027-03-10T15:00:00Z'`,
      );
      await rows(
        tx,
        sql`update leads set created_at = '2026-12-07T15:00:00Z' where first_message_at < '2027-03-10'`,
      );
      await rows(
        tx,
        sql`insert into job_runs (job, started_at, finished_at, status, error) values
              ('metric_events_sync', '2027-03-16T19:55:00Z', '2027-03-16T19:55:01Z', 'ok', null),
              ('metrics_refresh', '2027-03-15T10:00:00Z', '2027-03-15T10:00:02Z', 'ok', null),
              ('metrics_refresh', '2027-03-16T19:45:00Z', '2027-03-16T19:45:02Z', 'failed', 'test')`,
      );
      const read = async (role: "owner" | "manager", testDeployment = false) => {
        const personId = await personOf(tx, role);
        const found = await withRowScope(tx, rowScopeOf({ role, personId }), (sp) =>
          loadDataSources(sp, NOW, testDeployment),
        );
        return Object.fromEntries(found.map((s) => [s.id, s]));
      };
      const owner = await read("owner");
      // Campaigns of the week run; nothing was entered since 10/03.
      expect(owner.meta).toEqual({
        id: "meta",
        status: "stale",
        note: "typed",
        at: "2027-03-10T12:00:00.000Z",
        through: "2027-03-12",
      });
      expect(owner.whatsapp).toMatchObject({ note: "leads", at: "2027-03-10T15:00:00.000Z" });
      // The older of the two jobs, and only a run that went well: 34 hours ago.
      expect(owner.panel).toEqual({
        id: "panel",
        status: "stale",
        note: "synced",
        at: "2027-03-15T10:00:02.000Z",
      });
      expect(await read("manager")).toEqual(owner);
      expect((await read("owner", true)).panel).toEqual({ id: "panel", status: "waiting", note: "noJobs" });
    });
  });
});
