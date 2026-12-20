import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-25c (BACKEND §4.4): on the real database the owner matches a Pix from
 * Finance → «Pix без заказа» to an order. The server links the same income row
 * (the income total does not change), resolves the inbox row and records the
 * money on the order; the tab then lists the Pix as matched.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";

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

/** An order of its own waiting for R$ 500,00 before the work, and a R$ 123,45 Pix to the key, as the booking writes them. */
const setUp = () =>
  withOwnerDb(async (db) => {
    const tail = randomBytes(8).toString("hex").toUpperCase().slice(0, 11);
    const { rows: orders } = await db.query<{ id: string; number: number }>(
      `insert into orders (client_id, city_id, title, status, final_amount_cents)
       select c.id, c.city_id, 'Varão na sala (teste Pix)', 'job_scheduled', 50000
       from clients c where c.city_id is not null order by c.name limit 1
       returning id, number`,
    );
    const { rows: payments } = await db.query<{ id: string }>(
      `insert into payments (method, amount_cents, status, e2e_id, paid_at, payer_name_masked, raw_ref)
       values ('pix', 12345, 'confirmed', $1, now(), 'Teste E.', 'mock:webhook') returning id`,
      [`E00000000202612201900${tail}`],
    );
    const { rows: entries } = await db.query<{ id: string }>(
      `insert into ledger_entries (type, category, amount_cents, date, method, description, payment_id)
       values ('income', 'services', 12345, (now() at time zone 'America/Sao_Paulo')::date, 'pix',
               'Pix без заказа · Teste E.', $1) returning id`,
      [payments[0].id],
    );
    await db.query(`insert into unmatched_payments (payment_id, reason) values ($1, 'no_txid')`, [
      payments[0].id,
    ]);
    return {
      orderNumber: `#${String(orders[0].number).padStart(4, "0")}`,
      entryId: entries[0].id,
    };
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b25c-${name}-${width}.png`, fullPage: true });
}

test("owner: a Pix from the inbox is matched to an order on the server", async ({ page, context }, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.25" });
  const { orderNumber, entryId } = await setUp();
  const incomeBefore = await withOwnerDb(async (db) =>
    Number(
      (
        await db.query(
          `select sum(amount_cents) as s from ledger_entries where type = 'income' and deleted_at is null`,
        )
      ).rows[0].s,
    ),
  );

  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);
  await expect(page).not.toHaveURL(/\/login/);

  await page.goto("/finance?tab=pix");
  const inbox = page.getByTestId("pix-inbox");
  const row = inbox.locator("li", { hasText: "Teste E." });
  await expect(row).toContainText("R$ 123,45");
  await shoot(page, "inbox");

  await page.setViewportSize({ width: 390, height: 844 });
  await row.getByRole("button", { name: "Привязать к заказу" }).click();
  const form = page.getByTestId("pix-match-form");
  await form.getByRole("radio", { name: new RegExp(orderNumber) }).check();
  await expect(page.getByTestId("pix-match-after")).toContainText(orderNumber);
  await shoot(page, "match");
  await form.getByRole("button", { name: `Привязать к ${orderNumber}` }).click();

  await expect(page.getByText(`Pix привязан к заказу ${orderNumber}`)).toBeVisible();
  await expect(page.getByTestId("pix-resolved")).toContainText(orderNumber);
  await expect(inbox.locator("li", { hasText: "Teste E." })).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shoot(page, "matched");

  // The same income row now names the order; no money was added.
  await withOwnerDb(async (db) => {
    const { rows } = await db.query<{ number: number; description: string; amount_cents: string }>(
      `select o.number, l.description, l.amount_cents from ledger_entries l join orders o on o.id = l.order_id where l.id = $1`,
      [entryId],
    );
    expect(rows[0]).toMatchObject({
      amount_cents: "12345",
      description: `Оплата заказа ${orderNumber} · Pix`,
    });
    const income = Number(
      (
        await db.query(
          `select sum(amount_cents) as s from ledger_entries where type = 'income' and deleted_at is null`,
        )
      ).rows[0].s,
    );
    expect(income).toBe(incomeBefore);
  });
});
