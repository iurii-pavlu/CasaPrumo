import { expect, test } from "@playwright/test";

test("home renders in Russian and remembers the switch to Portuguese", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Casa Prumo" })).toBeVisible();
  await expect(page.getByTestId("home-subtitle")).toContainText("Прототип");

  await page.getByRole("button", { name: "PT", exact: true }).click();
  await expect(page.getByTestId("home-subtitle")).toContainText("Protótipo");
  await page.reload();
  await expect(page.getByTestId("home-subtitle")).toContainText("Protótipo");
  await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
  expect(errors).toEqual([]);
});
