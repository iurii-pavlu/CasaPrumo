import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { Client } from "pg";
import sharp from "sharp";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-21a, B-21b: the installer's phone app on the real database (the second server of
 * playwright.auth.config.ts, `CP_DATA_SOURCE=db`). An installer sees only
 * their own jobs (B-11, checked here on screen), then runs one from Start to
 * Finish at 390 px; the server stores every step and the order then waits
 * for its amount. C-03: the client's yes to the photos, asked before Finish,
 * puts the work into the owner's portfolio; the owner downloads a photo, then
 * records that the client took the yes back, and the work is gone from there.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const MESTRE = "mestre@casaprumo.example";
const OTHER = "outro.mestre@casaprumo.example";
const OWNER = "iurii@casaprumo.example";
/** Every order this spec makes carries this title start, so a rerun can remove them. */
const MARK = "E2E B-21a";

test.use({ baseURL: `http://localhost:${DB_PORT}` });

function ownerDb(): Client {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  return new Client({ connectionString: process.env.DATABASE_URL });
}

async function query(sql: string, values: unknown[]): Promise<void> {
  const db = ownerDb();
  await db.connect();
  try {
    await db.query(sql, values);
  } finally {
    await db.end();
  }
}

/** The owner has recorded a «no» the client gave by phone. */
const declineAtOffice = (orderId: string) =>
  query(
    `insert into order_photo_consents (order_id, answer, via, answered_at, recorded_by)
     select $1, 'no', 'phone', now(), id from users where email = $2`,
    [orderId, OWNER],
  );

const forgetConsent = (orderId: string) =>
  query("delete from order_photo_consents where order_id = $1", [orderId]);

/**
 * Today: one job for the mestre (R$ 450,00) and one for another installer;
 * tomorrow: one more of each, for the agenda. Rows of an earlier run are removed first.
 */
async function prepareJobs(): Promise<{ orderId: string }> {
  const db = ownerDb();
  await db.connect();
  try {
    await db.query("begin");
    const marked = `select id from orders where title like '${MARK}%'`;
    await db.query(`delete from pix_charges where order_id in (${marked})`);
    await db.query(
      `delete from files where entity_type = 'job' and entity_id in (select id from jobs where order_id in (${marked}))`,
    );
    await db.query(`delete from order_photo_consents where order_id in (${marked})`);
    await db.query(`delete from jobs where order_id in (${marked})`);
    await db.query(`delete from order_installers where order_id in (${marked})`);
    await db.query(`delete from orders where title like '${MARK}%'`);

    const mestre = (await db.query<{ id: string }>("select id from users where email = $1", [MESTRE])).rows[0]
      .id;
    const other = (
      await db.query<{ id: string }>(
        `insert into users (name, email, role, status) values ('Mestre Outro', $1, 'installer', 'active')
         on conflict ((lower(email))) do update set status = 'active' returning id`,
        [OTHER],
      )
    ).rows[0].id;
    // The demo leaves a job of its own day running; the mestre starts this test idle.
    await db.query(
      `update jobs set finished_at = started_at + interval '2 hours'
       where installer_id = $1 and started_at is not null and finished_at is null`,
      [mestre],
    );
    const clients = (
      await db.query<{ id: string; city_id: string }>(
        "select id, city_id from clients where city_id is not null and deleted_at is null order by name limit 2",
      )
    ).rows;

    const addJob = async (
      installer: string,
      title: string,
      client: (typeof clients)[number],
      when: string,
    ) => {
      const order = (
        await db.query<{ id: string }>(
          `insert into orders (client_id, city_id, title, status, final_amount_cents)
           values ($1, $2, $3, 'job_scheduled', 45000) returning id`,
          [client.id, client.city_id, title],
        )
      ).rows[0].id;
      await db.query("insert into order_installers (order_id, user_id, share_bp) values ($1, $2, 10000)", [
        order,
        installer,
      ]);
      await db.query(`insert into jobs (order_id, installer_id, scheduled_at) values ($1, $2, ${when})`, [
        order,
        installer,
      ]);
      return order;
    };
    const orderId = await addJob(mestre, `${MARK} mestre hoje`, clients[0], "now()");
    await addJob(mestre, `${MARK} mestre amanha`, clients[0], "now() + interval '1 day'");
    await addJob(other, `${MARK} outro hoje`, clients[1] ?? clients[0], "now()");
    await addJob(other, `${MARK} outro amanha`, clients[1] ?? clients[0], "now() + interval '1 day'");
    await db.query("commit");
    return { orderId };
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.end();
  }
}

async function jobOf(orderId: string): Promise<string> {
  const db = ownerDb();
  await db.connect();
  try {
    return (await db.query<{ id: string }>("select id from jobs where order_id = $1", [orderId])).rows[0].id;
  } finally {
    await db.end();
  }
}

async function orderNumberOf(orderId: string): Promise<string> {
  const db = ownerDb();
  await db.connect();
  try {
    const { rows } = await db.query<{ number: number }>("select number from orders where id = $1", [orderId]);
    return `#${String(rows[0].number).padStart(4, "0")}`;
  } finally {
    await db.end();
  }
}

/** Journalled downloads of this order's photos (C-03). */
async function exportsOf(number: string): Promise<number> {
  const db = ownerDb();
  await db.connect();
  try {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from audit_events
       where action = 'export' and entity_type = 'portfolio_photo' and diff -> 'after' ->> 'orderNumber' = $1`,
      [number],
    );
    return rows[0].n;
  } finally {
    await db.end();
  }
}

async function orderState(orderId: string) {
  const db = ownerDb();
  await db.connect();
  try {
    const order = await db.query<{ status: string }>("select status from orders where id = $1", [orderId]);
    const journal = await db.query<{ action: string }>(
      `select action from audit_events where entity_id in (select id::text from jobs where order_id = $1) order by seq`,
      [orderId],
    );
    const charges = await db.query<{ status: string; amount_cents: number; provider: string }>(
      "select status, amount_cents::int as amount_cents, provider from pix_charges where order_id = $1",
      [orderId],
    );
    return {
      status: order.rows[0].status,
      actions: journal.rows.map((r) => r.action),
      charges: charges.rows,
    };
  } finally {
    await db.end();
  }
}

/** A camera-like JPEG of 2400 × 1600 px with EXIF and GPS of an invented spot (B-21b). */
async function cameraPhoto(name: string) {
  const buffer = await sharp({
    create: { width: 2400, height: 1600, channels: 3, background: { r: 180, g: 150, b: 120 } },
  })
    .jpeg({ quality: 80 })
    .withExif({
      IFD0: { Make: "PhoneCo" },
      IFD3: {
        GPSLatitudeRef: "S",
        GPSLatitude: "26/1 55/1 0/1",
        GPSLongitudeRef: "W",
        GPSLongitude: "49/1 4/1 0/1",
      },
    })
    .toBuffer();
  return { name, mimeType: "image/jpeg", buffer };
}

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(MESTRE);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, MESTRE);
  await expect(page).toHaveURL(/\/m$/);
}

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b21a-${name}-${width}.png`, fullPage: true });
}

test.beforeEach(async ({ context }, info) => {
  test.skip(info.project.name !== "mobile-390", "the installer's phone app, checked at 390 px");
  // Its own client address, so this sign-in never shares another spec's rate-limit window.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.12" });
});

test("an installer sees only their own jobs and runs one from Start to Finish", async ({ page }) => {
  execFileSync(process.execPath, ["--import", "./scripts/ts-paths.mts", "scripts/set-password.mts", MESTRE], {
    input: `${E2E_PASSWORD}\n`,
    stdio: ["pipe", "inherit", "inherit"],
  });
  const { orderId } = await prepareJobs();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await signIn(page);
  const job = page.getByTestId("current-job");
  await expect(job).toContainText(`${MARK} mestre hoje`);
  // B-11 on screen: the other installer's job is on neither Today nor the agenda.
  await expect(page.getByText(`${MARK} outro`)).toHaveCount(0);
  await page.goto("/m/agenda");
  await expect(page.getByText(`${MARK} mestre amanha`).first()).toBeVisible();
  await expect(page.getByText(`${MARK} outro`)).toHaveCount(0);
  await shoot(page, "agenda");
  // MAP-2: the same on the day's route.
  await page.getByTestId("route-link").click();
  await expect(page.getByTestId("route-stop").filter({ hasText: `${MARK} mestre hoje` })).toHaveCount(1);
  await expect(page.getByText(`${MARK} outro`)).toHaveCount(0);

  await page.goto("/m");
  await expect(job).toHaveAttribute("data-status", "ready");
  // B-21b: a photo before the work, taken before Start; the server stores it as WebP without EXIF.
  await job.getByTestId("photo-input-before").setInputFiles(await cameraPhoto("antes.jpg"));
  await expect(job.getByTestId("photos-before")).toContainText("1");
  await expect(job.getByTestId("job-photo-thumb")).toHaveCount(1);
  await job.getByRole("button", { name: "Начать работу" }).click();
  await expect(job).toHaveAttribute("data-status", "running");
  const finish = job.getByRole("button", { name: "Завершить работу" });
  await expect(finish).toBeDisabled();

  for (const label of ["Пылесос включён при сверлении", "Защита пола и бахилы", "Фото до и после"]) {
    await job.getByLabel(label).click();
    await expect(job.getByLabel(label)).toBeChecked();
  }
  // Two photos after the work chosen at once: they go up one after another.
  await job
    .getByTestId("photo-input-after")
    .setInputFiles([await cameraPhoto("depois-1.jpg"), await cameraPhoto("depois-2.jpg")]);
  await expect(job.getByTestId("photos-after")).toContainText("2 из 2");
  await expect(job.getByTestId("job-photo-thumb")).toHaveCount(3);
  // A file that is not a picture is refused with a message and counts nothing.
  await job.getByTestId("photo-input-after").setInputFiles({
    name: "nota.txt",
    mimeType: "image/jpeg",
    buffer: Buffer.from("not a photo"),
  });
  await expect(page.getByText("«nota.txt» не похож на фото")).toBeVisible();
  await expect(job.getByTestId("photos-after")).toContainText("2 из 2");
  await shoot(page, "running");

  // C-03: the client declines at the office while the phone still shows the question. The server
  // refuses the installer's «yes», and the phone then shows the refusal without the question.
  const consent = job.getByTestId("photo-consent");
  await expect(consent).toHaveAttribute("data-answer", "none");
  await declineAtOffice(orderId);
  await consent.getByLabel("Да, без имени и адреса").click();
  await expect(page.getByText("Клиент отказал в офисе")).toBeVisible();
  await expect(consent).toHaveAttribute("data-locked", "true");
  await expect(consent).toHaveAttribute("data-answer", "no");
  await expect(consent).toContainText("только владелец или менеджер");
  await expect(consent.getByRole("radio")).toHaveCount(0);
  await consent.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/screens/c03-declined-390.png" });
  await forgetConsent(orderId);
  await page.reload();

  // Nobody was asked about the photos yet; the client agrees before Finish.
  await expect(consent).toHaveAttribute("data-answer", "none");
  await expect(consent).toContainText("Podemos mostrar as fotos deste trabalho");
  await consent.getByLabel("Да, без имени и адреса").click();
  await expect(consent).toHaveAttribute("data-answer", "anonymous");
  await expect(consent).toContainText("Ответ клиента записан");
  await consent.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/screens/c03-finish-question-390.png", fullPage: true });

  // The stored photo opens for its installer: WebP, no EXIF, no GPS.
  const thumb = await job.getByTestId("job-photo-thumb").first().getAttribute("src");
  const full = await page.request.get(thumb!.replace("?size=thumb", ""));
  expect(full.status()).toBe(200);
  expect(full.headers()["content-type"]).toBe("image/webp");
  const stored = await sharp(await full.body()).metadata();
  expect(stored.exif).toBeUndefined();
  expect(Math.max(stored.width ?? 0, stored.height ?? 0)).toBeLessThanOrEqual(2000);

  await expect(finish).toBeEnabled();
  await finish.click();
  await expect(job).toHaveAttribute("data-status", "awaitingPayment");
  await expect(job.getByTestId("awaiting-pix")).toContainText("Ожидаем оплату…");
  await expect(job.getByTestId("awaiting-pix")).toContainText(/R\$\s?450/);
  // B-23: Finish made the Pix charge; the mock bank is plainly marked as a test.
  await expect(job.getByTestId("awaiting-pix")).toHaveAttribute("data-pix-state", "active");
  await expect(job.getByTestId("pix-qr")).toBeVisible();
  await expect(page.getByTestId("pix-test-mode").first()).toBeVisible();
  await shoot(page, "finished");

  // Stored on the server: a reload shows the same, the order waits for its amount, every step journalled.
  await page.reload();
  await expect(page.getByTestId("current-job")).toHaveAttribute("data-status", "awaitingPayment");
  const state = await orderState(orderId);
  expect(state.status).toBe("awaiting_payment");
  expect(state.charges).toEqual([{ status: "active", amount_cents: 45000, provider: "mock" }]);
  await expect(page.getByTestId("pix-qr")).toBeVisible();
  expect(state.actions).toEqual([
    "photo_recorded",
    "job_start",
    "update",
    "update",
    "update",
    "photo_recorded",
    "photo_recorded",
    "job_finish",
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shoot(page, "finished");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(errors).toEqual([]);

  // Leave no session behind: sign-in.spec.ts counts this person's sessions after its own sign-out.
  await page.goto("/m/perfil");
  await page.getByTestId("sign-out").filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/login$/);

  // B-21b: the owner sees the same photos on the job card in the panel, at 1440 px.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);
  await page.goto(`/jobs/${await jobOf(orderId)}`);
  await expect(page.getByTestId("job-photo-before")).toHaveCount(1);
  await expect(page.getByTestId("job-photo-after")).toHaveCount(2);
  await expect(page.getByTestId("job-photo-after").first().locator("img")).toHaveJSProperty("complete", true);
  await shoot(page, "office-job");

  // MAP-3: on the owner's map today has both installers, each with their own visit and route.
  await page.goto("/jobs?tab=map");
  const routes = page.getByTestId("map-route");
  const mine = routes.filter({ hasText: `${MARK} mestre hoje` });
  const theirs = routes.filter({ hasText: `${MARK} outro hoje` });
  await expect(mine).toHaveCount(1);
  await expect(mine).not.toContainText(`${MARK} outro`);
  await expect(theirs).toContainText("Mestre Outro");
  await expect(theirs.getByTestId("map-navigate")).toHaveCount(1);
  await shoot(page, "map3-owner");
  await page.getByTestId("map-installer").filter({ hasText: "Mestre Outro" }).click();
  await expect(routes).toHaveCount(1);
  await expect(routes).toContainText(`${MARK} outro hoje`);
  expect(errors).toEqual([]);

  // C-03: the work is in the portfolio with its two after-photos, and one goes out as a JPEG.
  const number = await orderNumberOf(orderId);
  await page.goto("/marketing");
  await page.getByTestId("open-portfolio").click();
  await expect(page).toHaveURL(/\/marketing\/portfolio$/);
  const work = page.locator(`[data-testid="portfolio-work"][data-order="${number}"]`);
  await expect(work.getByTestId("portfolio-photo")).toHaveCount(2);
  await expect(work.locator("img").first()).toHaveJSProperty("complete", true);
  await page.screenshot({ path: "test-results/screens/c03-portfolio-db-1440.png", fullPage: true });
  const shown = new URL((await work.locator("img").first().getAttribute("src"))!, page.url());
  const downloading = page.waitForEvent("download");
  await work.getByRole("button", { name: `Скачать фото 1, заказ ${number}` }).click();
  const file = await downloading;
  expect(file.suggestedFilename()).toBe(`casa-prumo-obra-${number.slice(1)}-1.jpg`);
  const picture = await sharp(await file.path()).metadata();
  expect(picture.format).toBe("jpeg");
  expect(picture.exif).toBeUndefined();
  expect(await exportsOf(number)).toBe(1);

  // The client takes the yes back: the owner records it in the order, and the work leaves the portfolio.
  await page.goto(`/orders?order=${number.slice(1)}`);
  const field = page.getByTestId("order-photo-consent");
  await expect(field).toContainText("Да, без имени и адреса");
  await expect(field).toContainText("у клиента, с телефона мастера");
  await field.getByRole("button", { name: "Изменить" }).click();
  await field.getByLabel("Нет", { exact: true }).click();
  await field.getByLabel("Как ответил").selectOption("whatsapp");
  await expect(field).toContainText("Фото сразу уйдут из портфолио");
  await page.screenshot({ path: "test-results/screens/c03-order-answer-1440.png", fullPage: true });
  await field.getByRole("button", { name: "Сохранить" }).click();
  await expect(field).toHaveAttribute("data-answer", "no");
  await expect(field).toContainText("в WhatsApp");
  // The same photo, asked for straight at the server, does not leave any more.
  const fileId = shown.pathname.split("/").at(-1)!;
  const refused = await page.request.get(`/api/exports/portfolio-photo?file=${fileId}`);
  expect(refused.status()).toBe(404);
  await page.goto("/marketing/portfolio");
  await expect(page.getByTestId("portfolio-kr")).toBeVisible();
  await expect(work).toHaveCount(0);
  expect(await exportsOf(number)).toBe(1);
  expect(errors).toEqual([]);
  await page.getByTestId("sign-out").filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/login$/);
});
