import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/** A-27: Settings → «Сервер и обновления» and «Резервные копии». Nothing runs on a server. */

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function asRole(context: BrowserContext, role: string) {
  await context.addInitScript((r) => window.localStorage.setItem("cp:demo-role", r), role);
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** Saved under test-results/screens for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/settings-${name}-${width}.png`, fullPage: true });
}

test("server tab matches the mockup", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "/settings/server");
  const tabs = page.getByRole("navigation", { name: "Вкладки настроек" });
  await expect(tabs.getByRole("link", { name: "Сервер и обновления" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByTestId("reboot-banner")).toContainText("Нужна перезагрузка сервера");
  await expect(page.getByTestId("reboot-banner")).toContainText("около 2 минут");

  const version = page.getByTestId("version-card");
  await expect(version).toContainText("Установлена v0.3.2");
  await expect(version).toContainText("от 28/11/2026 · репозиторий GitHub, закрытый");
  await expect(page.getByTestId("version-badge")).toHaveText("Доступна v0.4.0 от 06/12");
  await expect(page.getByTestId("release-notes")).toContainText(
    "Калькулятор сметы с предупреждением о низком чеке",
  );
  await expect(page.getByTestId("release-notes")).toContainText(
    "Изменений в базе: 2 · перезагрузка сервера после установки не нужна",
  );

  const run = page.getByTestId("update-run");
  await expect(run).toContainText("Последнее обновление · v0.3.2 · 28/11 02:10");
  await expect(run).toContainText("Обновление базы, 3 изменения");
  await expect(page.getByTestId("update-outcome")).toHaveText("Готово за 8 мин, откат не понадобился");

  await expect(page.getByTestId("health-cpu")).toContainText("11%");
  await expect(page.getByTestId("health-cpu")).toContainText("Нагрузка 0,42 при 4 ядрах");
  await expect(page.getByTestId("health-memory")).toContainText("3,1 из 8 ГБ");
  await expect(page.getByTestId("health-memory")).toContainText("Свободно 4,9 ГБ");
  await expect(page.getByTestId("health-disk")).toContainText("61 ГБ свободно");
  await expect(page.getByTestId("health-latency")).toContainText("95% запросов быстрее · ошибок 0,0%");

  const services = page.getByTestId("server-services");
  await expect(services).toContainText("Сервер работает 12 дней · инцидентов за 30 дней: 0");
  await expect(services.getByRole("row", { name: /База данных/ })).toContainText(
    "Размер 1,2 ГБ · отставание копии 2 мин",
  );
  await expect(services.getByRole("row", { name: /Прокси и HTTPS/ })).toContainText(
    "Сертификат до 03/03/2027",
  );
  await expect(services.getByRole("row", { name: /Агент обновлений/ })).toContainText(
    "Последняя проверка 04:30",
  );
  const history = page.getByTestId("update-history");
  await expect(history.getByRole("row", { name: /v0.3.1/ })).toContainText("откат, затем успешно");
  await shoot(page, "server");
  expect(errors).toEqual([]);
});

test("«Установить» asks first, then plays the five steps", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "/settings/server");
  await page.getByRole("button", { name: "Установить v0.4.0" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Установить v0.4.0?");
  await expect(dialog).toContainText("пароль владельца или код 2FA");
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await expect(page.getByTestId("update-run")).toContainText("Последнее обновление · v0.3.2");

  await page.getByRole("button", { name: "Установить v0.4.0" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Установить", exact: true }).click();
  const run = page.getByTestId("update-run");
  await expect(run).toContainText("Обновление до v0.4.0 · идёт");
  await expect(run.locator('[data-status="running"]')).toContainText("Резервная копия базы и файлов");
  await expect(page.getByRole("button", { name: "Проверить обновления" })).toBeDisabled();
  await expect(run).toContainText("Обновление базы, 2 изменения");

  await expect(page.getByTestId("update-outcome")).toHaveText("Готово за 8 мин, откат не понадобился", {
    timeout: 10_000,
  });
  await expect(run.locator('[data-status="done"]')).toHaveCount(5);
  await expect(page.getByTestId("version-card")).toContainText("Установлена v0.4.0");
  await expect(page.getByTestId("version-badge")).toHaveText("Последняя версия");
  await expect(page.getByTestId("update-history").getByRole("row").nth(1)).toContainText("v0.4.0");
  await expect(page.getByText("Панель обновлена до v0.4.0")).toBeVisible();

  await page.getByRole("button", { name: "Проверить обновления" }).click();
  await expect(page.getByText("Новых версий нет, установлена последняя: v0.4.0")).toBeVisible();

  await page.getByRole("button", { name: "Вернуть прошлую версию" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Вернуть v0.3.2" }).click();
  await expect(page.getByTestId("version-card")).toContainText("Установлена v0.3.2");
  await expect(page.getByTestId("update-history").getByRole("row").nth(1)).toContainText("возврат на v0.3.2");
  await expect(page.getByRole("button", { name: "Вернуть прошлую версию" })).toBeDisabled();
  await shoot(page, "server-installed");
  expect(errors).toEqual([]);
});

test("a failed health check rolls back by itself", async ({ page }) => {
  await open(page, "/settings/server?update=fail");
  await page.getByRole("button", { name: "Установить v0.4.0" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Установить", exact: true }).click();
  await expect(page.getByTestId("update-outcome")).toHaveText(
    "Проверка здоровья не прошла: работает v0.3.2, данные не потеряны",
    { timeout: 10_000 },
  );
  await expect(page.getByTestId("version-card")).toContainText("Установлена v0.3.2");
  await expect(page.getByTestId("update-history").getByRole("row").nth(1)).toContainText(
    "откат, работает прошлая",
  );
});

test("reboot: at night is scheduled, now asks first", async ({ page }) => {
  await open(page, "/settings/server");
  const banner = page.getByTestId("reboot-banner");
  await banner.getByRole("button", { name: "Перезагрузить ночью в 04:15" }).click();
  await expect(banner).toContainText("Перезагрузка назначена на 04:15 ночью");
  await banner.getByRole("button", { name: "Отменить" }).click();
  await banner.getByRole("button", { name: "Сейчас" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Перезагрузить сервер сейчас?");
  await dialog.getByRole("button", { name: "Перезагрузить сейчас" }).click();
  await expect(page.getByTestId("reboot-banner")).toHaveCount(0);
  await expect(page.getByTestId("server-services")).toContainText("Сервер работает 0 дней");
});

test("backups tab: cards, schedule, restore test and runs", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "/settings/backups");
  await expect(page.getByTestId("backup-full")).toContainText("Сегодня, 03:00");
  await expect(page.getByTestId("backup-restore")).toContainText("06/12");
  await expect(page.getByTestId("backup-offsite")).toContainText("Хранение: 7 дней, 4 недели, 12 месяцев");
  const runs = page.getByTestId("backup-runs");
  await expect(runs.getByRole("row", { name: /07\/12 03:00/ })).toContainText("Полная копия базы");
  await expect(runs.getByRole("row", { name: /07\/12 03:00/ })).toContainText("142 МБ");
  await expect(runs).toContainText("нельзя изменить или удалить");
  await shoot(page, "backups");

  const schedule = page.getByTestId("backup-schedule");
  await schedule.getByLabel("Ежедневных").fill("5");
  await schedule.getByRole("button", { name: "Сохранить" }).click();
  await expect(schedule).toContainText("Не меньше 7");
  await schedule.getByLabel("Ежедневных").fill("14");
  await schedule.getByLabel("Полная копия базы каждую ночь в").selectOption("02:00");
  await expect(page.getByTestId("backup-alert-time")).toContainText("Нет успешной копии до 03:00");
  await schedule.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Расписание копий сохранено")).toBeVisible();
  await expect(page.getByTestId("backup-offsite")).toContainText("Хранение: 14 дней, 4 недели, 12 месяцев");

  await page.getByRole("button", { name: "Проверить восстановление сейчас" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Копия от 07/12 03:00");
  await dialog.getByRole("button", { name: "Проверить", exact: true }).click();
  await expect(page.getByText("Идёт проверка восстановления")).toBeVisible();
  await expect(
    page.getByText("Восстановление проверено: копия от 07/12 читается, строки совпадают"),
  ).toBeVisible();
  await expect(page.getByTestId("backup-restore")).toContainText("07/12");
  await expect(page.getByTestId("backup-restore")).toContainText("следующая 03/01");
  await expect(runs.getByRole("row", { name: /07\/12 17:42/ })).toContainText("Проверка восстановления");
  expect(errors).toEqual([]);
});

test("only the owner opens server and backups", async ({ page, context }) => {
  await asRole(context, "accountant");
  for (const path of ["/settings/server", "/settings/backups"]) {
    await page.goto(path);
    await expect(page.getByTestId("no-access")).toBeVisible();
    await expect(page.getByTestId("version-card")).toHaveCount(0);
    await expect(page.getByTestId("backup-runs")).toHaveCount(0);
  }
});

test("Portuguese labels", async ({ page, context }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "pt-BR", url: "http://localhost:3100" }]);
  await open(page, "/settings/server");
  await expect(page.getByTestId("reboot-banner")).toContainText("O servidor precisa reiniciar");
  await expect(page.getByTestId("version-card")).toContainText("Instalada v0.3.2");
  await open(page, "/settings/backups");
  await expect(page.getByTestId("backup-schedule")).toContainText("Agenda e retenção");
});
