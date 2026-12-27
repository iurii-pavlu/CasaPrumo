import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.AUTH_E2E_PORT ?? 3101);
/**
 * The same build again, reading PostgreSQL (`CP_DATA_SOURCE=db`): the installer's real jobs (B-21a),
 * the quote sent by WhatsApp (B-17b; also needs S3_* for the PDF), the Vercel test deployment's notice.
 */
export const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);

/**
 * The real sign-in end to end (B-08): needs PostgreSQL with migrations and the
 * demo seed, APP_DATABASE_URL and BETTER_AUTH_SECRET in the environment (or in
 * .env). `npm run test:e2e:auth`. Each width signs in as its own person from
 * its own client address, so the two runs never share a rate-limit window or
 * a password.
 */
export default defineConfig({
  testDir: "tests/e2e-auth",
  globalSetup: "./tests/e2e-auth/global-setup.ts",
  fullyParallel: false,
  // One at a time: a password reset in sign-in.spec.ts signs the person out everywhere (B-10).
  workers: 1,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "off" },
  projects: [
    {
      name: "mobile-390",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        extraHTTPHeaders: { "x-forwarded-for": "203.0.113.10" },
      },
      metadata: { email: "mestre@casaprumo.example", home: "/m" },
    },
    {
      name: "desktop-1440",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        extraHTTPHeaders: { "x-forwarded-for": "203.0.113.20" },
      },
      metadata: { email: "iurii@casaprumo.example", home: "/goals" },
    },
  ],
  // Started one after the other: the second server reuses the first one's build.
  webServer: [
    {
      command: `npm run build && npm run start -- --port ${PORT}`,
      url: `http://localhost:${PORT}/login`,
      reuseExistingServer: !process.env.CI,
      env: {
        APP_BASE_URL: `http://localhost:${PORT}`,
        MAIL_MOCK_DIR: "test-results/mail-outbox",
        CP_AUTH_MODE: "real",
      },
      timeout: 240_000,
    },
    {
      command: `npm run start -- --port ${DB_PORT}`,
      url: `http://localhost:${DB_PORT}/login`,
      reuseExistingServer: !process.env.CI,
      env: {
        APP_BASE_URL: `http://localhost:${DB_PORT}`,
        MAIL_MOCK_DIR: "test-results/mail-outbox",
        CP_AUTH_MODE: "real",
        CP_DATA_SOURCE: "db",
        // The Instagram bot's webhook (C-09, bot-webhook.spec.ts).
        MANYCHAT_WEBHOOK_SECRET: "e2e-manychat-secret-0123456789abcdef",
        // As Vercel sets it on the test deployment (docs/VERCEL_TEST.md): Settings shows its notice.
        VERCEL: "1",
      },
      timeout: 60_000,
    },
  ],
});
