import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-29 on the real database (`CP_DATA_SOURCE=db`): the owner changes the phone of order #0142's
 * client in the client panel. Another client's number is refused by name, the new number is stored
 * and shows masked, the journal has the change without either number. The phone is put back in
 * `finally`.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const ORDER = 142;

test.use({ baseURL: `http://localhost:${DB_PORT}` });

async function withOwnerDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/c29-db-${name}-${width}.png` });
}

test("owner: a client's new phone, another client's number refused, the journal", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in as the owner once");
  const { client, other } = await withOwnerDb(async (db) => {
    const { rows } = await db.query<{ id: string; phone: string }>(
      "select c.id, c.phone_e164 as phone from clients c join orders o on o.client_id = c.id where o.number = $1",
      [ORDER],
    );
    const others = await db.query<{ name: string; phone: string }>(
      "select name, phone_e164 as phone from clients where id <> $1 and deleted_at is null order by name limit 1",
      [rows[0]!.id],
    );
    return { client: rows[0]!, other: others.rows[0]! };
  });
  try {
    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.129" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto(`/orders?order=${String(ORDER).padStart(4, "0")}`);
    const panel = page.getByTestId("client-panel");
    await expect(panel.getByTestId("client-phone")).toContainText(client.phone.slice(-4));
    await panel.getByTestId("change-phone").click();
    const form = page.getByTestId("client-phone-form");
    await form.getByRole("textbox").fill(other.phone);
    await form.getByRole("button", { name: "Сохранить" }).click();
    await expect(form.getByRole("alert")).toContainText(`уже у клиента «${other.name}»`);
    await shoot(page, "taken");

    await form.getByRole("textbox").fill("(47) 98888-1234");
    await form.getByRole("button", { name: "Сохранить" }).click();
    await expect(form).toBeHidden();
    await expect(panel.getByTestId("client-phone")).toHaveText("+55 47 9····-1234");
    await shoot(page, "changed");

    // A second change right after the first: the page has the client's new version already.
    await panel.getByTestId("change-phone").click();
    await form.getByRole("textbox").fill("(47) 98888-4321");
    await form.getByRole("button", { name: "Сохранить" }).click();
    await expect(form).toBeHidden();
    await expect(panel.getByTestId("client-phone")).toHaveText("+55 47 9····-4321");

    const stored = await withOwnerDb(async (db) => ({
      phone: (
        await db.query<{ phone: string }>("select phone_e164 as phone from clients where id = $1", [
          client.id,
        ])
      ).rows[0]!.phone,
      journal: (
        await db.query<{ summary_ru: string; diff: unknown }>(
          `select summary_ru, diff from audit_events
            where entity_type = 'client' and entity_id = $1 order by seq desc limit 2`,
          [client.id],
        )
      ).rows,
    }));
    expect(stored.phone).toBe("+5547988884321");
    expect(stored.journal).toHaveLength(2);
    expect(stored.journal[0]!.summary_ru).toMatch(/^Телефон клиента изменён: \+55•+1234 → \+55•+4321$/);
    expect(JSON.stringify(stored.journal)).not.toMatch(/\d{5}/);
  } finally {
    await withOwnerDb((db) =>
      db.query("update clients set phone_e164 = $2 where id = $1", [client.id, client.phone]),
    );
  }
});
