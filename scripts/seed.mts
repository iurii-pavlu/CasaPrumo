/**
 * Loads the Phase A demo set into an empty database (B-04):
 *   npm run db:up && npm run db:migrate && npm run db:seed
 * Reads DATABASE_URL from the environment, else from .env. All of it in one
 * transaction: on any error nothing is written. Refuses a database that
 * already has data, so it never doubles or overwrites anything. To start
 * over locally, recreate the database (that deletes data: your call).
 * Plain Node with scripts/ts-paths.mts, works on Windows.
 */
import { existsSync } from "node:fs";
import { createDb } from "@/db/client";
import { seedDemo } from "@/db/seed/demo";

if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Run `npm run db:up` once: it creates .env with it.");
  process.exit(1);
}

const db = createDb(url, 1);
try {
  const counts = await db.transaction((tx) => seedDemo(tx));
  console.log("Demo data loaded:", counts);
} catch (error) {
  console.error("Seed failed; nothing was written.\n", error);
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
