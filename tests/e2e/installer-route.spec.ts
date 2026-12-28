import { expect, MAP_TILES, test, type Page } from "./fixtures";

/**
 * MAP-2: the installer's day on the map. The fixture answers for the map
 * service, so these tests see our pins, list and navigator links only.
 */
test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => window.localStorage.setItem("cp:demo-role", "installer"));
});

const shoot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results/screens/map2-${name}-${page.viewportSize()?.width ?? 0}.png` });

test("shows the route of the chosen day and hands it to the navigator", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/m");
  await page.getByTestId("route-link").click();
  await expect(page).toHaveURL(/\/m\/mapa$/);

  // Today opens first: three visits, three pins, one link with two stops on the way.
  const stops = page.getByTestId("route-stop");
  await expect(stops).toHaveCount(3);
  await expect(stops.first()).toContainText("09:00 · Beatriz");
  await expect(stops.first()).toContainText("Ed. Mar Azul, apto 1204");
  await expect(page.getByTestId("visit-map")).toHaveAttribute("data-map", "ready");
  const pins = page.getByTestId("map-pin");
  await expect(pins).toHaveCount(3);
  await expect(pins.nth(1)).toHaveAccessibleName("2. 14:00, Cláudia, Pioneiros");
  const navigate = page.getByTestId("route-navigate");
  await expect(navigate).toHaveCount(1);
  await expect(navigate).toHaveText("Открыть маршрут в навигаторе");
  const link = new URL((await navigate.getAttribute("href"))!);
  expect(link.origin + link.pathname).toBe("https://www.google.com/maps/dir/");
  expect(link.searchParams.get("waypoints")).toBe("-26.9912,-48.6349|-26.9746,-48.6371");
  expect(link.searchParams.get("destination")).toBe("-26.9718,-48.6489");
  // Nothing about the client goes to the navigator.
  expect(decodeURIComponent(link.href)).not.toMatch(/Beatriz|1204|Mar Azul/);
  await shoot(page, "today");

  // A tap on a pin marks the visit in the list.
  await pins.nth(1).click();
  await expect(stops.nth(1).getByRole("button")).toHaveAttribute("aria-pressed", "true");

  // Thursday: the second visit has no point, so the navigator gets its street and the map one pin.
  await page.getByTestId("route-day").filter({ hasText: "10/12" }).click();
  await expect(stops).toHaveCount(2);
  await expect(pins).toHaveCount(1);
  await expect(stops.nth(1)).toContainText("На карте не отмечен");
  const thursday = new URL((await navigate.getAttribute("href"))!);
  expect(thursday.searchParams.get("destination")).toBe("Rua Hermann Huscher, 820, Velha, Blumenau, SC");

  await page.getByTestId("route-day").filter({ hasText: "13/12" }).click();
  await expect(page.getByTestId("route-empty")).toBeVisible();
  await expect(page.getByTestId("visit-map")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a finished visit leaves the navigator's route", async ({ page }) => {
  await page.goto("/m");
  const job = page.getByTestId("current-job");
  await job.getByRole("button", { name: "Начать работу" }).click();
  await expect(job).toHaveAttribute("data-status", "running");
  await page.getByTestId("route-link").click();
  await expect(page.getByTestId("route-stop").first()).toHaveAttribute("data-state", "running");
  const href = await page.getByTestId("route-navigate").getAttribute("href");
  expect(new URL(href!).searchParams.get("waypoints")).toBe("-26.9746,-48.6371");
});

test("without the map service the list and the navigator still work", async ({ page }) => {
  await page.route(MAP_TILES, (route) => route.abort());
  await page.goto("/m/mapa");
  await expect(page.getByTestId("visit-map")).toHaveAttribute("data-map", "failed");
  await expect(page.getByText("Карта не загрузилась")).toBeVisible();
  await expect(page.getByTestId("route-stop")).toHaveCount(3);
  await expect(page.getByTestId("route-navigate")).toBeVisible();
  await shoot(page, "no-map");
  // Back online: one tap brings the map.
  await page.unroute(MAP_TILES);
  await page.getByRole("button", { name: "Загрузить карту ещё раз" }).click();
  await expect(page.getByTestId("map-pin")).toHaveCount(3);
});
