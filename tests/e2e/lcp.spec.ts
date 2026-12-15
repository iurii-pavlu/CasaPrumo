import { expect, test, type Browser, type CDPSession } from "@playwright/test";

/**
 * A-37: load speed of the two screens used most on a phone, Hoje (installer, /m)
 * and Orders (/orders). Stands in for Lighthouse mobile (owner's decision of 15/12):
 * no new dependency, checks Largest Contentful Paint (LCP) only.
 *
 * Throttling matches Lighthouse mobile with DevTools throttling ("Slow 4G"):
 * 150 ms RTT × 3.75 = 562.5 ms latency, 1.6 Mbps × 0.9 down, 750 kbps × 0.9 up, CPU 4× slower.
 * Every run is a cold load: new browser context, cache disabled.
 * Budget: median of three runs under 2.5 s ("good" LCP, web.dev).
 */
const BUDGET_MS = 2500;
const RUNS = 3;

const NETWORK = {
  latency: 150 * 3.75,
  downloadThroughput: (1.6 * 1024 * 0.9 * 1024) / 8,
  uploadThroughput: (750 * 0.9 * 1024) / 8,
};
const CPU_SLOWDOWN = 4;

const SCREENS = [
  { name: "Hoje", path: "/m", ready: "current-job" },
  { name: "Orders", path: "/orders", ready: "orders-screen" },
] as const;

type Run = { lcp: number; ttfb: number; element: string };

declare global {
  interface Window {
    __lcp?: { time: number; element: string };
  }
}

/** Network.emulateNetworkConditions is deprecated in newer Chrome; fall back to the per-rule form. */
async function throttleNetwork(cdp: CDPSession) {
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  try {
    await cdp.send("Network.emulateNetworkConditions", { offline: false, ...NETWORK });
  } catch {
    await cdp.send("Network.emulateNetworkConditionsByRule", {
      matchedNetworkConditions: [{ urlPattern: "", ...NETWORK }],
    });
  }
}

async function measure(browser: Browser, path: string, ready: string): Promise<Run> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as (PerformanceEntry & { element?: Element | null })[]) {
          const el = entry.element;
          const label = el
            ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""} "${(el.textContent ?? "").trim().slice(0, 40)}"`
            : "";
          window.__lcp = { time: entry.startTime, element: label };
        }
      }).observe({ type: "largest-contentful-paint", buffered: true });
    });

    const cdp = await context.newCDPSession(page);
    await throttleNetwork(cdp);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });

    await page.goto(path, { waitUntil: "load" });
    await expect(page.getByTestId(ready)).toBeVisible({ timeout: 30_000 });
    // LCP can still move after load (late fonts, hydration); give it a moment before reading.
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1000);

    const lcp = await page.evaluate(() => window.__lcp);
    const ttfb = await page.evaluate(
      () => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).responseStart,
    );
    expect(lcp, "the browser reported no LCP entry").toBeTruthy();
    return { lcp: Math.round(lcp!.time), ttfb: Math.round(ttfb), element: lcp!.element };
  } finally {
    await context.close();
  }
}

test.describe("load speed on a throttled phone (LCP)", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "throttling uses Chrome DevTools Protocol");
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 500, "phone check, runs once at 390 px");
  test.describe.configure({ mode: "serial" });

  for (const screen of SCREENS) {
    test(`${screen.name} (${screen.path}): LCP under ${BUDGET_MS / 1000} s on 4G with CPU ${CPU_SLOWDOWN}×`, async ({
      browser,
      page,
    }, testInfo) => {
      test.setTimeout(180_000);
      // Warm the server (first render of a route), not the browser: every measured run starts with an empty cache.
      await page.goto(screen.path);
      await expect(page.getByTestId(screen.ready)).toBeVisible();

      const runs: Run[] = [];
      for (let i = 0; i < RUNS; i++) runs.push(await measure(browser, screen.path, screen.ready));

      const sorted = runs.map((r) => r.lcp).sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      const summary = `${screen.name}: LCP median ${median} ms (runs ${runs.map((r) => r.lcp).join(", ")} ms; TTFB ${runs.map((r) => r.ttfb).join(", ")} ms; element ${runs[0].element})`;
      console.log(summary);
      testInfo.annotations.push({ type: "LCP", description: summary });
      await testInfo.attach(`lcp-${screen.name.toLowerCase()}.json`, {
        body: JSON.stringify(
          { budgetMs: BUDGET_MS, medianMs: median, runs, network: NETWORK, cpu: CPU_SLOWDOWN },
          null,
          2,
        ),
        contentType: "application/json",
      });

      // Guard: if throttling silently did not apply, the time to first byte would be a few ms, not ≥ one RTT.
      for (const r of runs)
        expect(r.ttfb, "network throttling did not apply").toBeGreaterThan(NETWORK.latency * 0.9);
      expect(median, summary).toBeLessThan(BUDGET_MS);
    });
  }
});
