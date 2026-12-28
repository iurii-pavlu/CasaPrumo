import { existsSync, readFileSync } from "node:fs";
import { Client } from "pg";
import { expect, test } from "../e2e/fixtures";

/**
 * C-09 over HTTP: the Instagram bot's webhook is open without a session, but
 * only to the shared secret; a recorded payload is saved once. What the test
 * writes is removed afterwards, so other specs count the same funnel.
 */

/** The second server's own secret (playwright.auth.config.ts). */
const SECRET = "e2e-manychat-secret-0123456789abcdef";
const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const CONTACT = "e2e-1000000009";
const WEBHOOK = `http://localhost:${DB_PORT}/api/webhooks/manychat`;

async function withOwnerDb<T>(run: (db: Client) => Promise<T>): Promise<T> {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    return await run(db);
  } finally {
    await db.end();
  }
}

const clean = () =>
  withOwnerDb(async (db) => {
    const ids = "select id from bot_conversations where manychat_contact_id = $1";
    await db.query(
      `delete from metric_events where idempotency_key in (select 'bot:' || id || ':dialog_started' from (${ids}) c)`,
      [CONTACT],
    );
    await db.query(`delete from bot_step_events where conversation_id in (${ids})`, [CONTACT]);
    await db.query("delete from bot_conversations where manychat_contact_id = $1", [CONTACT]);
  });

test.beforeEach(clean);
test.afterEach(clean);

test("the bot's webhook takes a step with the secret, once, and refuses everything else", async ({
  request,
}) => {
  const payload = {
    ...(JSON.parse(readFileSync("src/server/bot/fixtures/01-started.json", "utf8")) as object),
    contact_id: CONTACT,
  };
  const post = (data: unknown, authorization?: string) =>
    request.post(WEBHOOK, { data, headers: authorization ? { authorization } : {} });

  expect((await post(payload)).status()).toBe(401);
  expect((await post(payload, "Bearer wrong")).status()).toBe(401);
  expect((await post({ event: "paid" }, `Bearer ${SECRET}`)).status()).toBe(400);

  const first = await post(payload, `Bearer ${SECRET}`);
  expect([first.status(), await first.json()]).toEqual([200, { code: "OK" }]);
  const again = await post(payload, `Bearer ${SECRET}`);
  expect([again.status(), await again.json()]).toEqual([200, { code: "REPEAT" }]);

  const saved = await withOwnerDb((db) =>
    db.query("select last_step from bot_conversations where manychat_contact_id = $1", [CONTACT]),
  );
  expect(saved.rows).toEqual([{ last_step: "greeting" }]);
});
