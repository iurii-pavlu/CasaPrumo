import { expect, test, type Page } from "./fixtures";

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function openOrders(page: Page) {
  await page.goto("/orders");
  await expect(page.getByTestId("orders-screen")).toBeVisible();
}

test("shows the KPI strip from the seed", async ({ page }) => {
  const errors = collectErrors(page);
  await openOrders(page);
  const screen = page.getByTestId("orders-screen");
  await expect(screen.getByText("Лиды за неделю")).toBeVisible();
  await expect(screen.getByText("36%")).toBeVisible();
  await expect(screen.getByText("R$ 812", { exact: true })).toBeVisible();
  await expect(screen.getByText("из 25 заказов")).toBeVisible();
  expect(errors).toEqual([]);
});

test.describe("desktop pipeline", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1024, "desktop layout only");

  test("six columns with Ana Ribeiro open on the side", async ({ page }) => {
    await openOrders(page);
    for (const id of ["new_lead", "quote_sent", "visit_scheduled", "job_scheduled", "paid", "lost"]) {
      await expect(page.getByTestId(`column-${id}`)).toBeVisible();
    }
    await expect(page.getByTestId("column-paid").getByText("ещё 6 заказов")).toBeVisible();
    const aside = page.getByTestId("client-aside");
    await expect(aside).toContainText("Ana Ribeiro");
    await expect(aside.getByTestId("order-margin")).toContainText("R$ 517 · 44%");
    await page.getByTestId("order-card-0144").getByRole("button").first().click();
    await expect(aside).toContainText("Helena");
  });

  test("dragging to Потерян asks for the refusal reason", async ({ page }) => {
    await openOrders(page);
    await page.dragAndDrop("[data-testid=order-card-0143]", "[data-testid=column-lost]");
    const dialog = page.getByRole("dialog", { name: "Почему потерян заказ #0143?" });
    await dialog.getByLabel("Дорого").check();
    await dialog.getByRole("button", { name: "Отметить потерянным" }).click();
    await expect(page.getByTestId("column-lost").getByTestId("order-card-0143")).toContainText("Дорого");
  });

  test("the owner records an advance by transfer on a scheduled order", async ({ page }) => {
    const errors = collectErrors(page);
    await openOrders(page);
    await page.getByTestId("order-card-0145").getByRole("button").first().click();
    const aside = page.getByTestId("client-aside");
    await expect(aside).toContainText("Juliana");
    await aside.getByTestId("record-payment").click();
    const form = page.getByTestId("payment-form");
    await expect(form.getByTestId("payment-due")).toContainText("R$ 980,00");
    await form.getByLabel("Сумма, R$").fill("1000");
    await form.getByRole("button", { name: "Записать оплату" }).click();
    await expect(form.getByText("Сумма больше, чем осталось получить по заказу.")).toBeVisible();
    await form.getByLabel("Сумма, R$").fill("300");
    await form.getByLabel("Перевод").check();
    await form.getByRole("button", { name: "Записать оплату" }).click();
    await expect(form).toBeHidden();
    await expect(page.getByText("Оплата по заказу #0145 записана")).toBeVisible();
    await expect(aside.getByTestId("order-paid-so-far")).toHaveText("Получено R$ 300,00 из R$ 980,00");
    expect(errors).toEqual([]);
  });

  test("moving to paid needs the owner's override", async ({ page }) => {
    await openOrders(page);
    await page.getByLabel("Переместить в…").selectOption({ label: "Сдано и оплачено" });
    const dialog = page.getByRole("dialog", { name: "Оплата по заказу #0142 не найдена" });
    // The override needs the owner's reason for the journal (B-14).
    await dialog.getByRole("button", { name: "Отметить оплаченным" }).click();
    await expect(dialog.getByText("Напишите причину: от 3 символов")).toBeVisible();
    await dialog.getByTestId("paid-override-reason").fill("Клиент отдал наличные, внесу позже");
    await dialog.getByRole("button", { name: "Отметить оплаченным" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("column-paid").getByTestId("order-card-0142")).toBeVisible();
  });

  test("plain view shows the pipeline as a table", async ({ page }) => {
    await openOrders(page);
    await page.keyboard.press("v");
    await expect(page.getByTestId("orders-table")).toContainText("Ana Ribeiro");
    await expect(page.getByTestId("pipeline")).toHaveCount(0);
  });
});

test("the client's phone is changed in the panel, with the lead form's rules (C-29)", async ({
  page,
  viewport,
}) => {
  const errors = collectErrors(page);
  const width = viewport?.width ?? 0;
  const shoot = (name: string) =>
    page.screenshot({ path: `test-results/screens/c29-${name}-${width}.png`, animations: "disabled" });
  await openOrders(page);
  // Ana's order: open on the side on a desktop, behind its card on a phone.
  if (width < 1024) {
    await page.getByRole("button", { name: "Смета отправлена 2" }).click();
    await page.getByRole("button", { name: "Ana Ribeiro, заказ #0142" }).click();
  }
  const panel = page.getByTestId("client-panel");
  await expect(panel).toContainText("Ana Ribeiro");
  await panel.getByTestId("change-phone").scrollIntoViewIfNeeded();
  await shoot("panel");
  await panel.getByTestId("change-phone").click();

  const form = page.getByTestId("client-phone-form");
  const field = form.getByRole("textbox");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form).toContainText("Введите новый номер");
  await field.fill("12345");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form).toContainText("Нужен бразильский номер");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await shoot("invalid");

  await field.fill("(47) 98888-1234");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText("Телефон изменён: Ana Ribeiro")).toBeVisible();
  await expect(panel.getByTestId("client-phone")).toContainText("-1234");
  expect(errors).toEqual([]);
});

test("a client's address: checks the point, drops it for another street, saves in the demo (MAP-1)", async ({
  page,
  viewport,
}) => {
  const errors = collectErrors(page);
  const width = viewport?.width ?? 0;
  const shoot = (name: string) =>
    page.screenshot({ path: `test-results/screens/map1-${name}-${width}.png`, animations: "disabled" });
  await openOrders(page);
  if (width < 1024) {
    await page.getByRole("button", { name: "Смета отправлена 2" }).click();
    await page.getByRole("button", { name: "Ana Ribeiro, заказ #0142" }).click();
  }
  const panel = page.getByTestId("client-panel");
  await panel.getByTestId("change-place").click();
  const form = page.getByTestId("client-place-form");
  await expect(form.getByLabel("ЖК, корпус и квартира")).toHaveValue("Ed. Atlântico Sul, apto 1802");
  await form.getByLabel("Улица и дом").fill("Rua 1500, 320");
  const point = form.getByLabel("Точка на карте");
  await point.fill("https://maps.app.goo.gl/AbCdEf123");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form).toContainText("В этой ссылке нет точки");
  await expect(point).toHaveAttribute("aria-invalid", "true");
  await shoot("invalid");
  await point.fill("-26.9912, -48.6343");
  await expect(form.getByRole("link", { name: "Проверить точку в Google Maps" })).toHaveAttribute(
    "href",
    /query=-26\.9912%2C-48\.6343$/,
  );
  await form.getByText("частный дом").click();
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form).toBeHidden();
  await expect(panel.getByTestId("client-address")).toHaveText(
    "Ed. Atlântico Sul, apto 1802 · Rua 1500, 320",
  );
  await expect(panel).toContainText("частный дом");
  await panel.getByTestId("client-address").scrollIntoViewIfNeeded();
  await shoot("panel");

  // Another street is another point; it can be kept with one tap.
  await panel.getByTestId("change-place").click();
  await expect(point).toHaveValue("-26.9912, -48.6343");
  await form.getByLabel("Улица и дом").fill("Rua 1500, 322");
  await expect(point).toHaveValue("");
  await form.getByRole("button", { name: "Вернуть точку" }).click();
  await expect(point).toHaveValue("-26.9912, -48.6343");
  expect(errors).toEqual([]);
});

test.describe("phone pipeline", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) >= 768, "phone layout only");

  test("column selector and full-screen client sheet with Pix", async ({ page }) => {
    await openOrders(page);
    await page.getByRole("button", { name: "Смета отправлена 2" }).click();
    await page.getByRole("button", { name: "Ana Ribeiro, заказ #0142" }).click();
    const sheet = page.getByRole("dialog", { name: "Клиент" });
    await expect(sheet).toContainText("Ed. Atlântico Sul, apto 1802");
    await sheet.getByRole("button", { name: "Pix-счёт" }).click();
    await expect(page.getByRole("dialog", { name: "Pix-счёт · заказ #0142" })).toContainText("R$ 1.180,00");
  });

  // Sliding in while the page loads could freeze the tab in Chrome, so an order opened by a link
  // appears at once; a tap still slides the sheet in.
  test("an order opened by a link appears without the slide-in, a tap keeps it", async ({ page }) => {
    await page.goto("/orders?order=0142");
    const sheet = page.getByRole("dialog", { name: "Клиент" });
    await expect(sheet).toContainText("Ana Ribeiro");
    await expect(sheet).toHaveCSS("animation-name", "none");
    await expect(page.locator("[data-slot=sheet-overlay]")).toHaveCSS("animation-name", "none");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);

    await page.getByRole("button", { name: "Смета отправлена 2" }).click();
    await page.getByRole("button", { name: "Ana Ribeiro, заказ #0142" }).click();
    await expect(sheet).toHaveCSS("animation-name", "enter");
    await expect(page.locator("[data-slot=sheet-overlay]")).toHaveCSS("animation-name", "enter");
  });
});

test("the manager does not see the margin", async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 1024, "margin sits in the desktop side panel");
  await page.goto("/goals");
  await page.evaluate(() => window.localStorage.setItem("cp:demo-role", "manager"));
  await openOrders(page);
  await expect(page.getByTestId("client-aside")).toContainText("Ana Ribeiro");
  await expect(page.getByTestId("order-margin")).toHaveCount(0);
  // Only the owner records money received outside Pix.
  await page.getByTestId("order-card-0145").getByRole("button").first().click();
  await expect(page.getByTestId("client-aside")).toContainText("Juliana");
  await expect(page.getByTestId("record-payment")).toHaveCount(0);
});

test("?state=empty shows the empty pipeline", async ({ page }) => {
  await page.goto("/orders?state=empty");
  await expect(page.getByText("Пока нет заявок.")).toBeVisible();
});

test("the city tab filters the pipeline and is kept across sections", async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 1024, "desktop pipeline shows every column");
  await openOrders(page);
  await page.getByRole("button", { name: "Блуменау", exact: true }).click();
  await expect(page.getByTestId("order-card-0150")).toBeVisible();
  await expect(page.getByTestId("order-card-0142")).toHaveCount(0);
  await expect(page.getByTestId("client-aside")).toHaveCount(0);
  await page.goto("/goals");
  await expect(page.getByRole("button", { name: "Блуменау", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await openOrders(page);
  await expect(page.getByTestId("order-card-0142")).toHaveCount(0);
  await page.getByRole("button", { name: "Все города" }).click();
  await expect(page.getByTestId("order-card-0142")).toBeVisible();
});

test.describe("A-19 new lead (S-09)", () => {
  test("pasted wa.me text fills the code, a known phone shows the dedupe hint, saving adds the card", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await openOrders(page);
    await page.getByRole("button", { name: "+ Новая заявка" }).click();
    const sheet = page.getByRole("dialog", { name: "Новая заявка" });
    await sheet
      .getByLabel("Текст из WhatsApp или ссылка wa.me")
      .fill("Olá! Quero instalar um trilho no cortineiro (IG03)");
    await expect(sheet.getByText("Код кампании найден: IG03")).toBeVisible();
    await expect(sheet.getByLabel("Код кампании", { exact: true })).toHaveValue("IG03");
    await expect(sheet.getByLabel("Источник")).toHaveValue("ig_ads");

    await sheet.getByLabel("Телефон").fill("(47) 98877-2218");
    await expect(sheet.getByTestId("dedupe-hint")).toContainText("Клиент уже есть: Ana Ribeiro");
    await sheet.getByLabel("Телефон").fill("(47) 99123-4567");
    await expect(sheet.getByTestId("dedupe-hint")).toHaveCount(0);

    await sheet.getByLabel("Имя").fill("Bianca");
    await sheet.getByLabel("Задача").fill("Карниз в спальню");
    await sheet.getByLabel("Согласие на рассылки").check();
    await page.screenshot({ path: test.info().outputPath("a19-new-lead.png") });
    await sheet.getByRole("button", { name: "Сохранить заявку" }).click();

    await expect(sheet).toHaveCount(0);
    const card = page.getByTestId("order-card-0153");
    await expect(card).toContainText("Bianca");
    await expect(card).toContainText("IG реклама · IG03");
    expect(errors).toEqual([]);
  });

  test("required fields stop saving", async ({ page }) => {
    await openOrders(page);
    await page.getByRole("button", { name: "+ Новая заявка" }).click();
    const sheet = page.getByRole("dialog", { name: "Новая заявка" });
    await sheet.getByRole("button", { name: "Сохранить заявку" }).click();
    await expect(sheet.getByText("Укажите имя")).toBeVisible();
    await expect(sheet.getByText("Опишите задачу")).toBeVisible();
    await expect(sheet.getByLabel("Телефон")).toHaveAttribute("aria-invalid", "true");
    // The campaign code follows the same rule as on the server (B-13b).
    await sheet.getByLabel("Код кампании", { exact: true }).fill("IG-03");
    await sheet.getByRole("button", { name: "Сохранить заявку" }).click();
    await expect(sheet.getByText("Код кампании: 2–12 латинских букв или цифр, например IG03")).toBeVisible();
  });

  test("/orders/new opens the sheet and closing it returns to /orders", async ({ page }) => {
    await page.goto("/orders/new");
    const sheet = page.getByRole("dialog", { name: "Новая заявка" });
    await expect(sheet).toBeVisible();
    // Open on arrival: no slide-in (see the order link above).
    await expect(sheet).toHaveCSS("animation-name", "none");
    await sheet.getByRole("button", { name: "Отмена" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(/\/orders$/);
    await expect(page.getByTestId("orders-screen")).toBeVisible();
    await page.getByRole("button", { name: "+ Новая заявка" }).click();
    await expect(sheet).toHaveCSS("animation-name", "enter");
  });
});

test.describe("A-19 to follow up today (S-08)", () => {
  test("«Открыть WhatsApp» marks Carlos's reminder as sent", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/orders?tab=follow-ups");
    const item = page.getByTestId("follow-up-fu-0143-72");
    await expect(item).toContainText("Carlos · #0143");
    await expect(item).toContainText("Olá, Carlos!");
    await expect(page.getByTestId("follow-up-fu-0142-24")).toContainText("Ana Ribeiro");
    await page.screenshot({ path: test.info().outputPath("a19-follow-ups.png"), fullPage: true });
    await item.getByRole("button", { name: "Открыть WhatsApp" }).click();
    await expect(item).toHaveAttribute("data-status", "sent_marked");
    await expect(item).toContainText("отправлено");
    await expect(page.getByTestId("follow-ups-done")).toContainText("На сегодня всё дожато");
    expect(errors).toEqual([]);
  });

  test("«Клиент ответил» cancels the order's reminders", async ({ page }) => {
    await page.goto("/orders?tab=follow-ups");
    const item = page.getByTestId("follow-up-fu-0143-72");
    await item.getByRole("button", { name: "Клиент ответил" }).click();
    await expect(item).toHaveAttribute("data-status", "cancelled");
    await expect(page.getByTestId("follow-up-fu-0142-24")).toBeVisible();
  });

  test("Portuguese shows the queue without raw keys", async ({ page, context }) => {
    await context.addCookies([{ name: "NEXT_LOCALE", value: "pt-BR", url: "http://localhost:3100" }]);
    await page.goto("/orders?tab=follow-ups");
    await expect(page.getByTestId("follow-up-fu-0143-72")).toContainText("Abrir WhatsApp");
    await expect(page.locator("body")).not.toContainText("orders.");
  });
});
