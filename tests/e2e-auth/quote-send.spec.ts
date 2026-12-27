import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-17b (BACKEND §13): quote → PDF → wa.me link on the real database and the
 * S3 storage (the second server of playwright.auth.config.ts,
 * `CP_DATA_SOURCE=db`). The owner opens a draft, takes its PDF from the
 * server, sends it: WhatsApp opens with the PT-BR text, the total and the
 * client's PDF link, the quote is marked sent with its validity date, the
 * order moves to «смета отправлена» and the message is logged. wa.me itself
 * is never reached: the test answers for it.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
/** The order this spec makes carries this title, so a rerun can remove it. */
const MARK = "E2E B-17b quote";

test.use({ baseURL: `http://localhost:${DB_PORT}` });

function ownerDb(): Client {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  return new Client({ connectionString: process.env.DATABASE_URL });
}

/**
 * A new order of the seeded client of #0151 with a copy of #0151's draft (its
 * services, quantities and step). Rows of an earlier run are removed first.
 */
async function prepareDraft(): Promise<number> {
  const db = ownerDb();
  await db.connect();
  try {
    await db.query("begin");
    const marked = `select id from orders where title = '${MARK}'`;
    // Follow-ups planned by an earlier run's send (B-18) point at its quote and message.
    await db.query(
      `delete from follow_ups where quote_id in (select id from quotes where order_id in (${marked}))`,
    );
    await db.query(`delete from message_queue where order_id in (${marked})`);
    await db.query(`delete from quotes where order_id in (${marked})`);
    await db.query(`delete from orders where title = '${MARK}'`);
    const order = (
      await db.query<{ id: string; number: number }>(
        // The number comes from the orders' own sequence: a number set by hand would leave the
        // sequence behind, and a later insert (another spec, the app) would take the same one.
        `insert into orders (client_id, city_id, title, status)
         select client_id, city_id, $1, 'new_lead'
           from orders where number = 151
         returning id, number`,
        [MARK],
      )
    ).rows[0];
    const source = (
      await db.query<{ id: string }>(
        `select q.id from quotes q join orders o on o.id = q.order_id
          where o.number = 151 and q.sent_at is null and q.deleted_at is null
          order by q.created_at desc limit 1`,
      )
    ).rows[0];
    if (!source) throw new Error("order #0151 has no draft: run `npm run db:seed` first");
    const quote = (
      await db.query<{ id: string }>(
        `insert into quotes (order_id, price_step_id, modifiers, subtotal_cents, modifiers_cents,
                             travel_fee_cents, total_cents, target_ok, created_by)
         select $1, price_step_id, modifiers, subtotal_cents, modifiers_cents,
                travel_fee_cents, total_cents, target_ok, created_by
           from quotes where id = $2
         returning id`,
        [order.id, source.id],
      )
    ).rows[0];
    await db.query(
      `insert into quote_items (quote_id, position, service_id, qty, unit_price_cents, modifiers, note, pt_phrase)
       select $1, position, service_id, qty, unit_price_cents, modifiers, note, pt_phrase
         from quote_items where quote_id = $2`,
      [quote.id, source.id],
    );
    await db.query("commit");
    return order.number;
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.end();
  }
}

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b17b-${name}-${width}.png`, fullPage: true });
}

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, email);
}

test("owner: quote → PDF → wa.me link, the quote is marked sent and logged", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "one send per run; the 390 px look is taken below");
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.22" });
  // WhatsApp is not reached from the test: its page is answered here.
  await context.route("https://wa.me/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<title>wa.me</title>" }),
  );
  const number = await prepareDraft();
  const id = String(number).padStart(4, "0");

  await signIn(page, OWNER);
  await page.goto(`/orders/quote/${id}`);
  await expect(page.getByRole("heading", { name: new RegExp(MARK) })).toBeVisible();
  await expect(page.getByTestId("quote-sent")).toHaveCount(0);

  // The PDF comes from the server, made from the saved draft (B-16), in a new tab.
  const pdfResponse = context.waitForEvent("response", (r) => r.url().endsWith(`/api/quotes/${id}/pdf`));
  const pdfTab = context.waitForEvent("page");
  await page.getByTestId("quote-pdf").click();
  const pdf = await pdfResponse;
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  expect(pdf.headers()["x-quote-client-link"]).toMatch(new RegExp(`^http://localhost:${DB_PORT}/q/`));
  await (await pdfTab).close();

  // The total the client will read is the one on the screen.
  const total = ((await page.getByTestId("quote-total").textContent()) ?? "").trim();
  expect(total).toMatch(/^R\$ \d/);

  const chatTab = context.waitForEvent("page");
  await page.getByRole("button", { name: "Отправить в WhatsApp" }).click();
  const chat = await chatTab;
  await chat.waitForURL(/^https:\/\/wa\.me\//);
  const wa = new URL(chat.url());
  expect(wa.pathname).toMatch(/^\/55\d{10,11}$/);
  const text = wa.searchParams.get("text") ?? "";
  expect(text).toMatch(/^Olá, Patrícia!/);
  expect(text.replace(/\s/g, " ")).toContain(total.replace(/\s/g, " "));
  const link = text.match(/http:\/\/localhost:\d+\/q\/\S+$/)?.[0];
  expect(link, "the message ends with the client's PDF link").toBeTruthy();
  await chat.close();
  await expect(page.getByText("Чат WhatsApp открыт")).toBeVisible();

  // A second tap repeats the same send: the same chat, nothing new stored (checked below).
  const againTab = context.waitForEvent("page");
  await page.getByRole("button", { name: "Отправить в WhatsApp" }).click();
  const again = await againTab;
  await again.waitForURL(/^https:\/\/wa\.me\//);
  expect(again.url()).toBe(chat.url());
  await again.close();

  // The client's link opens the PDF without a sign-in.
  const clientPdf = await page.request.get(link!, { headers: { cookie: "" } });
  expect(clientPdf.status()).toBe(200);
  expect(clientPdf.headers()["content-type"]).toBe("application/pdf");
  expect((await clientPdf.body()).subarray(0, 5).toString()).toBe("%PDF-");

  // After a reload the screen shows the sent quote and its chat.
  await page.reload();
  const amount = total.replace(/^R\$\s*/, "").replace(/\./g, "\\.");
  await expect(page.getByTestId("quote-sent")).toContainText(new RegExp(`Смета на R\\$\\s${amount}`));
  // Its chat opens again from the server (C-29): the browser holds no link with the client's phone before.
  const sentTab = context.waitForEvent("page");
  await page.getByTestId("quote-sent-chat").click();
  const sentChat = await sentTab;
  await sentChat.waitForURL(/^https:\/\/wa\.me\//);
  expect(sentChat.url()).toBe(chat.url());
  await sentChat.close();
  await shoot(page, "sent");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByTestId("quote-sent")).toBeVisible();
  await shoot(page, "sent");

  // The server stored it: sent with a validity date, order moved on, message logged, journal entry.
  const db = ownerDb();
  await db.connect();
  try {
    const row = (
      await db.query<{
        status: string;
        sent: boolean;
        valid: boolean;
        messages: string;
        wa: string | null;
        journal: string;
      }>(
        `select o.status,
                q.sent_at is not null as sent,
                q.valid_until > q.sent_at as valid,
                (select count(*) from message_queue m where m.order_id = o.id) as messages,
                (select m.wa_link from message_queue m where m.order_id = o.id and m.kind = 'service' and m.status = 'prepared') as wa,
                (select count(*) from audit_events a where a.entity_id = q.id::text and a.action = 'send_prepared') as journal
           from orders o join quotes q on q.order_id = o.id
          where o.title = $1`,
        [MARK],
      )
    ).rows[0];
    expect(row).toMatchObject({
      status: "quote_sent",
      sent: true,
      valid: true,
      messages: "1",
      wa: chat.url(),
      // The send and the chat opened again.
      journal: "2",
    });
  } finally {
    await db.end();
  }
});
