import { execFileSync } from "node:child_process";
import { Client } from "pg";
import { decryptSecret, readMasterKey } from "../../src/server/secrets";
import { base32Decode, totpCode, totpStep } from "../../src/server/auth/totp";
import { expect, type Page } from "../e2e/fixtures";

/**
 * B-09: the second step as a person with Google Authenticator would do it.
 * The tests play the phone: they read the key off the enrolment screen, or,
 * later, the stored secret (decrypted with SECRETS_MASTER_KEY, CI-only here),
 * and compute the 6 digits. A code is used once, so the replay guard is wound
 * back before each sign-in; the tests sign in several times a minute.
 */

async function withDb<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: process.env.APP_DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** The 6 digits the person's phone shows now. */
export async function phoneCode(email: string): Promise<string> {
  const row = await withDb(async (client) => {
    const { rows } = await client.query<{ user_id: string; secret: string }>(
      `update auth_two_factor t set last_step = null from users u
        where u.id = t.user_id and u.email = $1 and t.confirmed_at is not null
        returning t.user_id, t.secret`,
      [email],
    );
    return rows[0];
  });
  if (!row) throw new Error(`no authenticator set up for ${email}`);
  const secret = decryptSecret(row.secret, `auth_two_factor.secret:${row.user_id}`, readMasterKey());
  return totpCode(base32Decode(secret)!, totpStep(Date.now()));
}

export const codeField = (page: Page) => page.getByRole("textbox", { name: "Код из 6 цифр" });

/**
 * On /login/2fa after the password: sets the phone up the first time (and
 * returns the backup codes shown once), types the app's code after that.
 */
export async function passSecondFactor(
  page: Page,
  email: string,
  shoot?: (name: string) => Promise<void>,
): Promise<string[] | null> {
  await expect(page).toHaveURL(/\/login\/2fa$/);
  const key = page.getByTestId("totp-secret");
  await expect(key.or(codeField(page)).first()).toBeVisible();
  if (!(await key.isVisible())) {
    await codeField(page).fill(await phoneCode(email));
    await page.getByRole("button", { name: "Подтвердить" }).click();
    await signedIn(page);
    return null;
  }
  await expect(page.getByRole("img", { name: "QR-код для Google Authenticator" })).toBeVisible();
  await shoot?.("2fa-enrol");
  const secret = ((await key.textContent()) ?? "").replace(/\s/g, "");
  await codeField(page).fill(totpCode(base32Decode(secret)!, totpStep(Date.now())));
  await page.getByRole("button", { name: "Подключить" }).click();
  const list = page.getByTestId("backup-codes");
  await expect(list).toBeVisible();
  await shoot?.("2fa-backup-codes");
  const codes = (await list.getByRole("listitem").allTextContents()).map((c) => c.trim());
  expect(codes).toHaveLength(10);
  await page.getByRole("button", { name: "Коды сохранены, продолжить" }).click();
  await signedIn(page);
  return codes;
}

/**
 * Waits until the code was accepted and the app left the sign-in pages. A test that navigates
 * on at once can abort the code's request before the session cookie is set, and then lands back
 * on /login (the quote-send flake after B-09b made that step slower).
 */
async function signedIn(page: Page) {
  await expect(page).not.toHaveURL(/\/login(\/|$|\?)/, { timeout: 15_000 });
}

/** Clears the person's 2FA with the owner's console command, as after a lost phone. */
export function resetTwoFactorFor(email: string) {
  execFileSync(process.execPath, ["--import", "./scripts/ts-paths.mts", "scripts/reset-2fa.mts", email], {
    stdio: ["ignore", "inherit", "inherit"],
  });
}
