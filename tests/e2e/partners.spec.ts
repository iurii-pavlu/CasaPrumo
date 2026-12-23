import { expect, test, type BrowserContext, type Page } from "./fixtures";

/** A-30: Partners — table, KR that agrees with Goals, partner card, "+ Партнёр". */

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

async function openPartners(page: Page, path = "/partners") {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** Saved under test-results/screenshots for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screenshots/partners-${name}-${width}.png`, fullPage: true });
}

/** The table on desktop, the cards on phones. */
function list(page: Page) {
  const width = page.viewportSize()?.width ?? 0;
  return page.getByTestId(width >= 768 ? "partners-table" : "partners-cards");
}

test("the KR says 2 / 5, as on Goals, and the list shows orders and revenue", async ({ page }) => {
  const errors = collectErrors(page);
  await openPartners(page);
  await expect(page.getByTestId("partners-kr")).toContainText("2 / 5");
  const partners = list(page);
  await expect(partners).toContainText("Studio Linha");
  await expect(partners).toContainText("R$ 700");
  await expect(partners).toContainText("Bruna Teixeira Arquitetura");
  await expect(partners).toContainText("Persianas Sul");
  await expect(partners).toContainText("10%");
  if ((page.viewportSize()?.width ?? 0) >= 768) {
    await expect(partners.locator("tfoot tr")).toContainText("R$ 850");
  }
  await shoot(page, "list");

  await page.goto("/goals");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("2 / 5").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("the city tab filters the list; the KR stays company-wide", async ({ page }) => {
  await openPartners(page);
  await page.getByRole("button", { name: "Балнеариу-Камбориу", exact: true }).click();
  await expect(list(page)).toContainText("Casa Mar Decor");
  await expect(list(page)).not.toContainText("Studio Linha");
  await expect(page.getByTestId("partners-kr")).toContainText("2 / 5");
});

test("a partner opens its card with terms, orders and the B2B price list", async ({ page }) => {
  const errors = collectErrors(page);
  await openPartners(page);
  await list(page)
    .getByRole("link", { name: /Studio Linha/ })
    .click();
  await expect(page).toHaveURL(/\/partners\/studio-linha$/);
  const card = page.getByTestId("partner-card");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("partner-commission")).toHaveText("10%");
  await expect(page.getByTestId("partner-orders")).toContainText("#0152 · Studio Linha");
  await expect(page.getByTestId("partner-orders")).toContainText("#0130 · Larissa");
  await expect(page.getByTestId("partner-revenue")).toHaveText("R$ 700");
  await expect(page.getByTestId("partner-price-list")).toContainText("R$ 320");
  await shoot(page, "card");
  await page.getByRole("link", { name: "Партнёры", exact: true }).first().click();
  await expect(page).toHaveURL(/\/partners$/);
  expect(errors).toEqual([]);
});

test("a prospect has no terms yet", async ({ page }) => {
  await openPartners(page, "/partners/cortinas-vale");
  await expect(page.getByTestId("partner-no-terms")).toBeVisible();
});

test("the owner adds a partner with a commission", async ({ page }) => {
  await openPartners(page);
  await page.getByTestId("add-partner").click();
  const form = page.getByTestId("new-partner-form");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form).toContainText("Укажите название");
  await form.getByLabel("Название").fill("Ateliê Ponto");
  await form.getByLabel("Контакт").fill("Renata");
  await form.getByLabel("Телефон").fill("(47) 3322-1100");
  await form.getByLabel("Комиссия, %").fill("7,5");
  await shoot(page, "form");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(list(page)).toContainText("Ateliê Ponto");
  await expect(list(page)).toContainText("7,5%");
  await expect(page.getByTestId("partners-kr")).toContainText("2 / 5");

  await list(page)
    .getByRole("link", { name: /Ateliê Ponto/ })
    .click();
  await expect(page.getByTestId("partner-commission")).toHaveText("7,5%");
});

test("the manager adds partners but does not set terms", async ({ page, context }) => {
  await asRole(context, "manager");
  await openPartners(page);
  await page.getByTestId("add-partner").click();
  const form = page.getByTestId("new-partner-form");
  await expect(page.getByTestId("terms-owner-only")).toBeVisible();
  await expect(form.getByLabel("Комиссия, %")).toHaveCount(0);
});

test("the accountant does not see Partners", async ({ page, context }) => {
  await asRole(context, "accountant");
  await page.goto("/partners");
  await expect(page.getByTestId("no-access")).toBeVisible();
});

test("an unknown partner shows not found", async ({ page }) => {
  await openPartners(page, "/partners/unknown");
  await expect(page.getByTestId("partner-not-found")).toBeVisible();
});

test("B-42b: the owner pays a partner's commission and changes the terms (demo: kept on the page)", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await openPartners(page, "/partners/studio-linha");
  const box = page.getByTestId("partner-commissions");
  // #0130 paid R$ 700,00 at 10 %: R$ 70,00 accrued.
  await expect(box.getByTestId("commissions-due")).toHaveText("R$ 70,00");
  const row = box.getByTestId("commission-0130");
  await expect(row).toHaveAttribute("data-status", "accrued");
  await expect(row).toContainText("10% от R$ 700,00");
  await shoot(page, "commissions");

  await box.getByRole("button", { name: "Выплатить R$ 70,00" }).click();
  const dialog = page.getByTestId("pay-commissions");
  await dialog.getByLabel("Как выплачено").selectOption("transfer");
  await shoot(page, "pay");
  await dialog.getByRole("button", { name: "Выплатить R$ 70,00" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toHaveAttribute("data-status", "paid");
  await expect(row).toContainText("Перевод");
  await expect(box.getByTestId("commissions-due")).toHaveText("R$ 0,00");

  await page.getByRole("button", { name: "Изменить условия" }).click();
  const terms = page.getByTestId("terms-dialog");
  await terms.getByLabel("Комиссия, %").fill("60");
  await expect(terms.getByRole("alert")).toBeVisible();
  await expect(terms.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await terms.getByLabel("Комиссия, %").fill("12,5");
  await terms.getByRole("button", { name: "Сохранить" }).click();
  await expect(terms).toBeHidden();
  await expect(page.getByTestId("partner-commission")).toHaveText("12,5%");
  // The commission already paid keeps its 10 %.
  await expect(row).toContainText("10% от R$ 700,00");
  expect(errors).toEqual([]);
});

test("B-42b: the owner cancels an accrued commission with a reason", async ({ page }) => {
  await openPartners(page, "/partners/studio-linha");
  const box = page.getByTestId("partner-commissions");
  await box.getByTestId("commission-0130").getByRole("button", { name: "Отменить" }).click();
  const dialog = page.getByTestId("cancel-commission");
  await expect(dialog.getByRole("button", { name: "Отменить комиссию" })).toBeDisabled();
  await dialog.getByLabel("Причина (от 5 символов)").fill("Pedido devolvido");
  await dialog.getByRole("button", { name: "Отменить комиссию" }).click();
  await expect(box.getByTestId("commission-0130")).toHaveAttribute("data-status", "cancelled");
  await expect(box.getByTestId("commissions-due")).toHaveText("R$ 0,00");
});

test("B-42b: the owner undoes a payout with a reason, and the order is due again", async ({ page }) => {
  await openPartners(page, "/partners/studio-linha");
  const box = page.getByTestId("partner-commissions");
  const row = box.getByTestId("commission-0130");
  await box.getByRole("button", { name: "Выплатить R$ 70,00" }).click();
  await page.getByTestId("pay-commissions").getByRole("button", { name: "Выплатить R$ 70,00" }).click();
  await expect(row).toHaveAttribute("data-status", "paid");

  await row.getByRole("button", { name: "Отменить выплату" }).click();
  const dialog = page.getByTestId("undo-payout");
  await expect(dialog).toContainText("Отменить выплату R$ 70,00?");
  await expect(dialog).toContainText("Заказ #0130 снова станет к выплате");
  await expect(dialog.getByRole("button", { name: "Отменить выплату" })).toBeDisabled();
  await dialog.getByLabel("Причина (от 5 символов)").fill("Pix devolvido");
  await shoot(page, "undo-payout");
  await dialog.getByRole("button", { name: "Отменить выплату" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toHaveAttribute("data-status", "accrued");
  await expect(box.getByTestId("commissions-due")).toHaveText("R$ 70,00");
});

test("B-42d: the owner corrects a commission with a reason; it is paid with the next payout", async ({
  page,
}) => {
  await openPartners(page, "/partners/studio-linha");
  const box = page.getByTestId("partner-commissions");
  await box.getByTestId("commission-0130").getByRole("button", { name: "Корректировка" }).click();
  const dialog = page.getByTestId("correct-commission");
  await dialog.getByLabel("Как изменить").selectOption("minus");
  await dialog.getByLabel("Сумма, R$").fill("80");
  await expect(dialog.getByRole("alert")).toContainText("меньше нуля");
  await dialog.getByLabel("Сумма, R$").fill("10");
  await expect(dialog).toContainText("Станет по заказу: R$ 60,00");
  await dialog.getByLabel("Причина (от 5 символов)").fill("Desconto combinado");
  await shoot(page, "correct");
  await dialog.getByRole("button", { name: "Сохранить корректировку" }).click();
  await expect(dialog).toBeHidden();
  const correction = box.getByTestId("correction-0130");
  await expect(correction).toContainText("−R$ 10,00");
  await expect(correction).toContainText("Корректировка: Desconto combinado");
  await expect(box.getByTestId("commissions-due")).toHaveText("R$ 60,00");
  await expect(box.getByRole("button", { name: "Выплатить R$ 60,00" })).toBeEnabled();
});

test("B-42c: the owner pauses a partner and links and unlinks a client (demo: kept on the page)", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await openPartners(page, "/partners/studio-linha");
  const status = page.getByTestId("partner-status-edit");
  await status.getByLabel("Статус партнёра").selectOption("paused");
  await expect(status).toContainText("с новых оплат комиссия не начисляется");
  await status.getByRole("button", { name: "Сохранить статус" }).click();
  await expect(page.getByTestId("partner-card").getByText("Пауза").first()).toBeVisible();

  const clients = page.getByTestId("partner-clients");
  const linked = clients.getByRole("list", { name: "Клиенты партнёра" }).getByRole("listitem");
  const before = await linked.count();
  await clients.getByLabel("Привязать клиента").selectOption({ index: 1 });
  await clients.getByRole("button", { name: "Привязать", exact: true }).click();
  await expect(linked).toHaveCount(before + 1);
  await shoot(page, "clients");

  await linked.first().getByRole("button", { name: "Отвязать" }).click();
  const dialog = page.getByTestId("unlink-client");
  await dialog.getByRole("button", { name: "Отвязать" }).click();
  await expect(dialog).toBeHidden();
  await expect(linked).toHaveCount(before);
  expect(errors).toEqual([]);
});

test("B-42b: the manager sees no commissions and cannot change terms", async ({ page, context }) => {
  await asRole(context, "manager");
  await openPartners(page, "/partners/studio-linha");
  await expect(page.getByTestId("partner-card")).toBeVisible();
  await expect(page.getByTestId("partner-commissions")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Изменить условия" })).toHaveCount(0);
  await expect(page.getByTestId("partner-status-edit")).toHaveCount(0);
  await expect(page.getByTestId("partner-clients")).toHaveCount(0);
});
