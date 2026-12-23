import { defineConfig, devices } from "@playwright/test";

/**
 * B-46: the install rehearsal signs in to the panel it just installed, as RUNBOOK_INSTALL.md
 * step 24 says, through Caddy at INSTALL_URL (https://localhost in CI, Caddy's own certificate).
 * No web server is started here: the panel is the production stack. `INSTALL_EMAIL` and
 * `INSTALL_PASSWORD` are the owner made in step 23.
 */
export default defineConfig({
  testDir: "tests/e2e-install",
  workers: 1,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: process.env.INSTALL_URL ?? "https://localhost",
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop-1440", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
  ],
});
