/**
 * Applies the migrations in drizzle/ to DATABASE_URL (B-02):
 *   npm run db:migrate
 * Reads DATABASE_URL from the environment, else from .env (created by `npm run db:up`).
 * Applied migrations are skipped, so running it again changes nothing. Forward-only:
 * there are no down migrations (docs/plans/phase-b.md). Plain Node, works on Windows.
 */
import { existsSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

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
} finally {
  await pool.end();
}
