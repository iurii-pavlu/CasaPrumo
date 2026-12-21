/**
 * Database access for the server (services, jobs, tests). Screens are wired to
 * it in B-06; until then nothing in the app imports this module.
 */
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema> & { $client: Pool };

/** A pool on `url` (DATABASE_URL). The caller ends it with `db.$client.end()`. */
export function createDb(url: string, max = 10): Database {
  if (!url) throw new Error("DATABASE_URL is empty: run `npm run db:up` once to create .env");
  const pool = new Pool({ connectionString: url, max });
  // An idle connection the database closed (a restart, or a cloud database that went to sleep,
  // as Neon on the Vercel test deployment) must not stop the process: the pool drops it and the
  // next query opens a new one. Without a listener node-postgres rethrows it as uncaught.
  pool.on("error", (error) => {
    console.warn(`[db] an idle connection was closed: ${error.message}`);
  });
  return drizzle({ client: pool, schema });
}
