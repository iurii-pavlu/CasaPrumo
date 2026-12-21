import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-34b (BACKEND §20.1) on the real database (the second server of
 * playwright.auth.config.ts, `CP_DATA_SOURCE=db`): Metrics shows the sprint's
 * main metric, its trend and the channels' counts from `metric_events`. The
 * test adds a dozen invented funnel steps of the last hour, so the card has
 * enough leads for a share, and removes them at the end.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const KEY = "e2e-b34b:";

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

/** Leads and agreed quotes of today and the 6 São Paulo days before, as the card counts them. */
const weekCounts = () =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ leads: number; agreed: number }>(
      `select count(*) filter (where stage = 'lead_qualified')::int as leads,
              count(*) filter (where stage = 'quote_accepted')::int as agreed
       from metric_events
       where ts >= ((now() at time zone 'America/Sao_Paulo')::date - 6)::timestamp at time zone 'America/Sao_Paulo'
         and ts < now()`,
    );
    return rows[0]!;
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b34b-${name}-${width}.png`, fullPage: true });
}

test("owner: the main metric, its trend and the channels from the funnel events", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.33" });
  await withOwnerDb((db) =>
    db.query(
      // An agreement names its order (any order will do for a count).
      `insert into metric_events (ts, stage, channel, order_id, source, idempotency_key)
       select now() - interval '1 hour', s.stage::funnel_stage, 'google_maps',
              case when s.stage = 'quote_accepted' then (select id from orders order by number limit 1) end,
              'app', $1 || s.stage || ':' || g
       from (values ('dialog_started', 12), ('lead_qualified', 12), ('quote_accepted', 4)) as s(stage, n),
            generate_series(1, s.n) as g`,
      [KEY],
    ),
  );
  try {
    const { leads, agreed } = await weekCounts();
    const share = Math.round((agreed / leads) * 100);

    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await page.goto("/metrics");
    const card = page.getByTestId("omtm");
    await expect(card).toBeVisible();
    await expect(page.getByTestId("omtm-value")).toHaveText(`${share}%`);
    await expect(card).toContainText(`${agreed} из ${leads} заявок за 7 дней`);
    await expect(page.getByTestId("omtm-few")).toHaveCount(0);
    // The invented steps are Google Maps leads of the last hour.
    await expect(card).toContainText("Google Maps");
    await expect(page.getByTestId("omtm-trend-chart")).toBeVisible();
    await expect(page.getByTestId("metrics-channels")).toBeVisible();
    await shoot(page, "metrics");
    await page.setViewportSize({ width: 390, height: 844 });
    await shoot(page, "metrics");
  } finally {
    await withOwnerDb((db) =>
      db.query(`delete from metric_events where idempotency_key like $1`, [`${KEY}%`]),
    );
  }
});
