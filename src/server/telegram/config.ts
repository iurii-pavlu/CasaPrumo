/**
 * Which bot runs (B-30). In order:
 * 1. the token saved in Settings → Telegram (`telegram_bot`, encrypted with
 *    SECRETS_MASTER_KEY) — the owner's normal way;
 * 2. `TELEGRAM_BOT_TOKEN` from the environment — B-31, the bot on the
 *    owner's PC before the Settings screen is wired;
 * 3. otherwise the mock: nothing is sent, every message is logged.
 * A malformed `TELEGRAM_BOT_TOKEN` stops start-up (CONFIG_INVALID) instead
 * of silently falling back to the mock.
 */
import { eq } from "drizzle-orm";
import { telegramBot } from "@/db/schema";
import { decryptSecret, readMasterKey } from "@/server/secrets";
import { TelegramError } from "./errors";
import { TELEGRAM_TOKEN_PATTERN } from "./format";
import { GrammyTelegramAdapter, type GrammyAdapterOptions } from "./grammy-adapter";
import { TelegramMockAdapter, type TelegramMockOptions } from "./mock-adapter";
import type { TelegramClient, TelegramDb, TelegramTokenSource } from "./types";

export const TELEGRAM_TOKEN_VAR = "TELEGRAM_BOT_TOKEN";
/** Associated data of the encrypted token (src/server/secrets). */
export const TOKEN_PURPOSE = "telegram_bot.token";

type Env = Record<string, string | undefined>;

/** The environment token, or null; never echoes the value in an error. */
export function readTelegramEnv(env: Env = process.env): { token: string | null } {
  const token = (env[TELEGRAM_TOKEN_VAR] ?? "").trim();
  if (!token) return { token: null };
  if (!TELEGRAM_TOKEN_PATTERN.test(token))
    throw new TelegramError("CONFIG_INVALID", `${TELEGRAM_TOKEN_VAR} is not a bot token from @BotFather`);
  return { token };
}

export interface ResolveTelegramOptions {
  env?: Env;
  grammy?: GrammyAdapterOptions;
  mock?: TelegramMockOptions;
}

export interface ResolvedTelegramClient {
  client: TelegramClient;
  source: TelegramTokenSource;
}

/** The client the app and the worker use, from the saved token, the environment or the mock. */
export async function resolveTelegramClient(
  db: TelegramDb,
  options: ResolveTelegramOptions = {},
): Promise<ResolvedTelegramClient> {
  const env = options.env ?? process.env;
  const [saved] = await db
    .select({ tokenEnc: telegramBot.tokenEnc })
    .from(telegramBot)
    .where(eq(telegramBot.singleton, true));
  if (saved) {
    const token = decryptSecret(saved.tokenEnc, TOKEN_PURPOSE, readMasterKey(env));
    return { client: new GrammyTelegramAdapter(token, options.grammy), source: "settings" };
  }
  const { token } = readTelegramEnv(env);
  if (token) return { client: new GrammyTelegramAdapter(token, options.grammy), source: "env" };
  return { client: new TelegramMockAdapter(options.mock), source: "mock" };
}
