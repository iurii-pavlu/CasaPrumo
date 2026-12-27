import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import type { AgentHealth } from "@/server/updater/agent";
import { reportRestart } from "@/server/updater/service";
import { appDatabaseUrl, databaseUrl } from "../db/helpers";

// B-43b-3 under real concurrency (#165 review, U3): the minute job and the request loop can
// both sync right after a restart. Each call is its own committed transaction on the app
// login, so only the lock on the restart's row keeps the owner from being told twice.
// A scratch database, dropped at the end, because these transactions commit.

const name = `casaprumo_b43_${randomBytes(4).toString("hex")}`;
const scratchUrl = (base: string) => {
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.toString();
};

const ownerPool = new pg.Pool({ connectionString: databaseUrl(), max: 1 });
let scratchOwner: pg.Pool;
let scratchApp: pg.Pool;

const NOW = new Date("2026-12-22T07:30:00Z");

const health: AgentHealth = {
  agentVersion: "2",
  version: "0.4.0",
  containers: ["postgres", "backup-agent", "storage", "app", "worker", "caddy", "migrate"].map((service) => ({
    service,
    state: service === "migrate" ? "exited" : "running",
    health: ["postgres", "backup-agent", "storage", "app"].includes(service) ? "healthy" : null,
  })),
  certificate: null,
  reboot: { required: false, packages: [] },
  busy: false,
};

beforeAll(async () => {
  await ownerPool.query(`create database ${name}`);
  scratchOwner = new pg.Pool({ connectionString: scratchUrl(databaseUrl()), max: 2 });
  scratchOwner.on("error", () => {});
  const owner = drizzle({ client: scratchOwner, schema });
  await migrate(owner, { migrationsFolder: "drizzle" });
  await owner.transaction(async (tx) => {
    await seedDemo(tx);
    // Asked 20 minutes ago; the server's own minute says it started again 5 minutes ago.
    await tx.execute(
      sql`insert into update_runs (run_id, kind, started_at, ended_at, outcome, migrated)
          values ('reboot-concurrency01', 'reboot', ${new Date(NOW.getTime() - 20 * 60_000)}, ${new Date(NOW.getTime() - 20 * 60_000)}, 'scheduled', false)`,
    );
    await tx.execute(
      sql`insert into server_metrics (resolution, ts, uptime_seconds) values ('minute', ${new Date(NOW.getTime() - 60_000)}, 240)`,
    );
  });
  scratchApp = new pg.Pool({ connectionString: scratchUrl(appDatabaseUrl()), max: 8 });
  scratchApp.on("error", () => {});
}, 120_000);

afterAll(async () => {
  await scratchApp?.end();
  await scratchOwner?.end();
  await ownerPool.query(`drop database if exists ${name} with (force)`);
  await ownerPool.end();
});

describe("the report after a restart under concurrency (B-43b-3)", () => {
  it("two syncs at the same moment tell the owner once", async () => {
    const app = drizzle({ client: scratchApp, schema });
    const results = await Promise.all(Array.from({ length: 6 }, () => reportRestart(app, health, NOW)));
    expect(results.filter((r) => r === "healthy")).toHaveLength(1);
    const { rows: told } = await scratchOwner.query(
      `select count(distinct entity_id)::int as restarts, count(*)::int as rows
         from notification_outbox where entity_type = 'server_restart'`,
    );
    expect(told[0].restarts).toBe(1);
    const { rows: journal } = await scratchOwner.query(
      `select count(*)::int as n from audit_events where action = 'server_restart_healthy'`,
    );
    expect(journal[0].n).toBe(1);
  });
});
