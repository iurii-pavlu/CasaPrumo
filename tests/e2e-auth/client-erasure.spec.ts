import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-30 (LGPD, docs/LGPD.md) on the real database: the owner opens «Удалить по
 * запросу» of a client whose order is still open and is told to close it; once
 * the order is closed the window says what goes and what stays, asks for the
 * client's name, and erases. The order stays on the board without the person.
 * The photos and messages would be in the closed archive (C-30c); this server has
 * no file storage, so the page of the archives is looked at with a row of its own.
 * The client is this spec's own, removed at the end.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const NAME = "Zuleide Quartzo";
const PHONE = "+5547988880030";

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

async function cleanUp(clientId: string): Promise<void> {
  await withOwnerDb(async (db) => {
    await db.query(`delete from quotes where order_id in (select id from orders where client_id = $1)`, [
      clientId,
    ]);
    await db.query(`delete from orders where client_id = $1`, [clientId]);
    await db.query(`delete from client_archive_openings where client_id = $1`, [clientId]);
    await db.query(`delete from client_archives where client_id = $1`, [clientId]);
    await db.query(`delete from client_erasures where client_id = $1`, [clientId]);
    await db.query(`delete from clients where id = $1`, [clientId]);
  });
}

/** The client with one open order and its quote. An unfinished earlier run is removed first. */
const setUp = () =>
  withOwnerDb(async (db) => {
    const { rows: old } = await db.query<{ id: string }>(`select id from clients where phone_e164 = $1`, [
      PHONE,
    ]);
    for (const { id } of old) await cleanUp(id);
    const { rows: clients } = await db.query<{ id: string }>(
      `insert into clients (name, phone_e164, city_id, district, address, source)
       select $1, $2, id, 'Velha', 'Rua Inventada, 30', 'other' from cities where slug = 'blumenau' returning id`,
      [NAME, PHONE],
    );
    const { rows: orders } = await db.query<{ id: string; number: number }>(
      `insert into orders (client_id, city_id, title, status)
       select id, city_id, 'Cortina da Zuleide (C-30)', 'quote_sent' from clients where id = $1 returning id, number`,
      [clients[0]!.id],
    );
    await db.query(
      `insert into quotes (order_id, price_step_id, modifiers, subtotal_cents, modifiers_cents, travel_fee_cents,
                           total_cents, target_ok, created_by, client_message)
       select $1, price_step_id, modifiers, subtotal_cents, modifiers_cents, travel_fee_cents, total_cents, target_ok,
              created_by, 'Olá, Zuleide!' from quotes order by created_at limit 1`,
      [orders[0]!.id],
    );
    return {
      clientId: clients[0]!.id,
      orderId: orders[0]!.id,
      number: String(orders[0]!.number).padStart(4, "0"),
    };
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/c30-${name}-${width}.png` });
}

test("owner: a client is erased only after the orders are closed and the name is typed", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.130" });
  const { clientId, orderId, number } = await setUp();
  try {
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    const openDialog = async () => {
      await page.goto(`/orders?order=${number}`);
      await page.getByTestId("client-lgpd").getByRole("button", { name: "Удалить по запросу" }).click();
      const dialog = page.getByTestId("erase-client");
      await expect(dialog).toContainText(`Удалить данные: ${NAME}?`);
      return dialog;
    };

    // An open order still needs the address and the phone.
    let dialog = await openDialog();
    await expect(dialog.getByTestId("erase-blocked")).toContainText(`#${number}`);
    await expect(dialog.getByRole("button", { name: "Удалить данные" })).toHaveCount(0);
    await shoot(page, "blocked");

    await withOwnerDb((db) =>
      db.query(`update orders set status = 'lost', lost_reason = 'postponed' where id = $1`, [orderId]),
    );

    // The same window on a phone, then on the computer.
    await page.setViewportSize({ width: 390, height: 844 });
    dialog = await openDialog();
    await expect(dialog).toContainText(`Заказы #${number}`);
    await shoot(page, "confirm");
    await page.setViewportSize({ width: 1440, height: 900 });
    dialog = await openDialog();
    await expect(dialog).toContainText("Отменить нельзя");
    const confirm = dialog.getByRole("button", { name: "Удалить данные" });
    await dialog.getByLabel(`${NAME} сам(а) попросил(а) удалить данные`).check();
    await dialog.getByLabel(/напишите имя клиента/).fill("Zuleide");
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel(/напишите имя клиента/).fill(NAME);
    await expect(confirm).toBeEnabled();
    await shoot(page, "confirm");
    await confirm.click();
    await expect(page.getByText("Данные клиента удалены из панели.", { exact: false })).toBeVisible();

    const left = await withOwnerDb(async (db) => {
      const { rows } = await db.query<Record<string, unknown>>(
        `select c.name, c.phone_e164, c.address, o.title, q.client_message, e.files_erased_at is not null as files_done,
                (select count(*)::int from audit_events a where a.entity_id = $1::text and a.action = 'delete'
                    and a.summary_ru like 'Персональные данные клиента удалены%') as entries
           from clients c join orders o on o.client_id = c.id join quotes q on q.order_id = o.id
           join client_erasures e on e.client_id = c.id
          where c.id = $1::uuid`,
        [clientId],
      );
      return rows;
    });
    expect(left).toEqual([
      {
        name: "—",
        phone_e164: null,
        address: null,
        title: "—",
        client_message: null,
        files_done: true,
        entries: 1,
      },
    ]);

    // The order stays for the books, without the person.
    await page.goto("/orders");
    await expect(page.getByTestId(`order-card-${number}`)).toContainText("Клиент удалён");
    await expect(page.getByText(NAME)).toHaveCount(0);
    await shoot(page, "after");

    // The archive is found by the order, says when it ends, and opens only with a reason.
    await withOwnerDb((db) =>
      db.query(
        `insert into client_archives (client_id, erased_at, keep_until, messages, photos)
         select id, deleted_at, ((deleted_at at time zone 'UTC') + interval '5 years') at time zone 'UTC', 2, 3
           from clients where id = $1`,
        [clientId],
      ),
    );
    await page.goto("/settings/archive");
    await page.getByLabel("Номер заказа").fill(number);
    const archive = page.getByTestId("client-archive");
    await expect(archive).toHaveCount(1);
    await expect(archive).toContainText(`Заказы #${number}`);
    await expect(archive).toContainText(`Сотрётся`);
    await expect(archive).toContainText("Фото: 3. Сообщения: 2.");
    await shoot(page, "archive");
    await archive.getByRole("button", { name: "Открыть архив" }).click();
    const ask = page.getByTestId("open-archive");
    const confirmOpen = ask.getByRole("button", { name: "Открыть архив" });
    await expect(confirmOpen).toBeDisabled();
    await ask.getByLabel("Претензия к работе").check();
    await shoot(page, "archive-ask");
    await page.setViewportSize({ width: 390, height: 844 });
    await shoot(page, "archive-ask");
    await confirmOpen.click();
    await expect(ask.getByRole("alert")).toBeVisible();
    await ask.getByRole("button", { name: "Отмена" }).click();
    await shoot(page, "archive");
  } finally {
    await cleanUp(clientId);
  }
});
