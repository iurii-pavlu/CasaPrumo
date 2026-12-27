import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-04 on the real database (`CP_DATA_SOURCE=db`): the owner types a day of ad
 * spend and imports a CSV whose columns the panel does not know; both survive a
 * reload, the columns are remembered, and a day changed meanwhile is not
 * overwritten unseen. The rows of the test are removed.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const CODE = "CPE04";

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
    await db.query("delete from ad_csv_columns");
  });

const csv = (rows: string[]) => ({
  name: "gastos.csv",
  mimeType: "text/csv",
  buffer: Buffer.from(["Peça;Quando;Quanto", ...rows].join("\r\n"), "utf8"),
});

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/c04-db-${name}-${width}.png`, fullPage: true });
}

test("owner: a typed day and a CSV are saved once each, and a changed day is not overwritten unseen", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in as the owner once");
  await cleanUp();
  try {
    await withOwnerDb((db) =>
      db.query("insert into campaigns (code, name, channel) values ($1, 'Teste E2E C-04', 'meta')", [CODE]),
    );
    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.104" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    const openTab = async () => {
      await page.goto("/marketing");
      await page.getByRole("tab", { name: "Кампании" }).click();
    };
    const row = page.getByTestId("campaigns-table").getByRole("row").filter({ hasText: CODE });
    const option = { label: `${CODE} · Teste E2E C-04` };
    const form = page.getByTestId("spend-form");
    const save = form.getByRole("button", { name: "Сохранить" });

    await openTab();
    await page.getByTestId("add-spend").click();
    await form.getByLabel("Кампания").selectOption(option);
    await form.getByLabel("День").fill("2026-12-20");
    await form.getByLabel("Расход, R$").fill("35,50");
    await save.click();
    await expect(page.getByText(`Расход ${CODE} сохранён`)).toBeVisible();
    await openTab();
    await expect(row).toContainText("R$ 36");

    // Somebody else changes the day while the form is open.
    await page.getByTestId("add-spend").click();
    await form.getByLabel("Кампания").selectOption(option);
    await form.getByLabel("День").fill("2026-12-20");
    await expect(form.getByLabel("Расход, R$")).toHaveValue("35,50");
    await withOwnerDb((db) =>
      db.query(
        "update ad_spend_daily set spend_cents = 4000, version = version + 1 where campaign_id = (select id from campaigns where code = $1)",
        [CODE],
      ),
    );
    await form.getByLabel("Расход, R$").fill("50");
    await save.click();
    await expect(form.getByRole("alert")).toContainText("сейчас записано R$ 40,00");
    await save.click();
    await expect(page.getByText(`Расход ${CODE} сохранён`)).toBeVisible();
    await openTab();
    await expect(row).toContainText("R$ 50");

    const sheet = page.getByTestId("import-spend");
    await page.getByTestId("import-spend-open").click();
    await sheet
      .getByLabel("Файл CSV")
      .setInputFiles(csv([`${CODE} vídeo;20/12/2026;60,00`, `${CODE} vídeo;21/12/2026;1.010,00`]));
    await expect(sheet.getByText("Укажите колонки кампании, дня и расхода")).toBeVisible();
    await sheet.getByLabel("Кампания", { exact: true }).selectOption("Peça");
    await sheet.getByLabel("День", { exact: true }).selectOption("Quando");
    await sheet.getByLabel("Расход", { exact: true }).selectOption("Quanto");
    await expect(sheet.getByTestId("import-summary")).toContainText("К загрузке дней: 2");
    // The file names no currency: the sheet says the amounts are read as reais.
    await expect(sheet.getByTestId("import-no-currency")).toBeVisible();
    await sheet.getByRole("button", { name: "Проверить" }).click();
    await expect(sheet.getByTestId("import-plan")).toContainText("Новых дней: 1, изменятся: 1");
    await shoot(page, "import");
    await sheet.getByRole("button", { name: "Загрузить", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await openTab();
    await expect(row).toContainText("R$ 1.070");
    await shoot(page, "list");

    // The next file needs no columns chosen, and the same days change nothing.
    await page.getByTestId("import-spend-open").click();
    await sheet.getByLabel("Файл CSV").setInputFiles(csv([`${CODE} vídeo;21/12/2026;1.010,00`]));
    await sheet.getByRole("button", { name: "Проверить" }).click();
    await expect(sheet.getByTestId("import-plan")).toContainText("без изменений: 1");
    await expect(sheet.getByRole("button", { name: "Загрузить", exact: true })).toBeDisabled();
  } finally {
    await cleanUp();
  }
});
