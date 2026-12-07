import { expect, test } from "@playwright/test";

test.describe("shared blocks (dev page)", () => {
  test("renders every block and sorts the table", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/dev/blocks");
    await expect(page.getByTestId("kpi-strip")).toBeVisible();
    await expect(page.locator('[data-slot="event-card"]')).toHaveCount(5);

    const firstCell = page.locator('[data-slot="data-table"] tbody tr').first().locator("td").first();
    await expect(firstCell).toHaveText("Instagram Ads");
    await page.getByRole("button", { name: "Сортировать по столбцу «Лиды»" }).click();
    await expect(firstCell).toHaveText("Indicação");
    await expect(page.locator("[data-below-min-n]")).toHaveCount(2);
    expect(errors).toEqual([]);
  });

  for (const state of ["loading", "empty", "error"] as const) {
    test(`?state=${state} forces the ${state} state`, async ({ page }) => {
      await page.goto(`/dev/blocks?state=${state}`);
      await expect(page.locator(`[data-state="${state}"]`)).toBeVisible();
    });
  }

  test("error state recovers after Retry", async ({ page }) => {
    await page.goto("/dev/blocks?state=error");
    await page.getByRole("button", { name: "Повторить" }).click();
    await expect(page.getByTestId("kpi-strip")).toBeVisible();
  });
});
