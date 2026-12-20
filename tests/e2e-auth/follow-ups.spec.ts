import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-18b on the real database (the second server of playwright.auth.config.ts,
 * `CP_DATA_SOURCE=db`): a quote of a new order was sent and its +24 h
 * reminder is due now. In «К дожиму сегодня» the owner opens it in WhatsApp
 * (the chat is prepared on the server, wa.me itself is answered by the test),
 * then a second order's reminder is cancelled with «Клиент ответил». Rows of an
 * earlier run are removed first (journal entries stay).
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const MARK = "E2E B-18b follow-up";

test.use({ baseURL: `http://localhost:${DB_PORT}` });

function ownerDb(): Client {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  return new Client({ connectionString: process.env.DATABASE_URL });
}

/** Two orders in «Смета отправлена», each with a sent copy of #0151's quote and a reminder due now. */
async function prepare(): Promise<{ orderNumber: number; followUpId: string }[]> {
  const db = ownerDb();
  await db.connect();
  try {
    await db.query("begin");
    const marked = `select id from orders where title = '${MARK}'`;
    const quotesOf = `select id from quotes where order_id in (${marked})`;
    await db.query(`delete from follow_ups where quote_id in (${quotesOf})`);
    await db.query(`delete from message_queue where order_id in (${marked})`);
    await db.query(`delete from quote_items where quote_id in (${quotesOf})`);
    await db.query(`delete from quotes where order_id in (${marked})`);
    await db.query(`delete from orders where title = '${MARK}'`);
    const made: { orderNumber: number; followUpId: string }[] = [];
    for (let i = 0; i < 2; i += 1) {
      const order = (
        await db.query<{ id: string; number: number }>(
          // The number comes from the orders' own sequence: a number set by hand would leave the
          // sequence behind and a later insert (another spec, the app) would take the same one.
          `insert into orders (client_id, city_id, title, status)
           select client_id, city_id, $1, 'quote_sent'
             from orders where number = 151
           returning id, number`,
          [MARK],
        )
      ).rows[0]!;
      const quote = (
        await db.query<{ id: string }>(
          `insert into quotes (order_id, price_step_id, modifiers, subtotal_cents, modifiers_cents,
                               travel_fee_cents, total_cents, target_ok, created_by, sent_at, valid_until)
           select $1, price_step_id, modifiers, subtotal_cents, modifiers_cents,
                  travel_fee_cents, total_cents, target_ok, created_by, now() - interval '1 day', now() + interval '6 days'
             from quotes q where q.order_id = (select id from orders where number = 151)
             order by q.created_at desc limit 1
           returning id`,
          [order.id],
        )
      ).rows[0]!;
      const followUp = (
        await db.query<{ id: string }>(
          `insert into follow_ups (quote_id, kind, due_at) values ($1, 'retorno_24h', now() - interval '1 minute') returning id`,
          [quote.id],
        )
      ).rows[0]!;
      made.push({ orderNumber: order.number, followUpId: followUp.id });
    }
    await db.query("commit");
    return made;
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.end();
  }
}

async function statusOf(id: string): Promise<{ status: string; has_message: boolean }> {
  const db = ownerDb();
  await db.connect();
  try {
    const { rows } = await db.query<{ status: string; has_message: boolean }>(
      `select status, message_id is not null as has_message from follow_ups where id = $1`,
      [id],
    );
    return rows[0]!;
  } finally {
    await db.end();
  }
}

test("owner: a due reminder opens in WhatsApp and another is cancelled by «Клиент ответил»", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "one run per build");
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.24" });
  await context.route("https://wa.me/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<title>wa.me</title>" }),
  );
  const [first, second] = await prepare();

  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);

  await page.goto("/orders?tab=follow-ups");
  const opened = page.getByTestId(`follow-up-${first!.followUpId}`);
  await expect(opened).toContainText("Olá,");
  const chatTab = context.waitForEvent("page");
  await opened.getByRole("button", { name: "Открыть WhatsApp" }).click();
  const chat = await chatTab;
  await chat.waitForURL(/^https:\/\/wa\.me\/55\d{10,11}\?text=/);
  await chat.close();
  await expect(opened).toHaveAttribute("data-status", "sent_marked");
  await expect.poll(() => statusOf(first!.followUpId)).toEqual({ status: "sent_marked", has_message: true });

  const replied = page.getByTestId(`follow-up-${second!.followUpId}`);
  await replied.getByRole("button", { name: "Клиент ответил" }).click();
  await expect(replied).toHaveAttribute("data-status", "cancelled");
  await expect.poll(() => statusOf(second!.followUpId)).toEqual({ status: "cancelled", has_message: false });
  await page.screenshot({ path: `test-results/screens/b18b-follow-ups-1440.png`, fullPage: true });
});
