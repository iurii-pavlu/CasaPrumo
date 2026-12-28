import { existsSync } from "node:fs";
import { Client } from "pg";
import { formatMoneyWhole } from "../../src/lib/format";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-07 on the real database (`CP_DATA_SOURCE=db`): ad spend and paid orders give
 * Metrics its CAC per channel and blended, in «Каналы» and «Юнит-экономика».
 * The expected figures are counted here from the tables, not from the view the
 * screen reads. The invented campaign, client and order are removed.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const CODE = "CPE07";
const PHONE = "+5547900000707";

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
    await db.query(
      "delete from ad_spend_daily where campaign_id in (select id from campaigns where code = $1)",
      [CODE],
    );
    await db.query("delete from campaigns where code = $1", [CODE]);
    const orders = "select o.id from orders o join clients c on c.id = o.client_id where c.phone_e164 = $1";
    await db.query(`delete from metric_events where order_id in (${orders})`, [PHONE]);
    await db.query(`delete from orders where id in (${orders})`, [PHONE]);
    await db.query("delete from clients where phone_e164 = $1", [PHONE]);
  });

const TODAY = "(now() at time zone 'America/Sao_Paulo')::date";

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/c07-db-${name}-${width}.png`, fullPage: true });
}

test("owner: ad spend and paid orders give the CAC of Meta Ads and of all channels", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  await cleanUp();
  try {
    const expected = await withOwnerDb(async (db) => {
      await db.query("insert into campaigns (code, name, channel) values ($1, 'Teste E2E C-07', 'meta')", [
        CODE,
      ]);
      await db.query(
        `insert into ad_spend_daily (campaign_id, date, spend_cents, source)
         select id, ${TODAY} - n, 12345, 'manual' from campaigns, unnest(array[0, 1]) as n where code = $1`,
        [CODE],
      );
      await db.query(
        `with c as (
           insert into clients (name, phone_e164, city_id, source, campaign_code)
           select 'Cliente E2E', $1, id, 'ig_ads', $2 from cities where slug = 'blumenau' returning id, city_id)
         insert into orders (client_id, city_id, title, status, final_amount_cents, paid_at, paid_override_by, paid_override_reason)
         select c.id, c.city_id, 'Teste E2E C-07', 'paid', 70000, now(), (select id from users where email = $3), 'e2e'
         from c`,
        [PHONE, CODE, OWNER],
      );
      const { rows } = await db.query<{ spend: string; paid: string; all_spend: string; all_paid: string }>(
        `with s as (select a.spend_cents, ca.channel from ad_spend_daily a join campaigns ca on ca.id = a.campaign_id
                    where a.date between ${TODAY} - 6 and ${TODAY}),
              p as (select coalesce(l.source, c.source) as source from orders o join clients c on c.id = o.client_id
                    left join leads l on l.id = o.lead_id
                    where o.status = 'paid' and o.deleted_at is null
                      and (o.paid_at at time zone 'America/Sao_Paulo')::date between ${TODAY} - 6 and ${TODAY})
         select (select sum(spend_cents) from s where channel = 'meta') as spend,
                (select count(*) from p where source = 'ig_ads') as paid,
                (select sum(spend_cents) from s) as all_spend, (select count(*) from p) as all_paid`,
      );
      const r = rows[0]!;
      return {
        spend: formatMoneyWhole(Number(r.spend)),
        cac: formatMoneyWhole(Math.round(Number(r.spend) / Number(r.paid))),
        blended: formatMoneyWhole(Math.round(Number(r.all_spend) / Number(r.all_paid))),
      };
    });

    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.107" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto("/metrics?tab=channels");
    const table = page.getByTestId("metrics-tab-channels").getByTestId("metrics-channels");
    const meta = table.getByRole("row").filter({ hasText: "Meta Ads → WhatsApp" });
    await expect(meta.getByRole("cell").nth(1)).toContainText(expected.spend);
    await expect(meta.getByRole("cell").last()).toHaveText(expected.cac);
    await expect(table.locator("tfoot tr").getByRole("cell").last()).toHaveText(expected.blended);
    // C-13: how fresh each source is. This server stands in for the Vercel test site (VERCEL=1), where
    // no background job runs and the strip says so without a warning; the spend above was entered just now.
    const sources = page.getByTestId("metrics-tab-channels").getByTestId("data-sources");
    await expect(sources.getByTestId("source-meta")).toContainText("вручную, внесено сегодня");
    await expect(sources.getByTestId("source-meta")).not.toContainText("проверьте");
    await expect(sources.getByTestId("source-panel")).toContainText("на тестовом сайте не работает");
    await expect(sources.getByTestId("source-panel")).not.toContainText("проверьте");
    await expect(sources.getByTestId("source-pix")).toContainText("тестовый режим, без банка");
    await expect(sources.getByTestId("source-ga4")).toContainText("не подключено");
    await shoot(page, "channels");

    await page.goto("/metrics?tab=unit");
    const unit = page.getByTestId("metrics-tab-unit").getByTestId("unit-economics");
    await expect(unit).toContainText("CAC Meta Ads");
    await expect(unit).toContainText("CAC смешанный, все каналы");
    await expect(unit).not.toContainText("Маржу заказа видит только владелец");
    await shoot(page, "unit");
    await page.setViewportSize({ width: 390, height: 844 });
    await shoot(page, "unit");
    await page.goto("/metrics?tab=channels");
    await expect(table).toBeVisible();
    await shoot(page, "channels");
  } finally {
    await cleanUp();
  }
});
