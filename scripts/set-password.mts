/**
 * Sets a person's sign-in password (B-08, docs/adr/0008-auth.md):
 *   npm run auth:set-password -- iurii@casaprumo.example
 * Asks for the password twice without showing it; a password can also come on
 * stdin (one line), e.g. in CI. Connects as the app's own login
 * (APP_DATABASE_URL from the environment, else from .env) and journals the
 * change. Plain Node with scripts/ts-paths.mts, works on Windows.
 */
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { assertAppRole, createAppDb } from "@/server/db";
import { setPasswordFromConsole } from "@/server/auth/admin";
import { PASSWORD_MIN_LENGTH } from "@/server/auth/config";

if (!process.env.APP_DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
const email = process.argv[2];
if (!email) {
  console.error("Usage: npm run auth:set-password -- <e-mail>");
  process.exit(1);
}

/** One line from the terminal with the typed characters hidden, or from piped stdin. */
function ask(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: process.stdin.isTTY,
    });
    if (process.stdin.isTTY) {
      process.stdout.write(prompt);
      // Print nothing for the typed characters.
      (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => {};
    }
    rl.once("line", (line) => {
      rl.close();
      if (process.stdin.isTTY) process.stdout.write("\n");
      resolve(line);
    });
  });
}

const password = await ask(`New password for ${email} (at least ${PASSWORD_MIN_LENGTH} characters): `);
if (process.stdin.isTTY && (await ask("Repeat it: ")) !== password) {
  console.error("The two passwords differ; nothing changed.");
  process.exit(1);
}

const db = createAppDb();
try {
  await assertAppRole(db);
  const result = await setPasswordFromConsole(db, email, password);
  const messages = {
    ok: "",
    not_found: `No account with the e-mail ${email}.`,
    deactivated: `${email} is deactivated; reactivate the person in Settings first.`,
    weak_password: `The password must be ${PASSWORD_MIN_LENGTH} to 128 characters.`,
  } as const;
  if (result.status === "ok")
    console.log(
      `Password set for ${result.name}${result.activated ? " (invitation accepted, account active)" : ""}.`,
    );
  else {
    console.error(`${messages[result.status]} Nothing changed.`);
    process.exitCode = 1;
  }
} finally {
  await db.$client.end();
}
