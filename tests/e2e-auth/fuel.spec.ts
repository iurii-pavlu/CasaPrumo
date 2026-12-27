import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-49b on the real database (`CP_DATA_SOURCE=db`): the owner gives the lead installer of order
 * #0151 a car in Settings → Компания → «Топливо и машины», enters the order's distance one way in
 * the client panel (the round trip shows under the field), and the quote's margin card counts the
 * fuel by that distance. The setting and the distance are taken away again in `finally`.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const ORDER = 151;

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

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b49b-${name}-${width}.png`, fullPage: true });
}

test("owner: a car, the order's distance and the fuel in the margin", async ({ page, context }, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // The order's lead installer (largest share), whose car the margin counts; else any active installer.
  const lead = await withOwnerDb(async (db) => {
    const { rows } = await db.query<{ name: string; on_order: boolean }>(
      `select u.name, true as on_order from order_installers oi join orders o on o.id = oi.order_id
         join users u on u.id = oi.user_id
        where o.number = $1 and u.status = 'active' order by oi.share_bp desc, oi.user_id limit 1`,
      [ORDER],
    );
    if (rows[0]) return rows[0];
    const other = await db.query<{ name: string; on_order: boolean }>(
      "select name, false as on_order from users where role = 'installer' and status = 'active' order by name limit 1",
    );
    return other.rows[0]!;
  });
  try {
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.50" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto("/settings/company");
    const card = page.getByTestId("company-fuel");
    await expect(card).toContainText("Ещё не сохранено");
    await card.getByRole("button", { name: "Добавить машину" }).click();
    const car = card.getByTestId("fuel-car");
    await car.getByLabel("Машина").fill("Fiat Strada");
    await car.getByLabel("Расход, км/л").fill("0");
    await card.getByRole("button", { name: "Сохранить" }).click();
    await expect(card.getByText("Введите расход от 1 до 50 км/л")).toBeVisible();
    await car.getByLabel("Расход, км/л").fill("10");
    await car.getByLabel("Мастер").selectOption({ label: lead.name });
    await card.getByRole("button", { name: "Сохранить" }).click();
    await expect(page.getByText("Топливо и машины сохранены")).toBeVisible();
    await expect(card).not.toContainText("Ещё не сохранено");
    await shoot(page, "fuel-settings");

    const summary = await withOwnerDb(async (db) => {
      const { rows } = await db.query<{ summary_ru: string }>(
        "select summary_ru from audit_events where section = 'settings' and entity_id = 'travel.fuel' order by seq desc limit 1",
      );
      return rows[0]?.summary_ru;
    });
    expect(summary).toContain("машина «Fiat Strada» добавлена: gasolina comum, 10,0 км/л");

    await page.goto(`/orders?order=${String(ORDER).padStart(4, "0")}`);
    const field = page.getByTestId("travel-distance");
    await expect(field).toContainText("Prefeitura de Blumenau");
    await field.getByLabel("Расстояние в одну сторону, км").fill("70");
    await expect(field.getByTestId("travel-round-trip")).toHaveText(
      "Туда и обратно: 140,0 км. Столько войдёт в топливо.",
    );
    await field.getByRole("button", { name: "Сохранить" }).click();
    await expect(page.getByText("Расстояние сохранено")).toBeVisible();
    await shoot(page, "order-distance");

    await page.goto(`/orders/quote/${String(ORDER).padStart(4, "0")}`);
    const margin = page.getByTestId("margin-card");
    // 140 km ÷ 10 km/l × R$ 5,79 = R$ 81,06 when the car is the order's lead installer's.
    await expect(margin).toContainText(
      lead.on_order ? "Топливо: 140,0 км туда и обратно, Fiat Strada" : "Дорога: оценка по городу",
    );
    if (lead.on_order) await expect(margin).toContainText("−R$ 81");
    await shoot(page, "margin-fuel");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/settings/company");
    await expect(page.getByTestId("company-fuel")).toBeVisible();
    await shoot(page, "fuel-settings");
    await page.goto(`/orders?order=${String(ORDER).padStart(4, "0")}`);
    await expect(page.getByTestId("travel-distance")).toBeVisible();
    await shoot(page, "order-distance");
  } finally {
    await withOwnerDb(async (db) => {
      await db.query("delete from settings where key = 'travel.fuel'");
      await db.query("update orders set travel_distance_m = null where number = $1", [ORDER]);
    });
  }
});
