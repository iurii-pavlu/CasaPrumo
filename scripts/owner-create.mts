/**
 * Creates the first owner of a new installation (B-45, docs/RUNBOOK_INSTALL.md):
 *   npm run owner:create -- iurii@casaprumo.example "Iurii Pavlu" [--locale pt-BR]
 *   (on the server: sh deploy/panel.sh owner-create <e-mail> "<name>")
 * Asks for the password twice without showing it; it can also come on stdin (one line), e.g. in
 * CI. Refused once any owner exists: other people are invited in Settings, a forgotten password is
 * `auth:set-password`, a lost phone `auth:reset-2fa`. Google Authenticator is set up at the first
 * sign-in. Connects as the app's own login (APP_DATABASE_URL from the environment, else from
 * .env) and journals it. Plain Node with scripts/ts-paths.mts, works on Windows.
 */
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { assertAppRole, createAppDb } from "@/server/db";
import { createFirstOwner } from "@/server/auth/admin";
import { PASSWORD_MIN_LENGTH } from "@/server/auth/config";

if (!process.env.APP_DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { locale: { type: "string", default: "ru" } },
});
const [email, ...nameParts] = positionals;
const name = nameParts.join(" ");
if (!email || !name || (values.locale !== "ru" && values.locale !== "pt-BR")) {
  console.error('Usage: npm run owner:create -- <e-mail> "<full name>" [--locale ru|pt-BR]');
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

const password = await ask(`Password for ${email} (at least ${PASSWORD_MIN_LENGTH} characters): `);
if (process.stdin.isTTY && (await ask("Repeat it: ")) !== password) {
  console.error("The two passwords differ; nothing changed.");
  process.exit(1);
}

const db = createAppDb();
try {
  await assertAppRole(db);
  const result = await createFirstOwner(db, {
    name,
    email,
    password,
    locale: values.locale as "ru" | "pt-BR",
  });
  const messages = {
    owner_exists:
      "An owner already exists, so this command does nothing: invite people in Settings, or use auth:set-password / auth:reset-2fa for a lost password or phone.",
    email_taken: `An account with the e-mail ${email} already exists.`,
    weak_password: `The password must be ${PASSWORD_MIN_LENGTH} to 128 characters.`,
    bad_email: `${email} is not an e-mail address.`,
    bad_name: "The name must be 2 to 120 characters.",
  } as const;
  if (result.status === "ok")
    console.log(
      `Owner created: ${result.name} <${result.email}>. Sign in at the panel's address; it then shows how to set up Google Authenticator.`,
    );
  else {
    console.error(`${messages[result.status]} Nothing changed.`);
    process.exitCode = 1;
  }
} finally {
  await db.$client.end();
}
