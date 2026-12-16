/**
 * Entry point of the sign-in for server actions (B-08): the dependencies of
 * the real sign-in, or null when the app runs the demo (config.ts).
 */
import { assertAppRole, createAppDb } from "../db";
import { realAuthEnv } from "./config";
import { createAuth } from "./instance";
import type { AuthDeps } from "./service";

export { authMode } from "./config";
export * from "./service";
export * from "./two-factor";
export * from "./account";
export * from "./invitations";
export { deviceLabel } from "./devices";
export { notifyNewDevice } from "./new-device-alert";

const globalKey = Symbol.for("casa-prumo.auth");
type Holder = { [globalKey]?: Promise<AuthDeps> };

/**
 * One pool and one Better Auth instance per server process (kept on
 * globalThis so the dev server's reloads do not open new pools). The pool
 * logs in as APP_DB_USER and is checked once with `assertAppRole`: the app
 * never signs people in as a role that could rewrite the journal.
 */
export async function authDeps(): Promise<AuthDeps | null> {
  const env = realAuthEnv();
  if (!env) return null;
  const holder = globalThis as Holder;
  holder[globalKey] ??= (async () => {
    const db = createAppDb(env.appDatabaseUrl);
    await assertAppRole(db);
    return { db, auth: createAuth(db, env), env };
  })().catch((error: unknown) => {
    delete holder[globalKey];
    throw error;
  });
  return holder[globalKey];
}
