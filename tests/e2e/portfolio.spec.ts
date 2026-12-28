import { expect, test, type Page } from "./fixtures";

/** C-03: Marketing → «Портфолио» (S-16) and the client's answer in the order drawer, on the demo set. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/c03-${name}-${width}.png`, fullPage: true });
}

test("Marketing opens the portfolio: consenting works, the count for the goal, downloads for the owner", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.goto("/marketing");
  await page.getByTestId("open-portfolio").click();
  await expect(page).toHaveURL(/\/marketing\/portfolio$/);
  await expect(page.getByRole("heading", { name: "Портфолио", level: 1 })).toBeVisible();

  const works = page.getByTestId("portfolio-work");
  await expect(works).toHaveCount(3);
  await expect(page.getByTestId("portfolio-kr")).toHaveText("2");
  await expect(page.getByTestId("portfolio-without-consent")).toHaveText("4");
  await expect(works.first()).toContainText("ТВ и полка");
  // «Без имени и адреса»: the client of #0131 is not named here.
  // The marketing screen stays in the page, hidden, after the click, so only visible text counts.
  await expect(page.getByText("Fernanda").filter({ visible: true })).toHaveCount(0);
  await shoot(page, "portfolio");

  await works.first().getByRole("button", { name: "Скачать фото 1, заказ #0131" }).click();
  await expect(page.getByText("В прототипе настоящих фото нет")).toBeVisible();

  // Nothing sticks out sideways on a phone.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test("a manager sees the portfolio and has no download", async ({ page }) => {
  await page.goto("/marketing/portfolio");
  await page.evaluate(() => window.localStorage.setItem("cp:demo-role", "manager"));
  await page.reload();
  await expect(page.getByTestId("portfolio-work")).toHaveCount(3);
  await expect(page.getByRole("button", { name: /^Скачать фото/ })).toHaveCount(0);
});

test("the order shows the client's answer, and «Изменить» asks what and how", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/orders?order=0131");
  const field = page.getByTestId("order-photo-consent");
  await expect(field).toHaveAttribute("data-answer", "anonymous");
  await expect(field).toContainText("05/12/2026, у клиента, с телефона мастера");
  await field.getByRole("button", { name: "Изменить" }).click();
  const save = field.getByRole("button", { name: "Сохранить" });
  await expect(save).toBeDisabled();
  await field.getByLabel("Нет", { exact: true }).check();
  await expect(save).toBeDisabled();
  await field.getByLabel("Как ответил").selectOption("phone");
  await expect(save).toBeEnabled();

  // A taller window (a rotated phone, a resized browser) keeps the unsaved answer.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: size.height * 2 });
  await expect(save).toBeEnabled();
  await page.setViewportSize(size);

  // The window as the person sees it: a full-page picture of the desktop board is slow to paint.
  await save.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/screens/c03-order-answer-${size.width}.png` });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText("В прототипе ответ не сохраняется")).toBeVisible();

  await page.goto("/orders?order=0142");
  await expect(page.getByTestId("order-photo-consent")).toHaveAttribute("data-answer", "none");
  await expect(page.getByTestId("order-photo-consent")).toContainText("Клиента ещё не спрашивали");
  expect(errors).toEqual([]);
});
