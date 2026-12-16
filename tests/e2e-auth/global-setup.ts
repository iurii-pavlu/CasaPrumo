import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { Client } from "pg";

export const E2E_PASSWORD = "e2e-only-password-1";
const PEOPLE = ["mestre@casaprumo.example", "iurii@casaprumo.example"];

/**
 * Before the real sign-in tests: both test people get a known password
 * (through the same command the owner uses, `npm run auth:set-password`) and
 * no authenticator (`npm run auth:reset-2fa`, so the first sign-in sets one up),
 * the test addresses' rate-limit windows are emptied and old mail is removed,
 * so the run can repeat on a developer's PC.
 */
export default async function globalSetup() {
  if (!process.env.APP_DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  for (const email of PEOPLE) {
    execFileSync(
      process.execPath,
      ["--import", "./scripts/ts-paths.mts", "scripts/set-password.mts", email],
      {
        input: `${E2E_PASSWORD}\n`,
        stdio: ["pipe", "inherit", "inherit"],
      },
    );
    execFileSync(process.execPath, ["--import", "./scripts/ts-paths.mts", "scripts/reset-2fa.mts", email], {
      stdio: ["ignore", "inherit", "inherit"],
    });
  }
  const client = new Client({ connectionString: process.env.APP_DATABASE_URL });
  await client.connect();
  await client.query("delete from auth_rate_limits where key like '%:203.0.113.%'");
  // The per-account windows of the two test people (B-09): wrong codes in an earlier run.
  await client.query(
    `delete from auth_rate_limits where key in
       (select '2fa-user:' || id::text from users where email = any($1)
        union all select 'password-user:' || id::text from users where email = any($1)
        union all select 'login-email:' || encode(sha256(convert_to(e, 'UTF8')), 'hex') from unnest($1::text[]) e)`,
    [PEOPLE],
  );
  await client.end();
  rmSync("test-results/mail-outbox", { recursive: true, force: true });
}
