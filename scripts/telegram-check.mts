/**
 * Checks the real Telegram bot step by step (B-31), on Windows or Linux:
 *   npm run telegram:check                          token, Telegram, database, test message
 *   npm run telegram:check -- --link me@mail.com    also links that person's Telegram first
 *   npm run telegram:check -- --link me@mail.com --wait 300   waits up to 5 minutes for the tap
 *   npm run telegram:check -- --samples             also sends a sample of every notification
 * Reads TELEGRAM_BOT_TOKEN (and APP_DATABASE_URL) from the environment or .env. Prints PASS /
 * FAIL / SKIP per step with what to do; exits 1 if any step failed. Never prints the token.
 * The steps: src/server/telegram/check.ts. Instructions: docs/RUNBOOK_TELEGRAM.ru.md.
 */
import { existsSync } from "node:fs";
import { assertAppRole, createAppDb } from "@/server/db";
import { runTelegramCheck, type CheckStep } from "@/server/telegram/check";

if (existsSync(".env")) process.loadEnvFile(".env");

const USAGE =
  "Usage: npm run telegram:check [-- --link <e-mail>] [--wait <seconds>] [--samples]\n" +
  "Пример: npm run telegram:check -- --link iurii@example.com";

let linkEmail: string | null = null;
let waitSeconds = 180;
let samples = false;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--link" && args[i + 1]) linkEmail = args[++i];
  else if (arg === "--wait" && /^\d+$/.test(args[i + 1] ?? "")) waitSeconds = Number(args[++i]);
  else if (arg === "--samples") samples = true;
  else if (arg === "--help" || arg === "-h") {
    console.log(USAGE);
    process.exit(0);
  } else {
    console.error(`Unknown argument: ${arg}\n${USAGE}`);
    process.exit(1);
  }
}
if (waitSeconds < 10 || waitSeconds > 900) {
  console.error("--wait: from 10 to 900 seconds");
  process.exit(1);
}

const db = process.env.APP_DATABASE_URL ? createAppDb(undefined, 2) : null;
let dbError: string | null = db ? null : "APP_DATABASE_URL не задан в .env";
let reachable = db;
if (db) {
  try {
    await assertAppRole(db);
  } catch (error) {
    reachable = null;
    const message = error instanceof Error ? error.message : String(error);
    dbError = /ECONNREFUSED|connect|timeout/i.test(message)
      ? "PostgreSQL не отвечает"
      : message.slice(0, 200);
  }
}

const mark: Record<CheckStep["status"], string> = { PASS: "PASS", FAIL: "FAIL", SKIP: "SKIP" };
console.log("Проверка Telegram-бота Casa Prumo\n");
let n = 0;
const result = await runTelegramCheck({
  env: process.env,
  db: reachable,
  dbError,
  linkEmail,
  samples,
  waitMs: waitSeconds * 1000,
  report: (step) => {
    n += 1;
    console.log(`[${mark[step.status]}] ${n}. ${step.name}: ${step.detail}`);
  },
  info: (line) => console.log(line),
});

console.log(
  result.ok
    ? "\nИтог: PASS — бот работает. Запустите npm run worker, чтобы панель отправляла уведомления."
    : "\nИтог: FAIL — исправьте шаг с FAIL и запустите проверку снова.",
);
await db?.$client.end().catch(() => {});
process.exit(result.ok ? 0 : 1);
