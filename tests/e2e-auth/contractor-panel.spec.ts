import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor, resetTwoFactorFor } from "./two-factor";

/**
 * C-15 on the real sign-in and database: an ads contractor opens their panel
 * and finds own campaigns with what they brought, never another contractor's
 * campaign or a client's name; the report is journalled and another
 * contractor's is refused. The owner previews either. The invented rows are
 * removed.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const ME = "anuncios@agencia-exemplo.example";
const OTHER = "outro.prestador@agencia-exemplo.example";
const MINE = "CPE15";
const THEIRS = "CPF15";
const CLIENT = "Cliente Sigiloso";
const PHONES = ["+5547900001515", "+5547900001516"];
const TODAY = "(now() at time zone 'America/Sao_Paulo')::date";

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
    const codes = [[MINE, THEIRS]];
    await db.query(
      "delete from ad_spend_daily where campaign_id in (select id from campaigns where code = any($1))",
      codes,
    );
    await db.query("delete from campaigns where code = any($1)", codes);
    const orders =
      "select o.id from orders o join clients c on c.id = o.client_id where c.phone_e164 = any($1)";
    await db.query(`delete from metric_events where order_id in (${orders})`, [PHONES]);
    await db.query(`delete from orders where id in (${orders})`, [PHONES]);
    await db.query("delete from clients where phone_e164 = any($1)", [PHONES]);
    await db.query("delete from users where email = $1", [OTHER]);
  });

/** A second ads contractor, one campaign each with spend and one paid order; returns their ids. */
const prepare = () =>
  withOwnerDb(async (db) => {
    await db.query(
      `insert into users (name, email, role, status, contractor_work)
       values ('Outro Prestador', $1, 'contractor', 'active', '{ads}')`,
      [OTHER],
    );
    const sides = [
      { code: MINE, name: "Teste E2E C-15 · Reels", email: ME, spend: 10_000, cents: 60_000 },
      { code: THEIRS, name: "Campanha do outro", email: OTHER, spend: 77_700, cents: 91_300 },
    ];
    for (const [i, side] of sides.entries()) {
      await db.query(
        `insert into campaigns (code, name, channel, contractor_id) select $1, $2, 'meta', id from users where email = $3`,
        [side.code, side.name, side.email],
      );
      await db.query(
        `insert into ad_spend_daily (campaign_id, date, spend_cents, source)
         select id, ${TODAY} - n, $2, 'manual' from campaigns, unnest(array[0, 1]) as n where code = $1`,
        [side.code, side.spend],
      );
      await db.query(
        `with c as (
           insert into clients (name, phone_e164, city_id, source, campaign_code)
           select $1, $2, id, 'ig_ads', $3 from cities where slug = 'blumenau' returning id, city_id)
         insert into orders (client_id, city_id, title, status, final_amount_cents, paid_at, paid_override_by, paid_override_reason)
         select c.id, c.city_id, 'Teste E2E C-15', 'paid', $4, now(), (select id from users where email = $5), 'e2e' from c`,
        [CLIENT, PHONES[i], side.code, side.cents, OWNER],
      );
    }
    const { rows } = await db.query<{ email: string; id: string }>(
      "select email, id from users where email = any($1)",
      [[ME, OTHER]],
    );
    const id = (email: string) => rows.find((r) => r.email === email)!.id;
    return { me: id(ME), other: id(OTHER) };
  });

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, email);
}

/** The screen at the phone's width and the computer's. */
async function shoot(page: Page, name: string) {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.screenshot({ path: `test-results/screens/c15-db-${name}-${width}.png`, fullPage: true });
  }
}

const report = (contractor: string) =>
  `/api/exports/contractor-report?${new URLSearchParams({ c: contractor, period: "7", city: "all" })}`;

test("a contractor sees own campaigns only; the report is journalled, another's is refused", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in once; the 390 px look is taken in it");
  await cleanUp();
  try {
    const { me, other } = await prepare();
    execFileSync(process.execPath, ["--import", "./scripts/ts-paths.mts", "scripts/set-password.mts", ME], {
      input: `${E2E_PASSWORD}\n`,
      stdio: ["pipe", "inherit", "inherit"],
    });
    resetTwoFactorFor(ME);
    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.115" });
    expect((await page.request.get(report(me))).status()).toBe(401);
    await signIn(page, ME);
    await expect(page).toHaveURL(/\/partner-panel$/);

    const campaigns = page.getByTestId("contractor-campaigns");
    const row = campaigns.getByRole("row").filter({ hasText: MINE });
    // R$ 100 on two days, one paid order of R$ 600: CAC R$ 200, ROAS 3,0.
    await expect(row).toContainText("R$ 200");
    await expect(row).toContainText("R$ 600");
    await expect(row).toContainText("3,0");
    await expect(row).toContainText("Все города");
    await expect(page.getByTestId("contractor-kpi-cac")).toContainText("мало данных");
    await expect(page.getByTestId("contractor-spend-through")).toContainText("Meta Ads по");
    await expect(page.getByTestId("contractor-preview-note")).toHaveCount(0);
    const nothingForeign = async () => {
      const html = await page.content();
      for (const text of [THEIRS, "Campanha do outro", "Outro Prestador", CLIENT, "90000-1515", ...PHONES])
        expect(html, text).not.toContain(text);
    };
    await nothingForeign();
    await shoot(page, "contractor");

    // Another person's id in the address changes nothing.
    await page.goto(`/partner-panel?c=${other}&period=30`);
    await expect(row).toBeVisible();
    await expect(page.getByTestId("contractor-period-30")).toHaveAttribute("aria-pressed", "true");
    await nothingForeign();
    for (const path of ["/marketing", "/metrics", "/orders", "/finance", "/reports"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/partner-panel$/);
    }

    expect((await page.request.get(report(other))).status()).toBe(403);
    expect((await page.request.get("/api/exports/contractor-report")).status()).toBe(400);
    expect((await page.request.get("/api/exports/ledger")).status()).toBe(403);
    const download = page.waitForEvent("download");
    await page.getByTestId("contractor-download").click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(
      /^casa-prumo-contractor-\d{4}-\d\d-\d\d-\d{4}-\d\d-\d\d-all\.csv$/,
    );
    const csv = await (await page.request.get(report(me))).text();
    expect(csv).toContain(`${MINE};Teste E2E C-15 · Reels;Meta Ads;Все города;Идёт;200,00;0;0;1;600,00`);
    expect(csv).not.toContain(THEIRS);
    expect(csv).not.toContain(CLIENT);
    const journal = await withOwnerDb(
      async (db) =>
        (
          await db.query<{ actor_id: string; section: string; whose: string }>(
            `select actor_id, section, diff #>> '{after,filters,contractorId}' as whose from audit_events
             where action = 'export' and entity_type = 'contractor_report' and entity_id = $1 order by seq desc`,
            [file.suggestedFilename()],
          )
        ).rows,
    );
    // The button's file and the one read above; the refused one left none.
    expect(journal.slice(0, 2)).toEqual([
      { actor_id: me, section: "marketing", whose: me },
      { actor_id: me, section: "marketing", whose: me },
    ]);
    expect(journal.some((e) => e.whose === other)).toBe(false);

    // The owner previews any contractor, one at a time.
    await context.clearCookies();
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.116" });
    await signIn(page, OWNER);
    await page.goto(`/partner-panel?c=${other}`);
    await expect(page.getByTestId("contractor-name")).toHaveText("Панель подрядчика: Outro Prestador");
    await expect(page.getByTestId("contractor-preview-note")).toBeVisible();
    await expect(campaigns).toContainText(THEIRS);
    await expect(campaigns).not.toContainText(MINE);
    await shoot(page, "owner-preview");
    await page.getByTestId(`contractor-pick-${me}`).click();
    await expect(campaigns).toContainText(MINE);
    await expect(campaigns).not.toContainText(THEIRS);
  } finally {
    resetTwoFactorFor(ME);
    await cleanUp();
  }
});
