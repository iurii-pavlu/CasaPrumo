import { existsSync, readFileSync } from "node:fs";
import { Client } from "pg";
import { expect, test } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-39b on the real database (the second server of playwright.auth.config.ts,
 * `CP_DATA_SOURCE=db`): Reports → «Журнал и копии» shows today's journal (the
 * owner's own sign-in among it) and the backup cards, and «Скачать журнал за
 * день» downloads the day as the server built it from the database. The
 * download is journalled, and the file has exactly the entries that came
 * before its own journal line.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";

test.use({ baseURL: `http://localhost:${DB_PORT}` });

async function lastJournalExport(): Promise<{ seq: number; rows: number; day: string } | null> {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const { rows } = await db.query<{ seq: string; rows: number; day: string }>(
      `select seq, (diff->'after'->>'rows')::int as rows, diff->'after'->'filters'->>'day' as day
         from audit_events where action = 'export' and entity_type = 'audit_journal'
        order by seq desc limit 1`,
    );
    return rows[0] ? { seq: Number(rows[0].seq), rows: rows[0].rows, day: rows[0].day } : null;
  } finally {
    await db.end();
  }
}

async function entriesBefore(seq: number, day: string): Promise<number> {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const { rows } = await db.query<{ n: number }>(
      // The day as its daily file holds it (B-39a): from the day's first entry on, so an entry
      // dated a moment before midnight but written after it counts on this day.
      `select count(*)::int as n from audit_events
        where seq < $1
          and seq >= (select min(seq) from audit_events
                       where occurred_at >= ($2::date)::timestamp at time zone 'America/Sao_Paulo'
                         and occurred_at < ($2::date + 1)::timestamp at time zone 'America/Sao_Paulo')`,
      [seq, day],
    );
    return rows[0]!.n;
  } finally {
    await db.end();
  }
}

test("owner: today's journal from the database, downloaded as the server built it", async ({
  page,
  context,
}, info) => {
  // Its own client address per screen size, so these sign-ins share no rate-limit window.
  await context.setExtraHTTPHeaders({
    "x-forwarded-for": info.project.name === "desktop-1440" ? "203.0.113.39" : "203.0.113.40",
  });
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);

  await page.goto("/reports");
  await expect(page.getByTestId("backup-cards")).toBeVisible();
  const journal = page.getByTestId("journal");
  // The sign-in just made is in today's journal.
  await expect(journal).toContainText("Вход");
  await page.screenshot({
    path: `test-results/screens/b39b-journal-${info.project.name}.png`,
    fullPage: true,
  });

  const download = page.waitForEvent("download");
  await page.getByTestId("journal-download").click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^casa-prumo-journal-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = readFileSync((await file.path())!, "utf8");
  expect(csv.startsWith("\uFEFF")).toBe(true);
  const lines = csv.trimEnd().split("\r\n");

  const exported = await lastJournalExport();
  expect(exported).not.toBeNull();
  expect(lines.length - 1).toBe(exported!.rows);
  // CSV matches the database: every entry of that day before the download's own line.
  expect(exported!.rows).toBe(await entriesBefore(exported!.seq, exported!.day));
});
