import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-13b and B-14 on the real database (the second server of
 * playwright.auth.config.ts, `CP_DATA_SOURCE=db`): the owner types a new lead,
 * the server saves the client, the lead and the order, and the card shows in
 * «Новая заявка»; then the order is moved to «Смета отправлена» from the
 * client panel and the move is in the journal. Rows of an earlier run are
 * removed first (journal entries stay: the journal is append-only).
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
/** A phone no seeded client has: "(47) 90000-1313". */
const PHONE_E164 = "+5547900001313";
const MARK = "E2E B-13b lead";

test.use({ baseURL: `http://localhost:${DB_PORT}` });

function ownerDb(): Client {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  return new Client({ connectionString: process.env.DATABASE_URL });
}

async function cleanUp(): Promise<void> {
  const db = ownerDb();
  await db.connect();
  try {
    await db.query("begin");
    await db.query(`delete from orders where title = $1`, [MARK]);
    await db.query(`delete from leads where client_id in (select id from clients where phone_e164 = $1)`, [
      PHONE_E164,
    ]);
    await db.query(`delete from clients where phone_e164 = $1`, [PHONE_E164]);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.end();
  }
}

async function savedRows() {
  const db = ownerDb();
  await db.connect();
  try {
    const { rows } = await db.query<{
      number: number;
      status: string;
      campaign_code: string;
      marketing_consent: boolean;
      moves: string;
    }>(
      `select o.number, o.status, l.campaign_code, c.marketing_consent,
              (select count(*) from audit_events a where a.entity_id = o.id::text and a.action = 'update') as moves
         from orders o join leads l on l.id = o.lead_id join clients c on c.id = o.client_id
        where o.title = $1`,
      [MARK],
    );
    return rows;
  } finally {
    await db.end();
  }
}

test("owner: a new lead is saved on the server and moved along the pipeline", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "one lead per run");
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.23" });
  await cleanUp();

  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);

  await page.goto("/orders");
  await page.getByRole("button", { name: "+ Новая заявка" }).click();
  const sheet = page.getByRole("dialog", { name: "Новая заявка" });
  await sheet.getByLabel("Текст из WhatsApp или ссылка wa.me").fill("Olá! Quero instalar uma cortina (IG03)");
  await sheet.getByLabel("Телефон").fill("(47) 90000-1313");
  await sheet.getByLabel("Имя").fill("Teste E2E");
  await sheet.getByLabel("Задача").fill(MARK);
  await sheet.getByLabel("Согласие на рассылки").check();
  await sheet.getByRole("button", { name: "Сохранить заявку" }).click();
  await expect(sheet).toHaveCount(0);

  const [saved] = await savedRows();
  expect(saved).toMatchObject({ status: "new_lead", campaign_code: "IG03", marketing_consent: true });
  const id = String(saved!.number).padStart(4, "0");
  const card = page.getByTestId(`order-card-${id}`);
  await expect(card).toContainText("Teste E2E");
  await expect(page.getByTestId("column-new_lead").getByTestId(`order-card-${id}`)).toBeVisible();

  await card.getByRole("button").first().click();
  await page
    .getByTestId("client-aside")
    .getByLabel("Переместить в…")
    .selectOption({ label: "Смета отправлена" });
  await expect(page.getByTestId("column-quote_sent").getByTestId(`order-card-${id}`)).toBeVisible();
  await expect.poll(async () => (await savedRows())[0]).toMatchObject({ status: "quote_sent", moves: "1" });
  await page.screenshot({ path: `test-results/screens/b13b-new-lead-1440.png`, fullPage: true });
});
