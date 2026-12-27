import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { officialHolidays } from "../../src/lib/holidays";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-02 on the real database (`CP_DATA_SOURCE=db`): the owner changes the working hours and the
 * holiday list in Settings → Компания. A wrong time is refused on its day; the saved week, a
 * holiday marked as a working day and an added day survive a reload and are journalled. The two
 * settings are removed in `finally` so the other specs see the defaults.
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
  withOwnerDb((db) =>
    db.query("delete from settings where key in ('company.workingHours', 'company.holidays')"),
  );

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/c02-${name}-${width}.png`, fullPage: true });
}

/** A day of next year that is on no official list, whatever the year is. */
const nextYear = new Date().getUTCFullYear() + 1;
const OWN_DAY = `${nextYear}-03-10`;
/** The last national holiday of the list: still ahead whenever the list is kept up to date. */
const OFFICIAL = officialHolidays.filter((h) => h.scope === "BR").at(-1)!;

test("owner: working hours and holidays are saved and journalled", async ({ page, context }, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  await reset();
  try {
    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.102" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto("/settings/company");
    const hours = page.getByTestId("company-hours");
    await expect(hours).toContainText("08:00–12:00");
    await hours.getByRole("button", { name: "Изменить" }).click();
    await hours.getByLabel("Пятница: конец").fill("07:00");
    await hours.getByRole("button", { name: "Сохранить" }).click();
    await expect(hours.getByText("Конец должен быть позже начала")).toBeVisible();
    await hours.getByLabel("Пятница: конец").fill("17:00");
    await hours.getByLabel("Суббота", { exact: true }).uncheck();
    await shoot(page, "hours-form");
    await hours.getByRole("button", { name: "Сохранить" }).click();
    await expect(page.getByText("Рабочие часы сохранены")).toBeVisible();
    await expect(hours).toContainText("08:00–17:00");

    const holidays = page.getByTestId("company-holidays");
    const official = page.getByTestId(`holiday-${OFFICIAL.date}:BR`);
    await official.getByRole("button").click();
    await expect(page.getByText("Отмечено: работаем в этот день")).toBeVisible();
    await expect(official).toContainText("Вся Бразилия · работаем");

    await holidays.getByRole("button", { name: "Добавить выходной" }).click();
    const form = page.getByTestId("holiday-add-form");
    await form.getByLabel("Дата").fill(OWN_DAY);
    await form.getByRole("button", { name: "Добавить" }).click();
    await expect(form.getByText("Введите название до 60 букв")).toBeVisible();
    await form.getByLabel("Название").fill("Отпуск");
    await form.getByLabel("Где").selectOption("blumenau");
    await form.getByRole("button", { name: "Добавить" }).click();
    await expect(page.getByText("Выходной добавлен")).toBeVisible();

    await page.reload();
    await expect(hours).toContainText("08:00–17:00");
    await expect(official).toContainText("работаем");
    const own = page.getByTestId(`holiday-${OWN_DAY}:blumenau`);
    await expect(own).toContainText("Отпуск");
    await expect(own).toContainText("Блуменау · выходной");
    await shoot(page, "calendar");

    const journal = await withOwnerDb(async (db) => {
      const { rows } = await db.query<{ summary_ru: string }>(
        `select summary_ru from audit_events where section = 'settings'
            and entity_id in ('company.workingHours', 'company.holidays') order by seq desc limit 3`,
      );
      return rows.map((r) => r.summary_ru).reverse();
    });
    expect(journal).toEqual([
      "Рабочие часы изменены: пятница: 08:00–18:00 → 08:00–17:00; суббота: 08:00–12:00 → выходной",
      `Праздник ${OFFICIAL.date.split("-").reverse().join("/")} «${OFFICIAL.name.ru}» (вся Бразилия): работаем в этот день`,
      `Добавлен выходной 10/03/${nextYear} «Отпуск» (Блуменау)`,
    ]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(own).toBeVisible();
    await shoot(page, "calendar");
    await hours.getByRole("button", { name: "Изменить" }).click();
    await expect(hours.getByLabel("Пятница: конец")).toHaveValue("17:00");
    await shoot(page, "hours-form");
    await own.getByRole("button").click();
    await expect(page.getByText("Выходной убран")).toBeVisible();
    await expect(own).toHaveCount(0);
  } finally {
    await reset();
  }
});
