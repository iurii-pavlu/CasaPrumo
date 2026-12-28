import { test as base, type Page, type Response } from "@playwright/test";

export * from "@playwright/test";

/**
 * Screens render their content in the server HTML (A-37b), so it is visible before React has
 * hydrated and before buttons, links and keyboard shortcuts work. After every `goto` and `reload`
 * of an HTML page, wait for the mark that `HydrationMark` sets on `<html>` and for every part that
 * loads on demand (`lazyPart`) to hydrate too.
 */
function waitForHydrationAfterNavigation(page: Page) {
  const goto = page.goto.bind(page);
  const reload = page.reload.bind(page);
  const settle = async (response: Response | null) => {
    const type = response?.headers()["content-type"] ?? "";
    if (type.includes("text/html")) {
      await page.locator("html[data-hydrated]").waitFor({ state: "attached", timeout: 15_000 });
      // Parts that load on demand (lazyPart) hydrate later, once their own JS arrives.
      await page.waitForFunction(() => !document.querySelector('[data-lazy-hydrated="false"]'), null, {
        timeout: 15_000,
      });
    }
    return response;
  };
  page.goto = async (url, options) => settle(await goto(url, options));
  page.reload = async (options) => settle(await reload(options));
}

/** The map service of MAP-2: tests never ask it for anything (`route.fulfill` below). */
export const MAP_TILES = "https://tiles.openfreemap.org/**";

/** A map style with nothing on it: the pins and the line are ours. */
const EMPTY_STYLE = {
  version: 8,
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#e8edf1" } }],
};

export const test = base.extend({
  context: async ({ context }, provide) => {
    context.on("page", waitForHydrationAfterNavigation);
    await context.route(MAP_TILES, (route) =>
      route.fulfill({ json: EMPTY_STYLE, headers: { "access-control-allow-origin": "*" } }),
    );
    for (const page of context.pages()) waitForHydrationAfterNavigation(page);
    await provide(context);
  },
});
