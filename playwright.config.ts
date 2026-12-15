import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.PORT ?? 3100);

/**
 * Smoke tests at the two widths every UI task is checked at (CLAUDE.md):
 * 390 px (phone) and 1440 px (desktop). Builds and starts the app once.
 */
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "off" },
  projects: [
    {
      name: "mobile-390",
      use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, hasTouch: true },
    },
    { name: "desktop-1440", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: `npm run build && npm run start -- --port ${PORT}`,
    url: `http://localhost:${PORT}/goals`,
    reuseExistingServer: !process.env.CI,
    // CP_AUTH_MODE: the demo, even on a PC whose .env has the database (B-08); CP_DATA_SOURCE:
    // the demo data, since the demo is refused over real data (B-10).
    env: { CP_DEV_PAGES: "1", CP_AUTH_MODE: "demo", CP_DATA_SOURCE: "demo" },
    timeout: 240_000,
  },
});
