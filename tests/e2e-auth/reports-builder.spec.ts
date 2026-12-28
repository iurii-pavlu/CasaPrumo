import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { Client } from "pg";
import { formatMoney } from "../../src/lib/format";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-18 on the real database (`CP_DATA_SOURCE=db`): Reports → «Отчёты» for the
 * owner and for an accountant. The expected sums are counted here from the
 * tables. Each file and each print leaves its line in the journal, and the
 * accountant gets no ad figures, neither on the screen nor from the address.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const ACCOUNTANT = "contador.e2e@casaprumo.example";
/** The demo sprint's first days: every kind of record has rows there. */
const DAYS = { from: "2026-11-26", to: "2026-12-07" };
const QUERY = `period=custom&from=${DAYS.from}&to=${DAYS.to}`;

test.use({ baseURL: `http://localhost:${DB_PORT}` });

async function withOwnerDb<T>(run: (db: Client) => Promise<T>): Promise<T> {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    return await run(db);
  } finally {
    await db.end();
  }
}

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, email);
}

/** The newest export line of the journal: who, which file, in which format. */
const lastExport = () =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ email: string; file: string; format: string; from: string }>(
      `select u.email, a.entity_id as file, a.diff->'after'->>'format' as format,
              a.diff->'after'->'filters'->>'from' as "from"
         from audit_events a join users u on u.id = a.actor_id
        where a.action = 'export' and a.entity_type = 'report' order by a.seq desc limit 1`,
    );
    return rows[0];
  });

const profit = () =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ cents: string }>(
      `select sum(case type when 'income' then amount_cents else -amount_cents end) as cents
         from ledger_entries where deleted_at is null and type <> 'investment' and date between $1 and $2`,
      [DAYS.from, DAYS.to],
    );
    return Number(rows[0]!.cents);
  });

async function shoot(page: Page, name: string) {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.screenshot({ path: `test-results/screens/c18-db-${name}-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

const stubPrint = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { printed: number };
    w.printed = 0;
    window.print = () => void w.printed++;
  });

test("owner: every report on the stored records, files and prints in the journal", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in as the owner once; 390 px is taken below");
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.181" });
  await stubPrint(page);
  await signIn(page, OWNER);
  const expected = formatMoney(await profit());

  for (const type of ["pnl", "orders", "channels", "ads", "contractors", "installers"]) {
    await page.goto(`/reports?tab=builder&type=${type}&${QUERY}`);
    await expect(page.getByTestId("report-caption")).toContainText("26/11");
    await expect(page.getByTestId("report-row").first()).toBeVisible();
    if (type === "pnl" || type === "channels")
      await expect(page.getByTestId("report-totals")).toContainText(expected);
    await shoot(page, type);
  }

  await page.goto(`/reports?tab=builder&type=ads&${QUERY}`);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Скачать CSV" }).click(),
  ]);
  const file = `casa-prumo-ads-${DAYS.from}-${DAYS.to}-all.csv`;
  expect(download.suggestedFilename()).toBe(file);
  expect(await lastExport()).toEqual({ email: OWNER, file, format: "csv", from: DAYS.from });

  await page.goto(`/print/report?type=contractors&${QUERY}&city=all`);
  await expect(page.getByTestId("report-print")).toContainText("Подрядчики");
  // Opening the page exports nothing; the button does.
  expect((await lastExport())!.format).toBe("csv");
  await page.getByRole("button", { name: "Печать / сохранить в PDF" }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  expect(await lastExport()).toMatchObject({
    email: OWNER,
    file: file.replace("ads", "contractors").replace(".csv", ".pdf"),
    format: "pdf",
  });
  await page.emulateMedia({ media: "print" });
  await shoot(page, "print");
});

test("accountant: the money of Finance, no ad figures and no source of an order", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "one sign-in is enough");
  await withOwnerDb((db) =>
    db.query(
      `insert into users (name, email, role, status) values ('Contador E2E', $1, 'accountant', 'active')
       on conflict (lower(email)) do update set role = 'accountant', status = 'active'`,
      [ACCOUNTANT],
    ),
  );
  const script = (name: string, input?: string) =>
    execFileSync(
      process.execPath,
      ["--import", "./scripts/ts-paths.mts", `scripts/${name}.mts`, ACCOUNTANT],
      { stdio: [input ? "pipe" : "ignore", "inherit", "inherit"], ...(input && { input }) },
    );
  script("set-password", `${E2E_PASSWORD}\n`);
  script("reset-2fa");

  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.182" });
  await signIn(page, ACCOUNTANT);
  // Reports opens on the builder; an address with a refused report shows the P&L instead.
  await page.goto(`/reports?type=ads&${QUERY}`);
  await expect(page.getByLabel("Тип отчёта", { exact: true })).toHaveValue("pnl");
  await expect(page.getByLabel("Тип отчёта", { exact: true }).locator("option")).toHaveCount(4);
  for (const type of ["ads", "contractors"])
    for (const format of ["csv", "pdf"]) {
      const refused = await page.request.get(`/api/exports/report?type=${type}&${QUERY}&format=${format}`);
      expect(refused.status(), `${type} ${format}`).toBe(403);
    }

  const source = "Источник";
  const html = await (await page.request.get(`/reports?tab=builder&type=orders&${QUERY}`)).text();
  expect(html).toContain("#0131");
  expect(html).not.toContain("phoneMasked");
  await page.goto(`/reports?tab=builder&type=orders&${QUERY}`);
  await expect(page.getByTestId("report-row").first()).toBeVisible();
  await expect(page.getByTestId("report-table")).not.toContainText(source);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Скачать CSV" }).click(),
  ]);
  const csv = readFileSync((await download.path())!, "utf8");
  expect(csv).toContain("#0131");
  expect(csv).not.toContain(source);
  expect(await lastExport()).toMatchObject({ email: ACCOUNTANT, format: "csv" });

  await page.goto(`/reports?tab=builder&type=installers&${QUERY}`);
  await expect(page.getByTestId("report-caption")).toContainText("26/11");
  await shoot(page, "installers-accountant");
});
