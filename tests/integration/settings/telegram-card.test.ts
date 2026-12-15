import { randomBytes } from "node:crypto";
import { sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { telegramRecipients, users } from "@/db/schema";
import { withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import { loadTelegramCard, telegramSource } from "@/server/settings";
import { saveBotToken, TelegramError } from "@/server/telegram";
import { FAKE_BOT_TOKEN } from "@/server/telegram/testing";
import { databaseUrl } from "../db/helpers";

// B-06c on a real PostgreSQL: the Telegram card of Settings → «ИИ и уведомления»
// reads the B-30 tables for the owner — who gets notifications, who is linked,
// the saved token as its last four characters only.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const ctx: AuditContext = { actorType: "user", actorId: null, actorRole: "owner", channel: "web" };

/** Runs `fn` on empty tables inside a transaction that is always rolled back. */
async function emptied(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

async function person(
  tx: DbExecutor,
  name: string,
  role: "owner" | "installer" | "accountant",
  status = "active",
) {
  const [row] = await tx
    .insert(users)
    .values({
      name,
      email: `${name.toLowerCase()}.${randomBytes(3).toString("hex")}@test.example`,
      role,
      status: status as "active",
    })
    .returning({ id: users.id });
  return row.id;
}

describe("Telegram card on the database", () => {
  it("lists the people who get notifications, who is linked and the token's last four only", () =>
    emptied(async (tx) => {
      const owner = await person(tx, "Zeca", "owner");
      const installer = await person(tx, "Ana", "installer");
      await person(tx, "Bia", "accountant");
      await person(tx, "Caio", "installer", "inactive");
      await tx.insert(telegramRecipients).values({ kind: "user", userId: installer, chatId: 1001 });

      const empty = await loadTelegramCard(tx, owner, "mock");
      expect(empty).toMatchObject({ source: "mock", tokenLast4: null, botUsername: null, status: null });
      expect(empty.rows).toEqual([
        { key: owner, kind: "person", name: "Zeca", isOwner: true, linked: false },
        { key: installer, kind: "person", name: "Ana", isOwner: false, linked: true },
        { key: "group", kind: "group", name: null, isOwner: false, linked: false },
      ]);

      await withAudit(tx, ctx, (inner, audit) =>
        saveBotToken(inner, audit, owner, { token: FAKE_BOT_TOKEN }, randomBytes(32)),
      );
      const saved = await loadTelegramCard(tx, owner, "settings");
      expect(saved).toMatchObject({
        source: "settings",
        tokenLast4: FAKE_BOT_TOKEN.slice(-4),
        status: "not_tested",
      });
      expect(JSON.stringify(saved)).not.toContain(FAKE_BOT_TOKEN);
      expect(JSON.stringify(saved)).not.toContain("1001");

      // The token was encrypted with another key: the page still names the source instead of failing.
      const before = process.env.SECRETS_MASTER_KEY;
      process.env.SECRETS_MASTER_KEY = randomBytes(32).toString("hex");
      try {
        await expect(telegramSource(tx)).resolves.toBe("settings");
      } finally {
        if (before === undefined) delete process.env.SECRETS_MASTER_KEY;
        else process.env.SECRETS_MASTER_KEY = before;
      }
    }));

  it("is the owner's only", () =>
    emptied(async (tx) => {
      const installer = await person(tx, "Ana", "installer");
      await expect(loadTelegramCard(tx, installer, "mock")).rejects.toBeInstanceOf(TelegramError);
    }));
});
