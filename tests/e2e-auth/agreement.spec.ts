import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B1b on the real database (the second server of playwright.auth.config.ts,
 * `CP_DATA_SOURCE=db`): the owner records «Клиент согласился» on an order with
 * a sent quote of R$ 450,00, picking the installer and the visit; the server
 * saves the amount, the team and the visit, and the order goes to «Монтаж в
 * графике». On a computer the visit is then moved on Jobs and the server keeps
 * the new time. Rows of an earlier run are removed first (journal entries
 * stay: the journal is append-only).
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const MESTRE = "mestre@casaprumo.example";
const MARK = "E2E B1b agreement";

test.use({ baseURL: `http://localhost:${DB_PORT}` });

function ownerDb(): Client {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  return new Client({ connectionString: process.env.DATABASE_URL });
}

async function query<T extends Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
  const db = ownerDb();
  await db.connect();
  try {
    return (await db.query<T>(text, values)).rows;
  } finally {
    await db.end();
  }
}

/** Removes this spec's orders and everything hanging on them (the journal stays). */
async function removeOrders(db: Client, title: string): Promise<void> {
  const marked = `select id from orders where title like $1`;
  await db.query(
    `delete from follow_ups where quote_id in (select id from quotes where order_id in (${marked}))`,
    [title],
  );
  await db.query(`delete from quotes where order_id in (${marked})`, [title]);
  await db.query(`delete from jobs where order_id in (${marked})`, [title]);
  await db.query(`delete from order_installers where order_id in (${marked})`, [title]);
  await db.query(`delete from metric_events where order_id in (${marked})`, [title]);
  await db.query(`delete from orders where title like $1`, [title]);
}

/** A fresh order of this project in «Смета отправлена» with a sent quote of R$ 450,00. */
async function prepareOrder(title: string): Promise<{ number: number; id: string }> {
  const db = ownerDb();
  await db.connect();
  try {
    await db.query("begin");
    await removeOrders(db, title);
    const [order] = (
      await db.query<{ id: string; number: number }>(
        `insert into orders (client_id, city_id, title, status)
         select c.id, c.city_id, $1, 'quote_sent' from clients c
         where c.city_id is not null and c.deleted_at is null order by c.name limit 1
         returning id, number`,
        [title],
      )
    ).rows;
    await db.query(
      `insert into quotes (order_id, price_step_id, subtotal_cents, total_cents, sent_at, valid_until)
       select $1, id, 45000, 45000, now() - interval '1 hour', now() + interval '6 days'
       from price_steps where code = 'base' limit 1`,
      [order!.id],
    );
    await db.query("commit");
    return order!;
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.end();
  }
}

// The visits of this spec would otherwise sit on the mestre's day for the specs that follow.
test.afterEach(async () => {
  const db = ownerDb();
  await db.connect();
  try {
    await db.query("begin");
    await removeOrders(db, `${MARK}%`);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.end();
  }
});

/** Tomorrow in São Paulo (UTC−3 all year), so the visit stays off today's agenda of other specs. */
const tomorrow = () => new Date(Date.now() - 3 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);

const saved = (id: string) =>
  query<{
    status: string;
    final_amount_cents: string | null;
    job: string | null;
    installer: string | null;
    at: string | null;
  }>(
    `select o.status, o.final_amount_cents, j.id as job, u.email as installer, j.scheduled_at::text as at
       from orders o left join jobs j on j.order_id = o.id left join users u on u.id = j.installer_id
      where o.id = $1`,
    [id],
  ).then((r) => r[0]);

test("owner: «Клиент согласился» saves the amount, the installer and the visit", async ({
  page,
  context,
}, info) => {
  const desktop = info.project.name === "desktop-1440";
  // Its own client address per project, so the sign-ins share no rate-limit window.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": desktop ? "203.0.113.91" : "203.0.113.92" });
  const title = `${MARK} ${info.project.name}`;
  const order = await prepareOrder(title);
  const number = String(order.number).padStart(4, "0");
  const [mestre] = await query<{ name: string }>(`select name from users where email = $1`, [MESTRE]);

  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);

  await page.goto(`/orders?order=${number}`);
  await expect(page.getByTestId("order-agreement").first()).toHaveText("Сумма ещё не согласована");
  await page.getByTestId("agree-order").first().click();
  const sheet = page.getByRole("dialog", { name: `Клиент согласился · #${number}` });
  await expect(sheet.getByTestId("agreement-quote")).toHaveText("По отправленной смете: R$ 450,00.");
  await expect(sheet.getByLabel("Согласованная сумма, R$")).toHaveValue("450,00");
  await sheet.getByLabel("Ведущий мастер").selectOption({ label: mestre!.name });
  await sheet.getByLabel("День выезда").fill(tomorrow());
  await sheet.getByLabel("Время").fill("10:00");
  await page.screenshot({ path: `test-results/screens/b1b-agreement-${desktop ? "1440" : "390"}.png` });

  // Another amount needs a reason before anything is sent.
  await sheet.getByLabel("Согласованная сумма, R$").fill("400");
  await sheet.getByRole("button", { name: "Сохранить согласие" }).click();
  await expect(sheet.getByTestId("agreement-error-amountReason")).toHaveText("Укажите причину.");
  await sheet.getByLabel("Почему сумма не по смете").fill("Desconto combinado");
  await sheet.getByRole("button", { name: "Сохранить согласие" }).click();
  await expect(sheet).toHaveCount(0);

  await expect
    .poll(async () => saved(order.id))
    .toMatchObject({ status: "job_scheduled", final_amount_cents: "40000", installer: MESTRE });
  const [quote] = await query<{ response: string }>(`select response from quotes where order_id = $1`, [
    order.id,
  ]);
  expect(quote!.response).toBe("accepted");
  await expect(page.getByTestId("order-agreement").first()).toHaveText("Согласовано: R$ 400,00");
  await expect(page.getByTestId("change-amount").first()).toBeVisible();

  if (!desktop) return;
  // Jobs → «Перенести»: the server keeps the new time (no longer this browser only).
  const before = (await saved(order.id))!;
  await page.goto(`/jobs/${before.job}`);
  await page.getByRole("button", { name: "Перенести" }).first().click();
  const dialog = page.getByRole("dialog", { name: `Перенести #${number}` });
  await dialog.getByRole("radio").last().check();
  await dialog.getByRole("button", { name: "Перенести" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await saved(order.id))!.at).not.toBe(before.at);
  await page.screenshot({ path: "test-results/screens/b1b-jobs-moved-1440.png", fullPage: true });
});
