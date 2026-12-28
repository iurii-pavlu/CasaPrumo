import { expect, test, type Page } from "./fixtures";

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

test.describe("installer app", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 500, "phone-first screen, checked at 390 px");

  test("runs a job from start to Pix payment and moves to the next one", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/m");
    await page.waitForLoadState("networkidle");
    const job = page.getByTestId("current-job");
    await expect(page.getByText("Сегодня · 3 заказа")).toBeVisible();
    await expect(job).toContainText("Beatriz");

    await job.getByRole("button", { name: "Начать работу" }).click();
    const finish = job.getByRole("button", { name: "Завершить работу" });
    await expect(finish).toBeDisabled();

    await job.getByRole("button", { name: "Добавить фото (демо)" }).click();
    await job.getByRole("button", { name: "Добавить фото (демо)" }).click();
    await expect(job.getByTestId("photos-after")).toContainText("2 из 2");
    await expect(job.getByTestId("finish-needs")).toContainText("1 пункт");
    await expect(finish).toBeDisabled();

    await job.getByLabel("Фото до и после").check();
    await expect(finish).toBeEnabled();
    // C-03: the question about the photos never blocks Finish; the answer shows at once.
    const consent = job.getByTestId("photo-consent");
    await expect(consent).toHaveAttribute("data-answer", "none");
    await consent.getByLabel("Да, без имени и адреса").check();
    await expect(consent).toHaveAttribute("data-answer", "anonymous");
    await finish.click();

    await expect(job.getByText("Ожидаем оплату…")).toBeVisible();
    await job.getByRole("button", { name: "Симулировать оплату (прототип)" }).click();
    await expect(job.getByText(/Оплачено по Pix/)).toBeVisible();

    await job.getByRole("button", { name: "Следующий заказ" }).click();
    await expect(page.getByTestId("current-job")).toContainText("Cláudia");
    expect(errors).toEqual([]);
  });

  test("measures one field at a time, as the tape types, and shows what is stored (C-08)", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.goto("/m");
    await page.waitForLoadState("networkidle");
    const job = page.getByTestId("current-job");
    // Measuring starts at the client's.
    await expect(job.getByTestId("measure-open")).toHaveCount(0);
    await job.getByRole("button", { name: "Я у клиента, начать работу" }).click();
    await job.getByTestId("measure-open").click();
    const sheet = page.getByTestId("measure-sheet");
    await sheet.getByRole("button", { name: "Новый замер" }).click();
    // «2 trilhos no cortineiro» is about curtains.
    await expect(sheet.getByRole("button", { name: "Шторы и жалюзи" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await sheet.getByLabel("Какое окно, стена или комната").fill("Sala, janela 1");
    await page.keyboard.press("Enter");

    // From here on the keys go to the page, as a Bluetooth tape sends them: the form holds the focus.
    const field = sheet.getByTestId("measure-field");
    const on = (key: string) => expect(field).toHaveAttribute("data-field", key);
    await on("largura-do-vao");
    await page.keyboard.type("185,55");
    await expect(sheet.getByTestId("measure-preview")).toContainText("≈ 1856 мм");
    await page.screenshot({ path: "test-results/screens/c08-field-demo-390.png" });
    await page.keyboard.press("Enter");
    await on("altura-do-vao");
    await expect(sheet.getByTestId("measure-last")).toContainText("185,6 см · записано 1856 мм, округлено");
    // A tape set to mm: the unit stays for the next «cm» fields; Tab works like Enter.
    await sheet.getByRole("button", { name: "мм", exact: true }).click();
    await page.keyboard.type("2.400");
    await page.keyboard.press("Enter");
    await expect(sheet.getByTestId("measure-problem")).toContainText("тысячи, дробь или метры");
    // Measured again after a refusal: the new value replaces the refused one, it is not added to it.
    await page.keyboard.type("2.400");
    await expect(sheet.getByTestId("measure-value")).toHaveValue("2.400");
    await page.keyboard.press("Enter");
    await expect(sheet.getByTestId("measure-problem")).toBeVisible();
    // By hand the refused value can still be corrected in place: the point goes, the digits stay.
    for (const key of ["Home", "ArrowRight", "Delete"]) await page.keyboard.press(key);
    await expect(sheet.getByTestId("measure-value")).toHaveValue("2400");
    await page.keyboard.press("Tab");
    await on("piso-ao-teto");
    await expect(sheet.getByRole("button", { name: "мм", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Enter on an empty field stays there; the button skips it.
    await page.keyboard.press("Enter");
    await expect(sheet.getByTestId("measure-problem")).toContainText("Впишите размер");
    await sheet.getByRole("button", { name: "Пропустить" }).click();
    await on("folga-esquerda");

    // Back to a stored value: it is selected, so what is typed replaces it.
    await sheet.getByTestId("measure-last").click();
    await on("altura-do-vao");
    await expect(sheet.getByTestId("measure-value")).toHaveValue("2400");
    await page.keyboard.type("2410");
    await sheet.getByRole("button", { name: "Закрыть замеры" }).click();
    await expect(sheet).toHaveCount(0);

    // Closing stored it. The set is on the card and opens again.
    await expect(job.getByTestId("measure-open")).toContainText("1 место");
    await job.getByTestId("measure-open").click();
    await on("altura-do-vao");
    await sheet.getByRole("button", { name: "Назад" }).click();
    await on("largura-do-vao");
    await sheet.getByRole("button", { name: "К списку замеров" }).click();
    const set = sheet.getByTestId("measure-set");
    await expect(set).toContainText("Sala, janela 1");
    await expect(set).toContainText("185,6 см");
    await expect(set).toContainText("2410 мм");
    await expect(set.getByRole("button", { name: "Продолжить: 2 из 8" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("shows the Pix error state and lets the installer retry", async ({ page }) => {
    await page.goto("/m?pix=error");
    await page.waitForLoadState("networkidle");
    const job = page.getByTestId("current-job");
    await job.getByRole("button", { name: "Начать работу" }).click();
    await job.getByLabel("Фото до и после").check();
    await job.getByRole("button", { name: "Добавить фото (демо)" }).click();
    await job.getByRole("button", { name: "Добавить фото (демо)" }).click();
    await job.getByRole("button", { name: "Завершить работу" }).click();

    await expect(job.getByTestId("pix-error")).toBeVisible();
    await job.getByRole("button", { name: "Повторить Pix" }).click();
    await expect(job.getByText("Ожидаем оплату…")).toBeVisible();
  });

  test("switches the installer app to Portuguese and keeps it", async ({ page }) => {
    await page.goto("/m");
    await page.waitForLoadState("networkidle");
    await page.getByTestId("installer-locale-toggle").click();
    await expect(page.getByRole("button", { name: "Iniciar serviço" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: /Hoje/ })).toBeVisible();
    await page.getByTestId("installer-locale-toggle").click();
    await expect(page.getByText("Сегодня · 3 заказа")).toBeVisible();
  });

  test("goes back to the owner dashboard from the profile", async ({ page }) => {
    await page.goto("/m");
    await page.getByRole("link", { name: "Профиль" }).click();
    await expect(page).toHaveURL(/\/m\/perfil$/);
    await page.getByRole("link", { name: "В панель владельца (демо)" }).click();
    await expect(page).toHaveURL(/\/goals$/);
  });
});

test.describe("installer assistant and tabs", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 500, "phone-first screen, checked at 390 px");

  test("answers work questions, refuses others and counts the quota", async ({ page }) => {
    await page.goto("/m");
    await page.waitForLoadState("networkidle");
    await page.getByTestId("installer-chat-open").click();
    const chat = page.getByRole("dialog", { name: "Ассистент" });
    await expect(chat.getByTestId("assistant-quota")).toHaveText("8 из 20 вопросов сегодня");

    await chat.getByRole("button", { name: "График на завтра" }).click();
    await expect(chat.getByTestId("assistant-messages")).toContainText("Завтра 2 заказа");
    await expect(chat.getByTestId("assistant-quota")).toHaveText("9 из 20 вопросов сегодня");

    await chat.getByLabel("Вопрос ассистенту").first().fill("Какая прибыль у компании?");
    await chat.getByLabel("Вопрос ассистенту").first().press("Enter");
    await expect(chat.getByTestId("assistant-messages").locator("div").last()).toContainText(
      "Здесь я помогаю только с вашей работой",
    );
    await expect(chat.getByTestId("assistant-quota")).toHaveText("10 из 20 вопросов сегодня");

    await page.keyboard.press("Escape");
    await expect(chat).toHaveCount(0);
  });

  test("opens the assistant from a link", async ({ page }) => {
    await page.goto("/m?chat=1");
    await expect(page.getByRole("dialog", { name: "Ассистент" })).toBeVisible();
  });

  test("shows the 7-day agenda", async ({ page }) => {
    await page.goto("/m/agenda");
    await expect(page.getByTestId("agenda-day")).toHaveCount(7);
    await expect(page.getByTestId("agenda-day").first()).toContainText("09:30 · Trilho no cortineiro");
  });

  test("logs a used material and flags low stock", async ({ page }) => {
    await page.goto("/m/estoque");
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("Мало: 2")).toBeVisible();
    const shoeCovers = page.getByTestId("stock-item").filter({ hasText: "Бахилы" });
    await expect(shoeCovers.getByTestId("stock-qty")).toHaveText("18 пар");
    await shoeCovers.getByRole("button", { name: "Использовал 1" }).click();
    await expect(shoeCovers.getByTestId("stock-qty")).toHaveText("17 пар");
  });

  test("shows only the installer's own figures in the profile", async ({ page }) => {
    await page.goto("/m/perfil");
    await expect(page.getByTestId("profile-payout")).toContainText("R$ 2.420");
    await expect(page.getByTestId("profile-payout")).toContainText("05/01/2027");
    await expect(page.getByText("R$ 8.430")).toHaveCount(0);
  });
});

test("opens the measurement form at both widths (C-08)", async ({ page }) => {
  await page.goto("/m");
  await page.waitForLoadState("networkidle");
  const width = page.viewportSize()?.width ?? 0;
  const job = page.getByTestId("current-job");
  await job.getByRole("button", { name: "Начать работу" }).click();
  await job.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/screens/c08-card-demo-${width}.png` });
  await job.getByTestId("measure-open").click();
  const sheet = page.getByTestId("measure-sheet");
  await sheet.getByRole("button", { name: "Новый замер" }).click();
  await page.screenshot({ path: `test-results/screens/c08-start-demo-${width}.png` });
  await sheet.getByRole("button", { name: "Начать замер" }).click();
  await expect(sheet.getByTestId("measure-value")).toBeFocused();
  // Every field and unit fits: nothing sticks out sideways.
  const over = await sheet.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(over).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/screens/c08-form-demo-${width}.png` });
});

test("renders the installer app as a phone column on a desktop", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/m");
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("current-job")).toContainText("Beatriz");
  await expect(page.getByRole("navigation")).toBeVisible();
  expect(errors).toEqual([]);
});
