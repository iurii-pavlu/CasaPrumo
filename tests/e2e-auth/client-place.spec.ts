import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * MAP-1 on the real database (`CP_DATA_SOURCE=db`): the owner enters where the client of order
 * #0142 is; it is stored and shows in the client panel, the journal has the change without the
 * address. The client is put back in `finally`.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const ORDER = 142;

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
  await page.screenshot({ path: `test-results/screens/map1-db-${name}-${width}.png` });
}

interface Place {
  id: string;
  address: string | null;
  condo: string | null;
  district: string | null;
  access_status: string | null;
  place_lat: number | null;
  place_lng: number | null;
}
const placeOf = (db: Client) =>
  db
    .query<Place>(
      `select c.id, c.address, c.condo, c.district, c.access_status, c.place_lat, c.place_lng
         from clients c join orders o on o.client_id = c.id where o.number = $1`,
      [ORDER],
    )
    .then((r) => r.rows[0]!);

test("owner: a client's address, building access and point, the journal", async ({ page, context }, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in as the owner once");
  const before = await withOwnerDb(placeOf);
  try {
    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.141" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto(`/orders?order=${String(ORDER).padStart(4, "0")}`);
    const panel = page.getByTestId("client-panel");
    await panel.getByTestId("change-place").click();
    const form = page.getByTestId("client-place-form");
    await form.getByLabel("Улица и дом").fill("Rua Teste E2E, 77");
    await form.getByLabel("ЖК, корпус и квартира").fill("Ed. Modelo, apto 501");
    await form.getByText("пропуск готов").click();
    await form.getByLabel("Точка на карте").fill("-26.991234, -48.634321");
    await shoot(page, "form");
    await form.getByRole("button", { name: "Сохранить" }).click();
    await expect(form).toBeHidden();
    await expect(panel.getByTestId("client-address")).toHaveText("Ed. Modelo, apto 501 · Rua Teste E2E, 77");
    await expect(panel).toContainText("есть на карте");
    await expect(panel).toContainText("пропуск готов");
    await shoot(page, "saved");

    // A second change right after the first, from the client's new version; another street, another point.
    await panel.getByTestId("change-place").click();
    await form.getByLabel("Улица и дом").fill("Rua Teste E2E, 78");
    await expect(form.getByTestId("point-dropped")).toBeVisible();
    await form.getByRole("button", { name: "Сохранить" }).click();
    await expect(form).toBeHidden();
    await expect(panel.getByTestId("client-address")).toContainText("Rua Teste E2E, 78");

    const { stored, journal } = await withOwnerDb(async (db) => ({
      stored: await placeOf(db),
      journal: (
        await db.query<{ summary_ru: string }>(
          `select summary_ru, diff from audit_events
            where entity_type = 'client' and entity_id = $1 order by seq desc limit 2`,
          [before.id],
        )
      ).rows,
    }));
    expect(stored).toMatchObject({
      address: "Rua Teste E2E, 78",
      condo: "Ed. Modelo, apto 501",
      access_status: "cleared",
      place_lat: null,
      place_lng: null,
    });
    expect(journal[0]!.summary_ru).toBe("Адрес клиента изменён: улица и дом, точка на карте");
    expect(JSON.stringify(journal)).not.toMatch(/Rua|Modelo|26\.99/);
  } finally {
    await withOwnerDb((db) =>
      db.query(
        `update clients set address = $2, condo = $3, district = $4, access_status = $5,
           place_lat = $6, place_lng = $7 where id = $1`,
        [
          before.id,
          before.address,
          before.condo,
          before.district,
          before.access_status,
          before.place_lat,
          before.place_lng,
        ],
      ),
    );
  }
});
