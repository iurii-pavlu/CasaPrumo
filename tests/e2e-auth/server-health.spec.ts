import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-44b (BACKEND §19) on the real database (the second server of
 * playwright.auth.config.ts, `CP_DATA_SOURCE=db`): Settings → Server shows
 * the numbers the server recorded (here one minute written as the worker
 * would), the last 24 hours and the incidents, instead of the demo values.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";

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

/** One minute as `server_metrics_collect` writes it: load 2,00 on 4 cores, 4 of 8 GB, 20 of 80 GB. */
const recordMinute = (at: Date) =>
  withOwnerDb((db) =>
    db.query(
      `insert into server_metrics (resolution, ts, load1_x100, load5_x100, load15_x100, cores, mem_used_mib,
         mem_total_mib, swap_used_mib, swap_total_mib, disk_used_mib, disk_total_mib, uptime_seconds,
         db_size_mib, db_connections, queue_backlog, wal_lag_minutes, backup_age_minutes)
       values ('minute', $1, 200, 150, 100, 4, 4096, 8192, 0, 0, 20480, 81920, 259200, 300, 7, 2, 1, 120)
       on conflict (resolution, ts) do nothing`,
      [at],
    ),
  );

const removeMinute = (at: Date) =>
  withOwnerDb((db) => db.query(`delete from server_metrics where resolution = 'minute' and ts = $1`, [at]));

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b44b-${name}-${width}.png`, fullPage: true });
}

test("owner: Settings → Server shows the recorded health", async ({ page, context }, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.31" });
  const minute = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  await recordMinute(minute);
  try {
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await page.goto("/settings/server");

    await expect(page.getByTestId("server-live")).toContainText("Данные на");
    await expect(page.getByTestId("health-cpu")).toContainText("50%");
    await expect(page.getByTestId("health-cpu")).toContainText("Нагрузка 2,00");
    await expect(page.getByTestId("health-memory")).toContainText("4,0 из 8 ГБ");
    await expect(page.getByTestId("health-disk")).toContainText("60 ГБ свободно");
    await expect(page.getByTestId("health-latency")).toContainText("не измеряется");
    await expect(page.getByTestId("server-day-cpu")).toContainText("сейчас 50%");
    await expect(page.getByTestId("server-services")).toContainText("Сервер работает 3 дня");
    await shoot(page, "server");
    await page.setViewportSize({ width: 390, height: 844 });
    await shoot(page, "server");
  } finally {
    await removeMinute(minute);
  }
});
