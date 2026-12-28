import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * S1e (B-47, docs/plans/s1-refunds.md) on the real database: in Finance →
 * Операции the owner gives part of a cash advance back («Возврат клиенту»),
 * cancels that refund as typed by mistake («Отменить возврат») and then
 * cancels the payment itself as recorded by mistake («Отменить запись»). The
 * books follow each step: a minus line, the line gone, the income gone.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const NOTE = "Adiantamento teste S1e";
const NOTE_CLASH = "Adiantamento teste S1e-2c";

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

/** An order of its own with a R$ 200,00 cash advance before the work, as «Оплата получена» writes it. */
const setUp = (note = NOTE) =>
  withOwnerDb(async (db) => {
    const { rows: orders } = await db.query<{ id: string }>(
      `insert into orders (client_id, city_id, title, status, final_amount_cents)
       select c.id, c.city_id, 'Prateleira (teste S1e)', 'job_scheduled', 50000
       from clients c where c.city_id is not null order by c.name limit 1
       returning id`,
    );
    const { rows: payments } = await db.query<{ id: string }>(
      `insert into payments (order_id, method, amount_cents, status, paid_at)
       values ($1, 'cash', 20000, 'confirmed', now()) returning id`,
      [orders[0].id],
    );
    await db.query(
      `insert into ledger_entries (type, category, amount_cents, date, method, description, order_id, payment_id, city_id)
       select 'income', 'services', 20000, (now() at time zone 'America/Sao_Paulo')::date, 'cash', $3, o.id, $2, o.city_id
       from orders o where o.id = $1`,
      [orders[0].id, payments[0].id, note],
    );
    return { paymentId: payments[0].id };
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/s1e-${name}-${width}.png`, fullPage: true });
}

const lines = (paymentId: string) =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ amount_cents: string; live: boolean }>(
      `select l.amount_cents, l.deleted_at is null as live from ledger_entries l
        where l.payment_id = $1 or l.refund_id in (select id from payment_refunds where payment_id = $1)
        order by l.created_at`,
      [paymentId],
    );
    return rows.map((r) => `${r.amount_cents}${r.live ? "" : " gone"}`);
  });

test("owner: gives money back, cancels the refund and the payment on the server", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.31" });
  const { paymentId } = await setUp();

  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);
  await expect(page).not.toHaveURL(/\/login/);

  await page.goto("/finance?tab=ledger");
  await page
    .getByRole("button", { name: `Возврат или отмена: ${NOTE}` })
    .first()
    .click();
  const refund = page.getByTestId("refund-form");
  await expect(refund).toContainText("Можно вернуть: R$ 200,00");
  await refund.getByLabel("Сумма").fill("50,00");
  // A Pix sent back with «Devolver» in the bank app is the bank's record: the form says not to type it.
  await refund.getByLabel("Как вернули").selectOption("pix");
  await expect(page.getByTestId("refund-pix-warning")).toContainText("Devolver");
  await refund.getByLabel("Как вернули").selectOption("cash");
  await expect(page.getByTestId("refund-pix-warning")).toHaveCount(0);
  await expect(page.getByTestId("refund-action")).toContainText("Заказ снова ждёт эти деньги");
  await refund.getByLabel("Причина").fill("Cliente reduziu o pedido");
  await shoot(page, "refund");
  await refund.getByRole("button", { name: "Записать возврат R$ 50,00" }).click();
  await expect(page.getByText("Возврат записан")).toBeVisible();
  await expect.poll(() => lines(paymentId)).toEqual(["20000", "-5000"]);

  // The minus line shows below zero and can be cancelled as typed by mistake.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("ledger-cancel-refund").first().click();
  const cancel = page.getByTestId("cancel-refund-form");
  await cancel.getByLabel("Причина").fill("Digitado por engano");
  await shoot(page, "cancel-refund");
  await cancel.getByRole("button", { name: "Отменить возврат R$ 50,00" }).click();
  await expect(page.getByText("Возврат отменён")).toBeVisible();
  await expect.poll(() => lines(paymentId)).toEqual(["20000", "-5000 gone"]);
  // The page reloads its rows: the cancelled refund's line leaves, and the payment holds R$ 200 again.
  await expect(page.getByTestId("ledger-cancel-refund")).toHaveCount(0);

  // The advance itself was typed on the wrong order: «Отменить запись».
  await page
    .getByRole("button", { name: `Возврат или отмена: ${NOTE}` })
    .first()
    .click();
  await page.getByRole("tab", { name: "Отменить запись" }).click();
  const reverse = page.getByTestId("reverse-form");
  await reverse.getByLabel("Причина").fill("Pedido errado");
  await shoot(page, "reverse");
  await reverse.getByRole("button", { name: "Отменить запись R$ 200,00" }).click();
  await expect(page.getByText("Запись платежа отменена")).toBeVisible();
  await expect.poll(() => lines(paymentId)).toEqual(["20000 gone", "-5000 gone"]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shoot(page, "done");

  // S1e-2c: R$ 30,00 sent back by Pix and typed; the bank then reports a devolução of the same
  // amount, which waits for the owner. «Это мой возврат» matches it to the typed refund.
  const clashed = await setUp(NOTE_CLASH);
  await page.reload();
  await page
    .getByRole("button", { name: `Возврат или отмена: ${NOTE_CLASH}` })
    .first()
    .click();
  const typed = page.getByTestId("refund-form");
  await typed.getByLabel("Сумма").fill("30,00");
  await typed.getByLabel("Как вернули").selectOption("pix");
  await typed.getByLabel("Причина").fill("Devolvido por Pix");
  await typed.getByRole("button", { name: "Записать возврат R$ 30,00" }).click();
  await expect(page.getByText("Возврат записан")).toBeVisible();
  await withOwnerDb((db) =>
    db.query(
      `insert into payment_refund_clashes (payment_id, e2e_id, bank_refund_id, amount_cents, live_refunds_cents, detected_at)
       values ($1, 'E2E-S1E2C', 'D-S1E2C', 3000, 3000, now())`,
      [clashed.paymentId],
    ),
  );
  // S1e-2h: a bigger bank refund of R$ 40,00 on the same Pix: the typed R$ 30,00 is only a part of
  // it, so the form offers the rest as other money, with its amount and day, before the press.
  const [bigger] = await withOwnerDb(
    async (db) =>
      (
        await db.query<{ id: string }>(
          `insert into payment_refund_clashes (payment_id, e2e_id, bank_refund_id, amount_cents, live_refunds_cents, detected_at)
           values ($1, 'E2E-S1E2C', 'D-S1E2H', 4000, 3000, now()) returning id`,
          [clashed.paymentId],
        )
      ).rows,
  );
  await page.reload();
  await page
    .getByTestId(`refund-clash-${bigger!.id}`)
    .getByRole("button", { name: "Это мой возврат", exact: true })
    .click();
  const partly = page.getByTestId("clash-mine-form");
  await partly.getByRole("checkbox", { name: /R\$ 30,00/ }).check();
  await expect(page.getByTestId("clash-parts")).toContainText("R$ 30,00 из возврата от");
  await expect(partly).toContainText("Остаток R$ 10,00 — это другие деньги");
  await page.getByTestId("clash-rest-other").check();
  await expect(partly.getByRole("button", { name: "Сопоставить и записать остаток R$ 10,00" })).toBeVisible();
  await shoot(page, "clash-rest");
  // Ticking another refund resets the answer about the rest.
  await partly.getByRole("checkbox", { name: /R\$ 30,00/ }).uncheck();
  await partly.getByRole("checkbox", { name: /R\$ 30,00/ }).check();
  await expect(page.getByTestId("clash-rest-other")).not.toBeChecked();
  await partly.getByRole("button", { name: "Закрыть" }).click();
  // Test data only: the rest would need the Pix's own EndToEndId at the bank, which this payment has not.
  await withOwnerDb((db) => db.query("delete from payment_refund_clashes where id = $1", [bigger!.id]));
  await page.reload();
  const card = page.getByTestId("refund-clashes");
  await expect(card).toContainText("R$ 30,00");
  await card.getByRole("button", { name: "Это мой возврат", exact: true }).click();
  const mine = page.getByTestId("clash-mine-form");
  // S1e-2h: the typed refunds are boxes to tick (several can be one bank sum); the one that fits
  // exactly is ticked, and the form shows the part it takes before the press.
  await expect(mine.getByRole("checkbox", { name: /R\$ 30,00/ })).toBeChecked();
  await expect(page.getByTestId("clash-parts")).toContainText("R$ 30,00 из возврата от");
  await expect(page.getByTestId("clash-rest-other")).toHaveCount(0);
  await shoot(page, "clash");
  await mine.getByRole("button", { name: "Это мой возврат R$ 30,00" }).click();
  await expect(page.getByText("Возврат банка сопоставлен с вашим")).toBeVisible();
  await expect
    .poll(() =>
      withOwnerDb(async (db) => {
        const { rows } = await db.query<{ matched: boolean }>(
          "select resolved_refund_id is not null as matched from payment_refund_clashes where payment_id = $1",
          [clashed.paymentId],
        );
        return rows[0]?.matched;
      }),
    )
    .toBe(true);
  await expect(page.getByTestId("refund-clashes")).toHaveCount(0);
});
