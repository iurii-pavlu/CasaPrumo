import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { Client } from "pg";
import sharp from "sharp";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-08 on the real database (`CP_DATA_SOURCE=db`): the installer starts a job, measures a window
 * with keys as the REEKON tape sends them, adds a note and a photo, and finds the set again after a
 * reload, in the unit it was typed in. The server stores whole millimetres and a photo without GPS.
 * Taken off the order, the installer gets neither the set nor its photo any more.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const MESTRE = "mestre@casaprumo.example";
const OTHER = "outro.mestre@casaprumo.example";
/** Every order this spec makes carries this title start, so a rerun can remove them. */
const MARK = "E2E C-08";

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

const removeOrders = (db: Client) => {
  const orders = `select id from orders where title like '${MARK}%'`;
  const sets = `select id from measurement_sets where order_id in (${orders})`;
  return db.query(`
    begin;
    create temp table c08_values on commit drop as select id from measurements where set_id in (${sets});
    delete from measurements where id in (select id from c08_values);
    delete from files where entity_type = 'measurement' and entity_id in (select id from c08_values);
    delete from measurement_sets where order_id in (${orders});
    delete from jobs where order_id in (${orders});
    delete from order_installers where order_id in (${orders});
    delete from orders where title like '${MARK}%';
    commit;`);
};

/** Today's visit of the mestre, who has no other job running. */
const prepareJob = () =>
  withOwnerDb(async (db) => {
    await removeOrders(db);
    const { rows } = await db.query<{ id: string }>("select id from users where email = $1", [MESTRE]);
    const mestre = rows[0].id;
    await db.query(
      `update jobs set finished_at = started_at + interval '2 hours'
       where installer_id = $1 and started_at is not null and finished_at is null`,
      [mestre],
    );
    const order = await db.query<{ id: string }>(
      `insert into orders (client_id, city_id, title, status, final_amount_cents)
       select id, city_id, '${MARK} cortina na sala', 'job_scheduled', 45000
       from clients where city_id is not null and deleted_at is null order by name limit 1 returning id`,
    );
    const orderId = order.rows[0].id;
    await db.query("insert into order_installers (order_id, user_id, share_bp) values ($1, $2, 10000)", [
      orderId,
      mestre,
    ]);
    await db.query("insert into jobs (order_id, installer_id, scheduled_at) values ($1, $2, now())", [
      orderId,
      mestre,
    ]);
    return orderId;
  });

/** What «Сменить мастера» leaves behind: the visit and the order are another installer's. */
const giveAway = (orderId: string) =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into users (name, email, role, status) values ('Mestre Outro', $1, 'installer', 'active')
       on conflict ((lower(email))) do update set status = 'active' returning id`,
      [OTHER],
    );
    const other = rows[0].id;
    await db.query("begin");
    await db.query("insert into order_installers (order_id, user_id, share_bp) values ($1, $2, 10000)", [
      orderId,
      other,
    ]);
    await db.query("update jobs set installer_id = $2 where order_id = $1", [orderId, other]);
    await db.query("delete from order_installers where order_id = $1 and user_id <> $2", [orderId, other]);
    await db.query("commit");
  });

const storedOf = (orderId: string) =>
  withOwnerDb(async (db) => {
    const values = await db.query<{ field: string; value_mm: number; unit: string; note: string | null }>(
      `select m.field, m.value_mm, m.unit, m.note from measurements m
       join measurement_sets s on s.id = m.set_id where s.order_id = $1 order by m.position`,
      [orderId],
    );
    const journal = await db.query<{ action: string; channel: string; text: string }>(
      `select action, channel, summary_ru || diff::text as text from audit_events
       where entity_type = 'measurement_set'
         and entity_id in (select id::text from measurement_sets where order_id = $1) order by seq`,
      [orderId],
    );
    return { values: values.rows, journal: journal.rows };
  });

/** A camera-like JPEG with the GPS of an invented spot. */
async function cameraPhoto() {
  const buffer = await sharp({
    create: { width: 1600, height: 1200, channels: 3, background: { r: 150, g: 170, b: 190 } },
  })
    .jpeg({ quality: 80 })
    .withExif({ IFD3: { GPSLatitudeRef: "S", GPSLatitude: "26/1 55/1 0/1" } })
    .toBuffer();
  return { name: "janela.jpg", mimeType: "image/jpeg", buffer };
}

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/c08-${name}-${width}.png` });
}

test("an installer measures a window on the phone", async ({ page, context }, info) => {
  test.skip(info.project.name !== "mobile-390", "the installer's phone app, checked at 390 px");
  // Its own client address, so this sign-in never shares another spec's rate-limit window.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.108" });
  execFileSync(process.execPath, ["--import", "./scripts/ts-paths.mts", "scripts/set-password.mts", MESTRE], {
    input: `${E2E_PASSWORD}\n`,
    stdio: ["pipe", "inherit", "inherit"],
  });
  const orderId = await prepareJob();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(MESTRE);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, MESTRE);
    await expect(page).toHaveURL(/\/m$/);

    const job = page.getByTestId("current-job");
    await expect(job).toContainText(`${MARK} cortina na sala`);
    await expect(job.getByTestId("measure-open")).toHaveCount(0);
    await job.getByRole("button", { name: "Начать работу" }).click();
    await expect(job).toHaveAttribute("data-status", "running");
    await job.getByTestId("measure-open").click();
    const sheet = page.getByTestId("measure-sheet");
    await sheet.getByRole("button", { name: "Новый замер" }).click();
    await expect(sheet.getByRole("button", { name: "Шторы и жалюзи" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await sheet.getByLabel("Какое окно, стена или комната").fill("Sala, janela 1");
    await page.keyboard.press("Enter");

    // As the tape types it: the keys go to the page, the form holds the focus.
    const field = sheet.getByTestId("measure-field");
    await expect(field).toHaveAttribute("data-field", "largura-do-vao");
    await page.keyboard.type("185.55");
    await page.keyboard.press("Enter");
    await expect(field).toHaveAttribute("data-field", "altura-do-vao");
    await expect(sheet.getByTestId("measure-last")).toContainText("записано 1856 мм, округлено");
    await shoot(page, "next-field");
    // No connection: the value is not stored, and measuring again replaces it («45» + «45» is not 4545).
    await context.setOffline(true);
    await page.keyboard.type("45");
    await page.keyboard.press("Enter");
    await expect(sheet.getByTestId("measure-problem")).toContainText("Нет связи");
    await expect(field).toHaveAttribute("data-field", "altura-do-vao");
    await context.setOffline(false);
    await page.keyboard.type("2,4 m");
    const value = sheet.getByTestId("measure-value");
    await expect(value).toHaveValue("2,4 m");
    // Keys that arrive while the value is being saved are dropped, and the old text stays selected, so
    // the next measurement replaces it. The save is held back to keep that moment still.
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const saving = (url: URL) => url.pathname === "/m";
    await page.route(saving, async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    await page.keyboard.press("Enter");
    await expect(field).toHaveAttribute("data-busy", "value");
    await page.keyboard.type("7");
    await expect(sheet.getByTestId("measure-problem")).toContainText("Измерьте его ещё раз");
    await expect(value).toHaveValue("2,4 m");
    expect(
      await value.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!)),
    ).toBe("2,4 m");
    answer();
    await expect(field).toHaveAttribute("data-field", "piso-ao-teto");
    await page.unroute(saving);

    // A note and a photo of a value that is stored already.
    await sheet.getByTestId("measure-last").click();
    await expect(field).toHaveAttribute("data-field", "altura-do-vao");
    await expect(sheet.getByTestId("measure-value")).toHaveValue("2,4");
    await sheet.getByLabel("Заметка").fill("Parede de gesso");
    await sheet.getByTestId("measure-photo-input").setInputFiles(await cameraPhoto());
    const photo = sheet.getByTestId("measure-photo");
    await expect(photo).toHaveJSProperty("complete", true);
    await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await shoot(page, "photo");
    const src = (await photo.getAttribute("src"))!.replace("?size=thumb", "");
    // Measured once more after the photo: the same value again, not the two in a row.
    await expect(field).not.toHaveAttribute("data-busy");
    await page.keyboard.type("2,4");
    await expect(sheet.getByTestId("measure-value")).toHaveValue("2,4");
    await page.keyboard.press("Enter");
    await expect(field).toHaveAttribute("data-field", "piso-ao-teto");
    const full = await page.request.get(src);
    expect(full.status()).toBe(200);
    expect(full.headers()["content-type"]).toBe("image/webp");
    expect(full.headers()["cache-control"]).toContain("no-store");
    expect((await sharp(await full.body()).metadata()).exif).toBeUndefined();

    // Stored on the server: a reload shows the same set, each value in the unit it was typed in.
    await page.reload();
    await expect(job.getByTestId("measure-open")).toContainText("1 место");
    await job.getByTestId("measure-open").click();
    const set = sheet.getByTestId("measure-set");
    await expect(set).toContainText("Sala, janela 1");
    await expect(set).toContainText("185,6 см");
    await expect(set).toContainText("2,4 м");
    await expect(set).toContainText("Parede de gesso");
    await expect(set.getByRole("button", { name: "Продолжить: 2 из 8" })).toBeVisible();
    await shoot(page, "list");
    await page.setViewportSize({ width: 1440, height: 900 });
    await shoot(page, "list");
    await page.setViewportSize({ width: 390, height: 844 });

    const stored = await storedOf(orderId);
    expect(stored.values).toEqual([
      { field: "largura-do-vao", value_mm: 1856, unit: "cm", note: null },
      { field: "altura-do-vao", value_mm: 2400, unit: "m", note: "Parede de gesso" },
    ]);
    expect(stored.journal.map((e) => `${e.action}/${e.channel}`)).toEqual([
      "create/phone",
      "update/phone",
      "update/phone",
      "photo_recorded/phone",
    ]);
    expect(stored.journal.map((e) => e.text).join()).not.toMatch(/gesso|janela/);

    // The order goes to another installer: neither the photo nor the set is theirs to see any more.
    await giveAway(orderId);
    expect((await page.request.get(src)).status()).toBe(404);
    await page.reload();
    await expect(page.locator("main").first()).toBeVisible();
    await expect(page.getByText(MARK)).toHaveCount(0);
    await expect(page.getByText("Sala, janela 1")).toHaveCount(0);
    expect(errors).toEqual([]);

    // Leave no session behind: sign-in.spec.ts counts this person's sessions after its own sign-out.
    await page.goto("/m/perfil");
    await page.getByTestId("sign-out").filter({ visible: true }).first().click();
    await expect(page).toHaveURL(/\/login$/);
  } finally {
    await withOwnerDb(removeOrders);
  }
});
