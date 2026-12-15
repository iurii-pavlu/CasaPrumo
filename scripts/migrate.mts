/**
 * Applies the migrations in drizzle/ to DATABASE_URL (B-02):
 *   npm run db:migrate
 * Reads DATABASE_URL from the environment, else from .env (created by `npm run db:up`).
 * Applied migrations are skipped, so running it again changes nothing. Forward-only:
 * there are no down migrations (docs/plans/phase-b.md). Plain Node, works on Windows.
 *
 * Then it installs or upgrades the background job tables (pg-boss, B-07) in their own schema
 * `pgboss` and gives the app role `casaprumo_app` read/write on them, so the worker runs without
 * the right to create tables. pg-boss versions its own schema; nothing of it is in drizzle/.
 */
import { existsSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { PgBoss } from "pg-boss";

/** Same name as JOBS_SCHEMA in src/server/jobs/types.ts. */
const JOBS_SCHEMA = "pgboss";

if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Run `npm run db:up` once: it creates .env with it.");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  await migrate(drizzle({ client: pool }), { migrationsFolder: "drizzle" });
  console.log("Database is up to date.");
} catch (error) {
  console.error(
    "Migration failed; this run applied nothing (all pending migrations run in one transaction).\n",
    error,
  );
  process.exitCode = 1;
}

if (!process.exitCode) {
  try {
    await installJobTables(url, pool);
    console.log("Job tables are up to date.");
  } catch (error) {
    console.error("Installing the background job tables (pg-boss) failed.\n", error);
    process.exitCode = 1;
  }
}
await pool.end();

async function installJobTables(connectionString: string, client: pg.Pool) {
  // start() with migrate on (the default) creates the schema or brings it to this pg-boss version.
  const boss = new PgBoss({
    connectionString,
    schema: JOBS_SCHEMA,
    max: 1,
    supervise: false,
    schedule: false,
    registerInstance: false,
  });
  boss.on("error", (error) => console.error(error));
  await boss.start();
  await boss.stop({ graceful: false });

  // casaprumo_app comes from drizzle/0002; the grants repeat harmlessly on every run.
  for (const sql of [
    `GRANT USAGE ON SCHEMA ${JOBS_SCHEMA} TO casaprumo_app`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${JOBS_SCHEMA} TO casaprumo_app`,
    `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA ${JOBS_SCHEMA} TO casaprumo_app`,
    `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${JOBS_SCHEMA} TO casaprumo_app`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${JOBS_SCHEMA} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO casaprumo_app`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${JOBS_SCHEMA} GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO casaprumo_app`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${JOBS_SCHEMA} GRANT EXECUTE ON FUNCTIONS TO casaprumo_app`,
  ]) {
    await client.query(sql);
  }
}
