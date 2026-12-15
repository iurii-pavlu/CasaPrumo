/**
 * Clears a person's 2FA from the server's console (B-09, docs/RUNBOOK_2FA.md):
 *   npm run auth:reset-2fa -- iurii@casaprumo.example
 * For the owner who lost the phone with Google Authenticator and the backup
 * codes. The person is signed out everywhere; at the next sign-in (password
 * as before) the panel shows how to set up Google Authenticator again. Journalled as
 * `two_factor_reset`. Connects as the app's own login (APP_DATABASE_URL from
 * the environment, else from .env). Plain Node with scripts/ts-paths.mts,
 * works on Windows.
 */
import { existsSync } from "node:fs";
import { assertAppRole, createAppDb } from "@/server/db";
import { resetTwoFactorFromConsole } from "@/server/auth/admin";

if (!process.env.APP_DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
const email = process.argv[2];
if (!email) {
  console.error("Usage: npm run auth:reset-2fa -- <e-mail>");
  process.exit(1);
}

const db = createAppDb();
try {
  await assertAppRole(db);
  const result = await resetTwoFactorFromConsole(db, email);
  if (result.status === "ok")
    console.log(
      `2FA cleared for ${result.name}; signed out on ${result.endedSessions} device(s). ` +
        "At the next sign-in the panel shows how to set up Google Authenticator again.",
    );
  else {
    console.error(`No account with the e-mail ${email}. Nothing changed.`);
    process.exitCode = 1;
  }
} finally {
  await db.$client.end();
}
