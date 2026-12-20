import { readFileSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "./fixtures";

/** A-23/A-24: Finance — every tab. Numbers agree with Goals and the top bar. */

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

async function openFinance(page: Page, query = "") {
  await page.goto(`/finance${query}`);
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** Saved under test-results/screenshots for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screenshots/finance-${name}-${width}.png`, fullPage: true });
}

test("summary agrees with Goals and the top bar", async ({ page }) => {
  const errors = collectErrors(page);
  await openFinance(page);
  const kpis = page.getByTestId("finance-kpis");
  await expect(kpis).toContainText("R$ 8.430");
  await expect(kpis).toContainText("+R$ 980 сегодня");
  await expect(kpis).toContainText("R$ 86,05");
  await expect(page.getByTestId("finance-week-profit")).toHaveText("R$ 3.120");
  await expect(page.getByTestId("finance-mini-pnl")).toContainText("R$ 4.870");
  await expect(page.getByTestId("finance-mini-pnl")).toContainText("R$ 1.750");
  await expect(page.getByTestId("finance-cash-now")).toHaveText("R$ 8.430");
  await expect(page.getByTestId("finance-receipts")).toContainText("2 расхода без чека");
  await shoot(page, "summary");

  await page.goto("/goals");
  await expect(page.getByTestId("finance-week")).toContainText("R$ 3.120");
  expect(errors).toEqual([]);
});

test("ledger filters, opens an order and adds an entry", async ({ page }) => {
  const errors = collectErrors(page);
  await openFinance(page, "?tab=ledger");
  const ledger = page.getByTestId("finance-ledger");
  await expect(ledger).toContainText("Оплата заказа · Beatriz");
  await expect(ledger).toContainText("Итого, операций: 27");
  await shoot(page, "ledger");

  await ledger.getByRole("button", { name: "Расходы", exact: true }).click();
  await expect(ledger).not.toContainText("Оплата заказа · Beatriz");
  await expect(ledger).toContainText("Meta Ads · Блуменау, неделя");

  await ledger.getByLabel("Только без чека").check();
  await expect(ledger).toContainText("Итого, операций: 2");
  await ledger.getByLabel("Только без чека").uncheck();

  await ledger.getByRole("button", { name: "Все", exact: true }).click();
  await ledger.getByRole("button", { name: "Открыть заказ #0129" }).click();
  const order = page.getByRole("dialog", { name: "Заказ #0129 · Eduardo" });
  await expect(order).toContainText("R$ 784,00");
  await order.getByRole("button", { name: "Close" }).click();
  await expect(order).toBeHidden();

  await ledger.getByRole("button", { name: "+ Операция" }).click();
  const form = page.getByTestId("add-entry-form");
  await form.getByLabel("Сумма, R$").fill("abc");
  await form.getByRole("button", { name: "Добавить" }).click();
  await expect(form).toContainText("Введите сумму больше нуля");
  await form.getByLabel("Сумма, R$").fill("180,00");
  await form.getByLabel("Описание").fill("Тестовый расход");
  await shoot(page, "add-entry");
  await form.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText("Операция сохранена")).toBeVisible();
  await expect(page.getByText("Изменено только на этой странице (демо)").first()).toBeVisible();
  await expect(ledger).toContainText("Тестовый расход");
  await expect(ledger).toContainText("новая");
  await expect(ledger).toContainText("Итого, операций: 28");

  // B-27: a hand-typed row is changed and deleted with a reason.
  await ledger.getByRole("button", { name: "Изменить: Тестовый расход" }).click();
  const edit = page.getByTestId("add-entry-form");
  await expect(edit.getByLabel("Сумма, R$")).toHaveValue("180,00");
  await edit.getByLabel("Сумма, R$").fill("200,00");
  await edit.getByRole("button", { name: "Сохранить" }).click();
  await expect(edit).toContainText("Напишите причину");
  await edit.getByLabel("Причина исправления").fill("Ошибка в сумме по чеку");
  await shoot(page, "edit-entry");
  await edit.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Исправление сохранено")).toBeVisible();
  await expect(ledger).toContainText("R$ 200,00");

  await ledger.getByRole("button", { name: "Изменить: Тестовый расход" }).click();
  const again = page.getByTestId("add-entry-form");
  await again.getByLabel("Причина исправления").fill("Добавлена по ошибке");
  await again.getByRole("button", { name: "Удалить операцию" }).click();
  const confirm = page.getByTestId("delete-entry-confirm");
  await expect(confirm).toContainText("R$ 200,00");
  await confirm.getByRole("button", { name: "Удалить", exact: true }).click();
  await expect(page.getByText("Операция удалена")).toBeVisible();
  await expect(ledger).not.toContainText("Тестовый расход");
  await expect(ledger).toContainText("Итого, операций: 27");

  // Order income follows the order's payment: no edit button on it.
  await expect(ledger.getByRole("button", { name: /Изменить: Оплата заказа/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("ledger: the owner attaches a missing receipt", async ({ page }) => {
  const errors = collectErrors(page);
  await openFinance(page, "?tab=ledger");
  const ledger = page.getByTestId("finance-ledger");
  await ledger.getByLabel("Только без чека").check();
  await expect(ledger).toContainText("Итого, операций: 2");
  await ledger.getByTestId("ledger-receipt").first().click();

  const form = page.getByTestId("receipt-form");
  await form.getByRole("button", { name: "Приложить", exact: true }).click();
  await expect(form.getByRole("alert")).toHaveText("Выберите файл.");
  await form.getByTestId("receipt-file").setInputFiles({
    name: "recibo.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n%%EOF\n"),
  });
  await expect(form).toContainText("Выбран файл: recibo.pdf");
  await form.getByRole("button", { name: "Приложить", exact: true }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText("Чек приложен", { exact: true })).toBeVisible();
  await expect(ledger).toContainText("Итого, операций: 1");
  expect(errors).toEqual([]);
});

test("P&L by period and by dimension", async ({ page }) => {
  const errors = collectErrors(page);
  await openFinance(page, "?tab=pnl");
  await expect(page.getByTestId("pnl-revenue")).toHaveText("R$ 4.870");
  await expect(page.getByTestId("pnl-costs")).toHaveText("R$ 1.750");
  await expect(page.getByTestId("pnl-profit")).toHaveText("R$ 3.120");
  const table = page.getByTestId("pnl-breakdown");
  await expect(table).toContainText("Блуменау");
  await expect(table).toContainText("Не распределено");
  await shoot(page, "pnl");

  await page.getByRole("button", { name: "Спринт 26/11–07/12" }).click();
  await expect(page.getByTestId("pnl-profit")).toHaveText("R$ 5.640");

  await table.getByRole("button", { name: "Каналы" }).click();
  await expect(table).toContainText("Рекомендации");
  await table.getByRole("button", { name: "Исполнители" }).click();
  await expect(table).toContainText("Мастер 1");
  await table.getByRole("button", { name: "Услуги" }).click();
  await expect(table).toContainText("Выезды на замер");
  expect(errors).toEqual([]);
});

test("the accountant sees Finance but cannot add entries", async ({ page, context }) => {
  await asRole(context, "accountant");
  await openFinance(page, "?tab=ledger");
  await expect(page.getByTestId("no-access")).toHaveCount(0);
  await expect(page.getByTestId("finance-ledger")).toBeVisible();
  await expect(page.getByRole("button", { name: "+ Операция" })).toHaveCount(0);
  await expect(page.getByTestId("ledger-receipt")).toHaveCount(0);
});

test("the manager has no access to Finance", async ({ page, context }) => {
  await asRole(context, "manager");
  await openFinance(page);
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expect(page.getByTestId("finance-kpis")).toHaveCount(0);
});

test("payouts: the installer's December payout, marked paid by the owner", async ({ page }) => {
  const errors = collectErrors(page);
  await openFinance(page, "?tab=payouts");
  await expect(page.getByTestId("payouts-kpis")).toContainText("R$ 2.420,00");
  await expect(page.getByTestId("payouts-kpis")).toContainText("05/01/2027");
  const table = page.getByTestId("payouts-table");
  await expect(table).toContainText("Мастер 1");
  await expect(table).toContainText("11 работ");
  await expect(table).toContainText("к выплате");
  await shoot(page, "payouts");

  await table.getByRole("button", { name: "Отметить выплату" }).click();
  const form = page.getByTestId("mark-paid-form");
  await expect(form).toContainText("R$ 2.420,00");
  await expect(page.getByTestId("mark-paid-early")).toBeVisible();
  await shoot(page, "mark-paid");
  await form.getByRole("button", { name: "Выплачено R$ 2.420,00" }).click();
  await expect(page.getByText("Выплата отмечена и добавлена в операции")).toBeVisible();
  await expect(table).toContainText("выплачено 07/12");
  await expect(table).toContainText("нет подтверждения");
  await expect(table.getByRole("button", { name: "Отметить выплату" })).toHaveCount(0);

  await page.getByRole("tab", { name: "Операции" }).click();
  const ledger = page.getByTestId("finance-ledger");
  await expect(ledger).toContainText("Выплата · Мастер 1, 01/12–31/12");
  await expect(ledger).toContainText("Итого, операций: 28");
  expect(errors).toEqual([]);
});

test("taxes: every figure is an estimate; DAS for November is due on 21/12", async ({ page }) => {
  const errors = collectErrors(page);
  await openFinance(page, "?tab=taxes");
  await expect(page.getByTestId("taxes-estimate-banner")).toContainText("оценка, уточнить у бухгалтера");
  await expect(page.getByTestId("taxes-kpis")).toContainText("R$ 86,05");
  await expect(page.getByTestId("taxes-kpis")).toContainText("срок 21/12/2026");
  const das = page.getByTestId("taxes-das");
  await expect(das).toContainText("11/2026");
  await expect(das).toContainText("к оплате");
  await expect(das).toContainText("месяц идёт");
  await expect(page.getByTestId("taxes-limit")).toContainText("R$ 7.790,00 из R$ 13.500,00");
  await expect(page.getByTestId("taxes-regime")).toContainText("31/05/2027");
  await shoot(page, "taxes");
  expect(errors).toEqual([]);
});

test("the accountant reads payouts and taxes but cannot mark a payout paid", async ({ page, context }) => {
  await asRole(context, "accountant");
  await openFinance(page, "?tab=payouts");
  await expect(page.getByTestId("payouts-table")).toContainText("R$ 2.420,00");
  await expect(page.getByRole("button", { name: "Отметить выплату" })).toHaveCount(0);
  await page.getByRole("tab", { name: "Налоги" }).click();
  await expect(page.getByTestId("taxes-das")).toBeVisible();
});

test("payouts and taxes in Portuguese", async ({ page, context }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "pt-BR", url: "http://localhost:3100" }]);
  await openFinance(page, "?tab=taxes");
  await expect(page.getByTestId("taxes-estimate-banner")).toContainText("confirmar com o contador");
  await page.getByRole("tab", { name: "Repasses" }).click();
  await expect(page.getByTestId("payouts-table")).toContainText("a pagar");
});

async function readDownload(page: Page, click: () => Promise<void>) {
  const [download] = await Promise.all([page.waitForEvent("download"), click()]);
  const path = await download.path();
  return { name: download.suggestedFilename(), text: readFileSync(path, "utf8") };
}

test("Pix without an order: matching updates the same income, totals stay", async ({ page }) => {
  const errors = collectErrors(page);
  await openFinance(page, "?tab=pix");
  const inbox = page.getByTestId("pix-inbox");
  await expect(inbox).toContainText("Ждут привязки · 2");
  await expect(inbox).toContainText("+R$ 350,00");
  await expect(inbox).toContainText("Плательщик R. M.");
  await shoot(page, "pix");

  await page.getByTestId("pix-row-um-01").getByRole("button", { name: "Привязать к заказу" }).click();
  const form = page.getByTestId("pix-match-form");
  await expect(form).toContainText("совпадает инициал");
  await form.getByLabel(/#0145/).check();
  await expect(page.getByTestId("pix-match-after")).toContainText("осталось R$ 630,00");
  await shoot(page, "pix-match");
  await form.getByRole("button", { name: "Привязать к #0145" }).click();
  await expect(page.getByText("Платёж привязан к заказу #0145")).toBeVisible();
  await expect(inbox).toContainText("Ждут привязки · 1");
  await expect(page.getByTestId("pix-resolved")).toContainText("J. S. → #0145");

  await page.getByRole("tab", { name: /Операции/ }).click();
  const ledger = page.getByTestId("finance-ledger");
  await expect(ledger).toContainText("Итого, операций: 27");
  await expect(ledger).toContainText("Оплата заказа · Juliana (Pix, J. S.)");
  await expect(ledger).not.toContainText("плательщик J. S.");

  await page.getByRole("tab", { name: "P&L" }).click();
  await expect(page.getByTestId("pnl-revenue")).toHaveText("R$ 4.870");
  expect(errors).toEqual([]);
});

test("accountant package: preview, CSV and the owner's approval", async ({ page }) => {
  const errors = collectErrors(page);
  await openFinance(page, "?tab=accountant");
  await expect(page.getByTestId("package-status")).toContainText("Пакет за 11/2026");
  await expect(page.getByTestId("package-status")).toContainText("черновик");
  await expect(page.getByTestId("package-issues")).toContainText("Замечаний нет");
  await expect(page.getByTestId("package-income")).toContainText("000031");
  await expect(page.getByTestId("package-totals")).toContainText("R$ 2.860,00");
  await shoot(page, "package");

  const csv = await readDownload(page, () => page.getByRole("button", { name: "Скачать CSV" }).click());
  expect(csv.name).toBe("casa-prumo-contador-2026-11.csv");
  expect(csv.text).toContain("Seção;Data;Descrição");
  expect(csv.text).toContain(
    "Receita;27/11/2026;Pagamento do pedido · Rafael;Serviços;Pix;1180,00;#0125;000031;sim",
  );

  await page.getByRole("button", { name: "Отправить после проверки" }).click();
  await shoot(page, "package-confirm");
  await page.getByTestId("package-confirm").getByRole("button", { name: "Одобрить и отправить" }).click();
  await expect(page.getByText("Пакет одобрен (демо, письмо не отправляется)")).toBeVisible();
  await expect(page.getByTestId("package-status")).toContainText("одобрен 07/12/2026");
  await expect(page.getByRole("button", { name: "Отправить после проверки" })).toHaveCount(0);

  await page.getByRole("button", { name: "12/2026" }).click();
  await expect(page.getByTestId("package-status")).toContainText("месяц идёт");
  await expect(page.getByTestId("package-issues")).toContainText("2 Pix без заказа");
  await expect(page.getByTestId("package-issues")).toContainText("2 расхода без чека");
  await expect(page.getByRole("button", { name: "Отправить после проверки" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the accountant: read-only mode, exports allowed, no matching or sending", async ({ page, context }) => {
  const errors = collectErrors(page);
  await asRole(context, "accountant");
  await openFinance(page, "?tab=ledger");
  await expect(page.getByTestId("finance-readonly")).toContainText("Режим чтения");
  const ledgerCsv = await readDownload(page, () => page.getByRole("button", { name: "Экспорт CSV" }).click());
  expect(ledgerCsv.name).toBe("casa-prumo-ledger-2026-12-07.csv");
  expect(ledgerCsv.text).toContain("Оплата заказа · Beatriz");
  await shoot(page, "accountant-ledger");

  await page.getByRole("tab", { name: /Pix без заказа/ }).click();
  await expect(page.getByTestId("pix-inbox")).toContainText("ждёт владельца");
  await expect(page.getByRole("button", { name: "Привязать к заказу" })).toHaveCount(0);

  await page.getByRole("tab", { name: "Пакет бухгалтеру" }).click();
  await expect(page.getByTestId("package-status")).toContainText("Отправляет владелец после проверки");
  await expect(page.getByRole("button", { name: "Скачать CSV" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Отправить после проверки" })).toHaveCount(0);
  await shoot(page, "accountant-package");
  expect(errors).toEqual([]);
});

test("Pix inbox and accountant package in Portuguese", async ({ page, context }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "pt-BR", url: "http://localhost:3100" }]);
  await openFinance(page, "?tab=pix");
  await expect(page.getByTestId("pix-inbox")).toContainText("Pagador J. S.");
  await page.getByRole("tab", { name: "Pacote do contador" }).click();
  await expect(page.getByTestId("package-status")).toContainText("Pacote de 11/2026");
});

test("the owner corrects the opening cash after a review step; others see no button", async ({
  page,
  context,
}) => {
  const errors = collectErrors(page);
  await openFinance(page);
  const flow = page.getByTestId("finance-cash-flow");
  await expect(page.getByTestId("finance-opening-cash")).toHaveText("R$ 3.440");

  await page.getByTestId("opening-cash-edit").click();
  const form = page.getByTestId("opening-cash-form");
  await form.getByLabel("Сумма, R$").fill("4440");
  // A correction without a reason is refused on the screen first.
  await form.getByRole("button", { name: "Проверить" }).click();
  await expect(form).toContainText("Напишите причину");
  await form.getByLabel("Причина исправления").fill("Сверка с выпиской банка");
  await form.getByRole("button", { name: "Проверить" }).click();

  const review = page.getByTestId("opening-cash-review");
  await expect(review).toContainText("Было:");
  await expect(review).toContainText("Причина: Сверка с выпиской банка");
  await shoot(page, "opening-cash-review");
  await page.getByTestId("opening-cash-confirm").click();

  await expect(page.getByTestId("finance-opening-cash")).toHaveText("R$ 4.440");
  await expect(page.getByTestId("finance-cash-now")).toHaveText("R$ 9.430");
  await expect(flow.getByTestId("opening-cash-edit")).toBeVisible();
  expect(errors).toEqual([]);

  await asRole(context, "accountant");
  await openFinance(page);
  await expect(page.getByTestId("finance-cash-flow")).toBeVisible();
  await expect(page.getByTestId("opening-cash-edit")).toHaveCount(0);
});
