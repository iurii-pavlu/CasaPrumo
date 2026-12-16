import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-21a: the installer's phone app on the real database (the second server of
 * playwright.auth.config.ts, `CP_DATA_SOURCE=db`). An installer sees only
 * their own jobs (B-11, checked here on screen), then runs one from Start to
 * Finish at 390 px; the server stores every step and the order then waits
 * for its amount.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const MESTRE = "mestre@casaprumo.example";
const OTHER = "outro.mestre@casaprumo.example";
/** Every order this spec makes carries this title start, so a rerun can remove them. */
const MARK = "E2E B-21a";

test.use({ baseURL: `http://localhost:${DB_PORT}` });

function ownerDb(): Client {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  return new Client({ connectionString: process.env.DATABASE_URL });
}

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

  await page.goto("/m");
  await expect(job).toHaveAttribute("data-status", "ready");
  await job.getByRole("button", { name: "Начать работу" }).click();
  await expect(job).toHaveAttribute("data-status", "running");
  const finish = job.getByRole("button", { name: "Завершить работу" });
  await expect(finish).toBeDisabled();

  for (const label of ["Пылесос включён при сверлении", "Защита пола и бахилы", "Фото до и после"]) {
    await job.getByLabel(label).click();
    await expect(job.getByLabel(label)).toBeChecked();
  }
  await job.getByRole("button", { name: "Отметить фото" }).click();
  await expect(job.getByTestId("photos-after")).toContainText("1 из 2");
  await job.getByRole("button", { name: "Отметить фото" }).click();
  await expect(job.getByTestId("photos-after")).toContainText("2 из 2");
  await shoot(page, "running");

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
});
