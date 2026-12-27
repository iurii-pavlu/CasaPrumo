import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor, phoneCode } from "./two-factor";

/**
 * B-43b-2 (BACKEND §18) on the real database (`CP_DATA_SOURCE=db`): Settings →
 * «Сервер и обновления» shows what the worker copied from the updater agent
 * (here written as the worker would: a failed install that changed the database,
 * a newer release, a restart needed) and sends an install only after the
 * password and the 2FA code, as a waiting command. No agent runs here: the
 * command stays waiting, which is what the screen shows.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";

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

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const failedRun = () => ({
  id: "fedcba9876543210",
  kind: "install",
  version: "0.5.0",
  from: "0.4.0",
  by: OWNER,
  startedAt: ago(40),
  endedAt: ago(31),
  seconds: 540,
  outcome: "rolled_back",
  message: "The new version was unhealthy: app is running (unhealthy). Back on 0.4.0",
  migrated: true,
  beforeMigrationAt: ago(38),
  migrations: ["0028_x"],
  steps: [
    { step: "backup", status: "done", seconds: 60, detail: "files copy is off (no offsite storage set up)" },
    { step: "pull", status: "done", seconds: 40 },
    { step: "migrate", status: "done", seconds: 20 },
    { step: "restart", status: "done", seconds: 30 },
    { step: "health", status: "failed", seconds: 300, detail: "app is running (unhealthy)" },
  ],
});

/** The agent's state as `updater_sync` writes it, and one history row. */
const seed = () =>
  withOwnerDb(async (db) => {
    const run = failedRun();
    await db.query(
      `insert into updater_state (id, health, run, previous_version, last_check, last_check_at, synced_at, sync_error)
       values (1, $1, $2, '0.3.2', $3, now(), now(), null)
       on conflict (id) do update set health = excluded.health, run = excluded.run,
         previous_version = excluded.previous_version, last_check = excluded.last_check,
         last_check_at = excluded.last_check_at, synced_at = excluded.synced_at, sync_error = null`,
      [
        JSON.stringify({
          agentVersion: "2",
          version: "0.4.0",
          containers: [
            { service: "app", state: "running", health: "healthy" },
            { service: "worker", state: "running", health: null },
            { service: "postgres", state: "running", health: "healthy" },
            { service: "migrate", state: "exited", health: null },
          ],
          certificate: { domain: "painel.example.com", notAfter: "2027-03-01T12:00:00+00:00" },
          reboot: { required: true, packages: ["linux-image-6.8.0-51"], scheduledFor: null },
          busy: false,
        }),
        JSON.stringify(run),
        JSON.stringify({
          current: "0.4.0",
          updateAvailable: true,
          next: "0.5.1",
          migrationsSinceCurrent: ["0028_x"],
          checkedAt: new Date().toISOString(),
          latest: {
            version: "0.5.1",
            publishedAt: ago(600),
            notes:
              "## [0.5.1]\n- Calculadora de orçamento com aviso de ticket baixo\n- Corrigido: o painel volta mais rápido",
            url: null,
            migrations: ["0028_x"],
            requiresReboot: false,
          },
        }),
      ],
    );
    await db.query(
      `insert into update_runs (run_id, kind, version, from_version, requested_by, started_at, ended_at, seconds,
         outcome, message, migrated, before_migration_at, steps)
       select $1, 'install', '0.5.0', '0.4.0', u.id, $2, $3, 540, 'rolled_back', $4, true, $5, '[]'::jsonb
       from users u where u.email = $6
       on conflict (run_id) do nothing`,
      [run.id, run.startedAt, run.endedAt, run.message, run.beforeMigrationAt, OWNER],
    );
  });

const clean = () =>
  withOwnerDb(async (db) => {
    await db.query(`delete from updater_requests`);
    await db.query(`delete from update_runs`);
    await db.query(`delete from updater_state`);
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b43b2-${name}-${width}.png`, fullPage: true });
}

test("owner: Settings → Server shows the updater and sends an install after the password and 2FA", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.81" });
  await clean();
  await seed();
  try {
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await page.goto("/settings/server");

    const version = page.getByTestId("version-card");
    await expect(version).toContainText("Установлена v0.4.0");
    await expect(version).toContainText("Вернуть можно v0.3.2");
    await expect(page.getByTestId("version-badge")).toContainText("Доступна v0.5.1");
    await expect(page.getByTestId("release-notes")).toContainText("Calculadora de orçamento");
    await expect(page.getByTestId("update-run")).toHaveAttribute("data-outcome", "rolled_back");
    await expect(page.getByTestId("update-outcome")).toContainText("вернулась к v0.4.0");
    await expect(page.getByTestId("update-database")).toContainText("База уже изменена новой версией");
    await expect(page.getByTestId("update-database")).toContainText("RUNBOOK_RESTORE");
    await expect(page.getByTestId("update-history")).toContainText("база изменена");
    await expect(page.getByTestId("reboot-banner")).toContainText("linux-image-6.8.0-51");
    await expect(page.getByTestId("server-services")).toContainText("postgres");
    // The finished migrate is normal after every start: not listed, never red.
    await expect(page.getByTestId("server-services")).not.toContainText("migrate");
    await expect(page.getByTestId("server-demo-note")).toHaveCount(0);
    await shoot(page, "server");
    await page.setViewportSize({ width: 390, height: 844 });
    await shoot(page, "server");
    await page.setViewportSize({ width: 1440, height: 900 });

    // Install: the confirmation, a wrong code is refused, then the right one sends the command.
    await version.getByRole("button", { name: "Установить v0.5.1" }).click();
    const dialog = page.getByTestId("updater-confirm");
    await expect(dialog).toContainText("Установить v0.5.1?");
    await expect(dialog).toContainText("базу панель сама не восстанавливает");
    await dialog.getByLabel("Пароль").fill(E2E_PASSWORD);
    await dialog.getByLabel("Код из приложения 2FA или резервный код").fill("000000");
    await dialog.getByRole("button", { name: "Установить" }).click();
    await expect(page.getByTestId("updater-confirm-error")).toContainText(
      "Неверный или уже использованный код",
    );
    await shoot(page, "confirm");
    await dialog.getByLabel("Код из приложения 2FA или резервный код").fill(await phoneCode(OWNER));
    await dialog.getByRole("button", { name: "Установить" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("updater-request")).toHaveAttribute("data-kind", "waiting");
    await expect(version.getByRole("button", { name: "Установить v0.5.1" })).toBeDisabled();
    await expect(page.getByTestId("updater-blocked")).toContainText("ждём ответа сервера");
    const waiting = await withOwnerDb((db) =>
      db.query<{ command: string; args: { version: string } }>(
        `select command, args from updater_requests where answered_at is null`,
      ),
    );
    expect(waiting.rows).toEqual([{ command: "install", args: { version: "0.5.1" } }]);
    await shoot(page, "waiting");

    // S1: while the panel restarts its health check fails; the screen stays, keeps the last
    // state and says so, instead of a full page load onto an error page.
    await page.route("**/api/health", (route) => route.fulfill({ status: 502, body: "Bad Gateway" }));
    await expect(page.getByTestId("panel-restarting")).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/settings\/server$/);
    await expect(version).toContainText("Установлена v0.4.0");
    await shoot(page, "restarting");
    await page.unroute("**/api/health");
    await expect(page.getByTestId("panel-restarting")).toBeHidden({ timeout: 15_000 });
    await expect(page.getByTestId("updater-request")).toHaveAttribute("data-kind", "waiting");
  } finally {
    await clean();
  }
});
