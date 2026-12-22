import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-47 B2b (BACKEND §4.4 «Installer pay models and payouts»): on the real
 * database the owner sets an installer's percentage from today, pays the
 * installer's month in Finance → Выплаты (one expense in the ledger, saved on
 * the server) and undoes it with a reason.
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

/** An installer of its own with a R$ 180,00 payout due for last month. */
const setUp = () =>
  withOwnerDb(async (db) => {
    const tail = randomBytes(4).toString("hex");
    const name = `Mestre Repasse ${tail}`;
    const { rows: people } = await db.query<{ id: string }>(
      `insert into users (name, email, role, status) values ($1, $2, 'installer', 'active') returning id`,
      [name, `mestre.repasse.${tail}@test.example`],
    );
    const { rows: payouts } = await db.query<{ id: string }>(
      `insert into payouts (user_id, period_start, period_end, due_on, amount_cents)
       select $1, date_trunc('month', d) - interval '1 month', date_trunc('month', d) - interval '1 day',
              date_trunc('month', d) + interval '4 days', 18000
       from (select (now() at time zone 'America/Sao_Paulo')::date as d) t
       returning id`,
      [people[0].id],
    );
    return { userId: people[0].id, name, payoutId: payouts[0].id };
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b47-b2-${name}-${width}.png`, fullPage: true });
}

test("owner: sets a pay model, pays an installer's month and undoes it on the server", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.47" });
  const { userId, name, payoutId } = await setUp();

  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);
  await expect(page).not.toHaveURL(/\/login/);

  // Pay model: 40 % from today.
  await page.goto("/finance?tab=payouts");
  const model = page.getByTestId(`pay-model-${userId}`);
  await expect(model).toContainText("модель не задана");
  await model.getByRole("button", { name: "Задать" }).click();
  const modelForm = page.getByTestId("pay-model-form");
  await modelForm.getByLabel("Доля от работы").fill("40");
  await shoot(page, "model");
  await modelForm.getByRole("button", { name: "Сохранить модель" }).click();
  await expect(page.getByText(`Модель оплаты ${name} сохранена`)).toBeVisible();
  await expect(page.getByTestId(`pay-model-${userId}`)).toContainText("40% от каждой работы");

  // The month: paid with one expense.
  const row = page.getByTestId("payouts-table").locator("tr", { hasText: name });
  await expect(row).toContainText("R$ 180,00");
  await row.getByRole("button", { name: "Отметить выплату" }).click();
  const payForm = page.getByTestId("mark-paid-form");
  await expect(page.getByText("Выплата сохраняется одним расходом в операциях")).toBeVisible();
  await shoot(page, "pay");
  await page.setViewportSize({ width: 390, height: 844 });
  await shoot(page, "pay");
  await page.setViewportSize({ width: 1440, height: 900 });
  // Paid yesterday in cash; meanwhile another order adds R$ 1,00 (B-47 review): the save is refused as
  // stale and the window keeps the day and the method for the second press.
  const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString("en-CA", {
    timeZone: "America/Sao_Paulo",
  });
  await payForm.getByLabel("Дата выплаты").fill(yesterday);
  await payForm.getByLabel("Способ оплаты").selectOption({ label: "Наличные" });
  await withOwnerDb((db) => db.query(`update payouts set amount_cents = 18100 where id = $1`, [payoutId]));
  await payForm.getByRole("button", { name: "Выплачено R$ 180,00" }).click();
  await expect(page.getByText("Сумма выплаты изменилась")).toBeVisible();
  await expect(payForm.getByRole("button", { name: "Выплачено R$ 181,00" })).toBeVisible();
  await expect(payForm.getByLabel("Дата выплаты")).toHaveValue(yesterday);
  await expect(payForm.getByLabel("Способ оплаты")).toHaveValue("cash");
  await payForm.getByRole("button", { name: "Выплачено R$ 181,00" }).click();
  await expect(page.getByText("Выплата сохранена и добавлена в операции")).toBeVisible();
  // The tab shows the day the money left, not today.
  const [, m, d] = yesterday.split("-");
  await expect(page.getByTestId("payouts-table").locator("tr", { hasText: name })).toContainText(
    `выплачено ${d}/${m}`,
  );
  await shoot(page, "paid");

  const expense = () =>
    withOwnerDb(
      async (db) =>
        (
          await db.query<{ amount_cents: string; status: string }>(
            `select l.amount_cents::text, p.status from payouts p
             left join ledger_entries l on l.payout_id = p.id and l.deleted_at is null where p.id = $1`,
            [payoutId],
          )
        ).rows,
    );
  expect(await expense()).toEqual([{ amount_cents: "18100", status: "paid" }]);
  const [paidRow] = await withOwnerDb(
    async (db) =>
      (
        await db.query<{ method: string; date: string }>(
          `select method::text, date::text from ledger_entries where payout_id = $1 and deleted_at is null`,
          [payoutId],
        )
      ).rows,
  );
  expect(paidRow).toEqual({ method: "cash", date: yesterday });

  // Undo with a reason: due again, the expense gone.
  await page
    .getByTestId("payouts-table")
    .locator("tr", { hasText: name })
    .getByRole("button", { name: "Отменить выплату" })
    .click();
  const undoForm = page.getByTestId("undo-payout-form");
  await undoForm.getByLabel("Причина").fill("Pix devolvido pelo banco");
  await undoForm.getByRole("button", { name: "Отменить выплату" }).click();
  await expect(page.getByText("Выплата отменена")).toBeVisible();
  expect(await expense()).toEqual([{ amount_cents: null, status: "due" }]);
});
