import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { Client } from "pg";

export const E2E_PASSWORD = "e2e-only-password-1";
const PEOPLE = ["mestre@casaprumo.example", "iurii@casaprumo.example"];

/**
 * Before the real sign-in tests: both test people get a known password
 * (through the same command the owner uses, `npm run auth:set-password`),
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
  }
  const client = new Client({ connectionString: process.env.APP_DATABASE_URL });
  await client.connect();
  await client.query("delete from auth_rate_limits where key like '%:203.0.113.%'");
  await client.end();
  rmSync("test-results/mail-outbox", { recursive: true, force: true });
}
