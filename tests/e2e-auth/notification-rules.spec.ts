import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-32b (BACKEND §16.3): on the real database (`CP_DATA_SOURCE=db`) the
 * owner's changes to «Уведомления в Telegram» are saved at once, survive a
 * reload and are journalled; the quiet hours too. The rows are put back in
 * `finally` so the other specs see the defaults.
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

const reset = () =>
  withOwnerDb(async (db) => {
    await db.query("delete from notification_rules");
    await db.query("delete from settings where key = 'notifications.quiet_hours'");
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b32b-${name}-${width}.png`, fullPage: true });
}

test("owner: notification rules and quiet hours are saved and journalled", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  await reset();
  try {
    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.32" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    // The code is accepted before the next page opens: a navigation now would cancel it.
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto("/settings/ai");
    const rules = page.getByTestId("notification-rules");
    await expect(rules).toContainText("Изменения сохраняются сразу и записываются в журнал.");

    await rules.getByLabel("Как часто: Новый лид").selectOption({ label: "Раз в день" });
    await expect(page.getByText("Сохранено: Новый лид")).toBeVisible();
    await rules.getByLabel("Время: Новый лид").selectOption("08:00");
    await expect(rules.getByLabel("Время: Новый лид")).toBeEnabled();
    await rules.getByLabel("Конец тихих часов").selectOption("08:00");
    await expect(page.getByText("Тихие часы: 21:00–08:00")).toBeVisible();

    await page.reload();
    await expect(rules.getByLabel("Как часто: Новый лид")).toHaveValue("daily");
    await expect(rules.getByLabel("Время: Новый лид")).toHaveValue("08:00");
    await expect(rules).toContainText("тихие часы 21:00–08:00");
    await shoot(page, "rules");

    const journal = await withOwnerDb(async (db) => {
      const { rows } = await db.query<{ summary_ru: string }>(
        "select summary_ru from audit_events where section = 'settings' and (entity_type = 'notification_rule' or entity_id = 'notifications.quiet_hours') order by seq desc limit 3",
      );
      return rows.map((r) => r.summary_ru);
    });
    expect(journal).toEqual([
      "Тихие часы уведомлений: 21:00–07:00 → 21:00–08:00",
      "Уведомление «newLead»: раз в день (09:00) → раз в день (08:00)",
      "Уведомление «newLead»: сразу → раз в день (09:00)",
    ]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(rules.getByLabel("Время: Новый лид")).toHaveValue("08:00");
    await shoot(page, "rules");
  } finally {
    await reset();
  }
});
