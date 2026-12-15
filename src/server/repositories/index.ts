/**
 * Where the screens' data comes from (B-06a). `CP_DATA_SOURCE=db` reads
 * PostgreSQL as the app's own login (APP_DATABASE_URL, B-03); anything else
 * reads the demo set, so the prototype, the e2e tests and a PC without Docker
 * keep working. Screens never import `src/demo/` data directly for the
 * sections moved here: Orders, Clients, Quotes, Jobs (B-06a), Finance, Goals,
 * Team and Partners (B-06b); B-06c moves the rest.
 */
import { connection } from "next/server";
import type { Database } from "@/db/client";
import { AccessDenied } from "@/server/access/errors";
import { rowScopeOf, type RowScope } from "@/server/access/rows";
import { requestAccess } from "@/server/access/session";
import { assertAppRole, createAppDb } from "@/server/db";
import { dbRepositories } from "./db";
import { demoRepositories } from "./demo";
import type { DataSource, Repositories } from "./types";

export type { DataSource, Repositories } from "./types";

/** The configured source: "db" only when `CP_DATA_SOURCE=db`. */
export function dataSource(env: Record<string, string | undefined> = process.env): DataSource {
  return env.CP_DATA_SOURCE?.trim().toLowerCase() === "db" ? "db" : "demo";
}

// One pool per server process; kept on globalThis so dev reloads do not open new ones.
const globalPool = globalThis as typeof globalThis & { __cpAppDb?: Promise<Database> };

/**
 * The app's database pool (APP_DATABASE_URL), opened on first use. The first
 * call checks that the login cannot rewrite the journal (`assertAppRole`); if
 * the check fails (wrong login, database down), the pool is closed and the
 * next call tries again.
 */
export function appDb(): Promise<Database> {
  globalPool.__cpAppDb ??= (async () => {
    const db = createAppDb();
    try {
      await assertAppRole(db);
      return db;
    } catch (error) {
      globalPool.__cpAppDb = undefined;
      await db.$client.end();
      throw error;
    }
  })();
  return globalPool.__cpAppDb;
}

/**
 * The rows of the person signed in to this request (B-11). With the database
 * the demo sign-in is refused (ADR 0010), so there is always a session here
 * once the page's gate let the request through; without one the read stops.
 */
export async function requestRowScope(): Promise<RowScope> {
  const access = await requestAccess();
  if (access.mode !== "real" || !access.viewer) throw new AccessDenied(401);
  return rowScopeOf(access.viewer);
}

/**
 * The repositories of the configured source. With the database the page is
 * rendered per request (data changes), so the call waits for a request first,
 * and every read is limited to the signed-in person's rows (B-11); the demo
 * set stays static and prerendered.
 */
export async function repositories(): Promise<Repositories> {
  if (dataSource() === "demo") return demoRepositories;
  await connection();
  return dbRepositories(await appDb(), await requestRowScope());
}
