import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-01 on the real database (`CP_DATA_SOURCE=db`): the owner creates a campaign
 * in Marketing → «Кампании». Without the company's phone the sheet says where
 * to enter it; with it the WhatsApp link is ready. A lead typed with the code
 * gets the campaign's source and is counted. The rows of the test are removed.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const CODE = "CPE01";
const PHONE_E164 = "+5547900001414";
const MARK = "E2E C-01 lead";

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
    await db.query("delete from metric_events where campaign_code = $1", [CODE]);
    await db.query("delete from orders where title = $1", [MARK]);
    await db.query("delete from leads where campaign_code = $1", [CODE]);
    await db.query("delete from clients where phone_e164 = $1", [PHONE_E164]);
    await db.query("delete from campaigns where code = $1", [CODE]);
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/c01-db-${name}-${width}.png`, fullPage: true });
}

test("owner: a campaign gets its WhatsApp link, and a lead with its code is counted", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in as the owner once");
  await cleanUp();
  // The highest version wins, so an earlier spec's or run's legal data does not matter.
  const version = await withOwnerDb(async (db) => {
    const { rows } = await db.query<{ v: number }>(
      "select coalesce(max(version), 0)::int + 1 as v from settings where key = 'company.legal'",
    );
    return rows[0]!.v;
  });
  const setPhone = (v: number, phone?: string) =>
    withOwnerDb((db) =>
      db.query(
        "insert into settings (key, value, version, effective_from) values ('company.legal', $1, $2, now())",
        [JSON.stringify({ tradeName: "Casa Prumo", ...(phone && { phone }) }), v],
      ),
    );
  try {
    await setPhone(version);
    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.101" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto("/marketing");
    await page.getByRole("tab", { name: "Кампании" }).click();
    await page.getByTestId("add-campaign").click();
    const form = page.getByTestId("new-campaign-form");
    await form.getByLabel("Название").fill("Teste E2E · Stories");
    await form.getByLabel("Канал").selectOption("google_ads");
    await form.getByLabel("Код").fill("ig03");
    await form.getByRole("button", { name: "Создать кампанию" }).click();
    await expect(form.getByText("Такой код уже есть")).toBeVisible();
    await form.getByLabel("Код").fill(CODE);
    await form.getByRole("button", { name: "Создать кампанию" }).click();
    const sheet = page.getByTestId("campaign-sheet");
    await expect(sheet.getByTestId("campaign-no-phone")).toBeVisible();

    await setPhone(version + 1, "(47) 90000-0000");
    await page.reload();
    await page.getByRole("tab", { name: "Кампании" }).click();
    await page.getByRole("button", { name: `Открыть ссылки кампании ${CODE}` }).click();
    await expect(sheet.getByTestId("campaign-wa-link")).toHaveText(
      `https://wa.me/5547900000000?text=Ol%C3%A1!%20Quero%20um%20or%C3%A7amento%20%28${CODE}%29`,
    );
    await shoot(page, "links");

    await page.goto("/orders");
    await page.getByRole("button", { name: "+ Новая заявка" }).click();
    const lead = page.getByRole("dialog", { name: "Новая заявка" });
    await lead.getByLabel("Код кампании").fill(CODE);
    await expect(lead.getByText(`Код кампании найден: ${CODE}`)).toBeVisible();
    await expect(lead.getByLabel("Источник")).toHaveValue("google_ads");
    await lead.getByLabel("Телефон").fill("(47) 90000-1414");
    await lead.getByLabel("Имя").fill("Teste Campanha");
    await lead.getByLabel("Задача").fill(MARK);
    await lead.getByRole("button", { name: "Сохранить заявку" }).click();
    await expect(lead).toHaveCount(0);

    await page.goto("/marketing");
    await page.getByRole("tab", { name: "Кампании" }).click();
    const row = page.getByTestId("campaigns-table").getByRole("row").filter({ hasText: CODE });
    await expect(row.getByRole("cell").nth(2)).toHaveText("1");
    await shoot(page, "list");

    await row.getByRole("button").click();
    await sheet.getByRole("button", { name: "Закрыть кампанию" }).click();
    await expect(sheet.getByRole("button", { name: "Открыть снова" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(row).toContainText("Закрыта");
  } finally {
    await withOwnerDb((db) =>
      db.query("delete from settings where key = 'company.legal' and version >= $1", [version]),
    );
    await cleanUp();
  }
});
