import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-12 on the real database (`CP_DATA_SOURCE=db`): Marketing shows what a
 * campaign cost and brought, the events lead to their order and case, and
 * nothing invented is left (no site, no social figures). The invented campaign,
 * client, order and case are removed.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const CODE = "CPE12";
const PHONE = "+5547900001212";
const NAME = "Cliente E2E C-12";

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

const cleanUp = () =>
  withOwnerDb(async (db) => {
    const orders = "select o.id from orders o join clients c on c.id = o.client_id where c.phone_e164 = $1";
    await db.query("delete from metric_events where campaign_code = $1", [CODE]);
    await db.query(`delete from cases where order_id in (${orders})`, [PHONE]);
    await db.query(`delete from orders where id in (${orders})`, [PHONE]);
    await db.query("delete from leads where campaign_code = $1", [CODE]);
    await db.query("delete from clients where phone_e164 = $1", [PHONE]);
    await db.query(
      "delete from ad_spend_daily where campaign_id in (select id from campaigns where code = $1)",
      [CODE],
    );
    await db.query("delete from campaigns where code = $1", [CODE]);
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/c12-db-${name}-${width}.png`, fullPage: true });
}

test("owner: a campaign's figures, and events that open their order and case", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  await cleanUp();
  try {
    const number = await withOwnerDb(async (db) => {
      await db.query("insert into campaigns (code, name, channel) values ($1, 'Teste E2E C-12', 'meta')", [
        CODE,
      ]);
      await db.query(
        `insert into ad_spend_daily (campaign_id, date, spend_cents, source)
         select id, (now() at time zone 'America/Sao_Paulo')::date, 12345, 'manual' from campaigns where code = $1`,
        [CODE],
      );
      await db.query(
        `with c as (
           insert into clients (name, phone_e164, city_id, district, source, campaign_code)
           select $3, $1, id, 'Centro', 'ig_ads', $2 from cities where slug = 'blumenau' returning id, city_id),
         l as (
           insert into leads (client_id, source, campaign_code, first_message_at)
           select id, 'ig_ads', $2, now() from c returning id)
         insert into orders (client_id, lead_id, city_id, title, status, final_amount_cents, paid_at, paid_override_by, paid_override_reason)
         select c.id, l.id, c.city_id, 'Suporte de TV', 'paid', 70000, now(), (select id from users where email = $4), 'e2e'
         from c, l`,
        [PHONE, CODE, NAME, OWNER],
      );
      await db.query(
        `insert into metric_events (ts, stage, channel, campaign_code, city_id, lead_id, order_id, source, idempotency_key)
         select now(), 'lead_qualified', 'ig_ads', $1, o.city_id, l.id, o.id, 'app', 'e2e:c12:lead'
         from leads l join orders o on o.lead_id = l.id where l.campaign_code = $1`,
        [CODE],
      );
      const { rows } = await db.query<{ number: number }>(
        `with o as (select o.id, o.number from orders o join clients c on c.id = o.client_id where c.phone_e164 = $1),
              k as (insert into cases (order_id, type, opened_at, sla_due_at, description)
                    select id, 'complaint', now() - interval '2 days', now() - interval '1 day', 'Risco na parede' from o)
         select number from o`,
        [PHONE],
      );
      return String(rows[0]!.number).padStart(4, "0");
    });

    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.112" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto("/marketing");
    // Nothing invented on real data.
    await expect(page.getByTestId("no-site")).toContainText("Сайта пока нет");
    await page.getByRole("tab", { name: "Соцсети" }).click();
    await expect(page.getByTestId("social-table")).toContainText("Цифр пока нет");
    await page.getByRole("tab", { name: "Каналы" }).click();

    await page.getByRole("button", { name: "30 дней", exact: true }).click();
    const table = page.getByTestId("channels-table");
    await expect(table.getByRole("row").filter({ hasText: "Meta Ads" })).toContainText("R$");
    // A campaign of every city: its spend stands apart and the city has no CAC.
    await page.getByRole("button", { name: "Блуменау", exact: true }).click();
    const meta = table.getByRole("row").filter({ hasText: "Meta Ads" });
    await expect(meta).toContainText("на все города");
    await expect(meta.getByRole("cell").nth(6)).toHaveText("—");
    await expect(page.getByTestId("city-cac")).toHaveText("—");
    await shoot(page, "city");
    await page.getByRole("button", { name: "Все города", exact: true }).click();
    await shoot(page, "screen");

    await meta.getByRole("button").click();
    await page.getByRole("button", { name: `Открыть ссылки кампании ${CODE}` }).click();
    const figures = page.getByTestId("campaign-figures");
    await expect(figures).toContainText("30 дней ·");
    for (const fact of ["РасходR$ 123", "Лиды1", "Заказы1", "ВыручкаR$ 700", "CACR$ 123", "ROAS5,7"])
      await expect(figures).toContainText(fact);
    await shoot(page, "campaign");
    await page.keyboard.press("Escape");

    const events = page.getByTestId("marketing-events").getByRole("article").filter({ hasText: NAME });
    await expect(events).toHaveCount(3);
    const paid = events.filter({ hasText: "R$ 700,00" });
    await expect(paid).toContainText(`Заказ #${number}, отмечен оплаченным вручную`);
    await expect(paid.getByRole("link", { name: "Открыть заказ" })).toHaveAttribute(
      "href",
      `/orders?order=${number}`,
    );
    await expect(events.filter({ hasText: "Новый лид" })).toContainText(`${NAME}, Centro — Suporte de TV`);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/marketing");
    await expect(events).toHaveCount(3);
    await shoot(page, "screen");
    await page.setViewportSize({ width: 1440, height: 900 });
    const complaint = events.filter({ hasText: "Risco na parede" });
    await expect(complaint).toContainText("Ответ просрочен");
    await complaint.getByRole("link", { name: "Открыть кейс" }).click();
    await expect(page.getByTestId("case-sheet")).toContainText("Risco na parede");
    await expect(page).toHaveURL(/\/orders\?tab=cases$/);
  } finally {
    await cleanUp();
  }
});
