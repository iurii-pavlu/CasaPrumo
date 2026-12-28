import { expect, MAP_TILES, test, type Page } from "./fixtures";

/** MAP-3: Jobs → «Карта» on the demo week. The fixture answers for the map service. */
const shoot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results/screens/map3-${name}-${page.viewportSize()?.width ?? 0}.png` });

test("shows the visits of a day by installer, on the map and in the list", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/jobs");
  await page.getByRole("tab", { name: "Карта" }).click();
  await expect(page).toHaveURL(/tab=map/);
  const stops = page.getByTestId("map-stop");
  const pins = page.getByTestId("map-pin");
  await expect(stops).toHaveCount(3);
  await expect(page.getByTestId("map-route")).toHaveCount(1);
  await expect(page.getByTestId("map-route")).toContainText("Мастер 1");
  await expect(stops.first()).toContainText("09:00 · Beatriz");
  await expect(stops.first()).toContainText("Оплачен");
  await expect(pins).toHaveCount(3);
  // Everything of today has started: nothing is left for the navigator.
  await expect(page.getByTestId("map-navigate")).toHaveCount(0);
  await shoot(page, "today");

  await page.getByTestId("map-day").filter({ hasText: "11/12" }).click();
  await expect(stops).toHaveCount(2);
  const link = new URL((await page.getByTestId("map-navigate").getAttribute("href"))!);
  expect(link.searchParams.get("waypoints")).toBe("-27.0049,-48.6262");
  expect(link.searchParams.get("destination")).toBe("-26.9889,-48.6357");
  await pins.nth(1).click();
  await expect(stops.nth(1).getByRole("button")).toHaveAttribute("aria-pressed", "true");
  await shoot(page, "friday");
  await stops
    .nth(1)
    .getByRole("link", { name: /Roberto/ })
    .click();
  await expect(page).toHaveURL(/\/jobs\/j-0146$/);
  expect(errors).toEqual([]);
});

test("works without the map service", async ({ page }) => {
  await page.route(MAP_TILES, (route) => route.abort());
  await page.goto("/jobs?tab=map");
  await expect(page.getByTestId("visit-map")).toHaveAttribute("data-map", "failed");
  await expect(page.getByTestId("map-stop")).toHaveCount(3);
  await page.getByTestId("map-day").filter({ hasText: "09/12" }).click();
  await expect(page.getByTestId("map-stop")).toHaveCount(2);
  await page.getByTestId("map-day").filter({ hasText: "13/12" }).click();
  await expect(page.getByTestId("map-empty")).toBeVisible();
});
