import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-26b (BACKEND §4.4) on the real database (the second server of
 * playwright.auth.config.ts, `CP_DATA_SOURCE=db`): a finished job's order
 * waits for its Pix; the owner sets the Google review link in Settings →
 * Компания, matches the (mocked) Pix to the order, which turns paid and plans
 * the review request. On the job card «Попросить отзыв в WhatsApp» opens the
 * chat the server prepared (wa.me itself is answered by the test), and
 * «Отзыв получен» records 5★.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const MESTRE = "mestre@casaprumo.example";
const LINK = "https://g.page/r/casa-prumo-e2e/review";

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

/**
 * An order of its own whose job the mestre finished today and that waits for R$ 98,76, and a Pix
 * of that amount in the inbox, as the booking writes them. The review setting of an earlier run is
 * removed, so the owner sets it again.
 */
const setUp = () =>
  withOwnerDb(async (db) => {
    await db.query(`delete from settings where key = 'reviews.request'`);
    const tail = randomBytes(8).toString("hex").toUpperCase().slice(0, 11);
    const { rows: orders } = await db.query<{ id: string; number: number }>(
      `insert into orders (client_id, city_id, title, status, final_amount_cents)
       select c.id, c.city_id, 'Cortina no quarto (teste avaliação)', 'awaiting_payment', 9876
       from clients c where c.city_id is not null and c.deleted_at is null order by c.name limit 1
       returning id, number`,
    );
    const mestre = (await db.query<{ id: string }>("select id from users where email = $1", [MESTRE])).rows[0]
      .id;
    await db.query("insert into order_installers (order_id, user_id, share_bp) values ($1, $2, 10000)", [
      orders[0].id,
      mestre,
    ]);
    const { rows: jobs } = await db.query<{ id: string }>(
      `insert into jobs (order_id, installer_id, scheduled_at, started_at, finished_at)
       values ($1, $2, now() - interval '3 hours', now() - interval '3 hours', now() - interval '1 hour') returning id`,
      [orders[0].id, mestre],
    );
    const { rows: payments } = await db.query<{ id: string }>(
      `insert into payments (method, amount_cents, status, e2e_id, paid_at, payer_name_masked, raw_ref)
       values ('pix', 9876, 'confirmed', $1, now(), 'Avalia T.', 'mock:webhook') returning id`,
      [`E00000000202612211500${tail}`],
    );
    await db.query(
      `insert into ledger_entries (type, category, amount_cents, date, method, description, payment_id)
       values ('income', 'services', 9876, (now() at time zone 'America/Sao_Paulo')::date, 'pix',
               'Pix без заказа · Avalia T.', $1)`,
      [payments[0].id],
    );
    await db.query(`insert into unmatched_payments (payment_id, reason) values ($1, 'no_txid')`, [
      payments[0].id,
    ]);
    return {
      orderId: orders[0].id,
      orderNumber: `#${String(orders[0].number).padStart(4, "0")}`,
      jobId: jobs[0].id,
    };
  });

const requestOf = (orderId: string) =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ status: string; rating: number | null; message: string | null }>(
      `select r.status, r.rating, m.status as message from review_requests r
       left join message_queue m on m.id = r.message_id where r.order_id = $1`,
      [orderId],
    );
    return rows[0] ?? null;
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b26b-${name}-${width}.png`, fullPage: true });
}

test("owner: paid order → review request opened in WhatsApp → review received", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.26" });
  await context.route("https://wa.me/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<title>wa.me</title>" }),
  );
  const { orderId, orderNumber, jobId } = await setUp();

  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);
  await expect(page).not.toHaveURL(/\/login/);

  // Settings → Компания: the delay and the Google review link.
  await page.goto("/settings/company");
  const card = page.getByTestId("company-review-request");
  await expect(card.getByTestId("review-delay")).toHaveValue("120");
  await card.getByTestId("review-link").fill("https://example.com/review");
  await card.getByTestId("review-save").click();
  await expect(card).toContainText("Нужна ссылка https на Google");
  await card.getByTestId("review-link").fill(LINK);
  await card.getByTestId("review-save").click();
  await expect(page.getByText("Просьба об отзыве сохранена")).toBeVisible();
  await shoot(page, "settings");

  // The Pix is matched to the order: the order turns paid and plans its review request.
  await page.goto("/finance?tab=pix");
  const row = page.getByTestId("pix-inbox").locator("li", { hasText: "Avalia T." });
  await row.getByRole("button", { name: "Привязать к заказу" }).click();
  const form = page.getByTestId("pix-match-form");
  await form.getByRole("radio", { name: new RegExp(orderNumber) }).check();
  await form.getByRole("button", { name: `Привязать к ${orderNumber}` }).click();
  await expect(page.getByText(`Pix привязан, заказ ${orderNumber} оплачен`)).toBeVisible();
  await expect.poll(() => requestOf(orderId)).toMatchObject({ status: "queued", rating: null });

  // The job card: «Попросить отзыв в WhatsApp» opens the chat the server prepared.
  await page.goto(`/jobs/${jobId}`);
  await expect(page.getByTestId("job-review")).toContainText("Готова к отправке с");
  const chatTab = context.waitForEvent("page");
  await page.getByTestId("job-ask-review").click();
  const chat = await chatTab;
  await chat.waitForURL(/^https:\/\/wa\.me\/\d{10,13}\?text=Ol%C3%A1/);
  expect(decodeURIComponent(chat.url())).toContain(LINK);
  await chat.close();
  await expect.poll(() => requestOf(orderId)).toMatchObject({ status: "sent", message: "sent_marked" });
  await expect(page.getByTestId("job-review")).toContainText("Отправлена в");
  await shoot(page, "job-sent");

  // «Отзыв получен» with 5 stars.
  await page.getByTestId("job-review-received").click();
  await page.getByTestId("job-review-star-5").click();
  await expect(page.getByText("Отзыв записан: 5★")).toBeVisible();
  await expect(page.getByTestId("job-review")).toContainText("Получен: 5★");
  await expect(page.getByTestId("job-review-actions")).toHaveCount(0);
  expect(await requestOf(orderId)).toMatchObject({ status: "received", rating: 5 });
  await shoot(page, "job-received");
  await page.setViewportSize({ width: 390, height: 844 });
  await shoot(page, "job-received");
});
