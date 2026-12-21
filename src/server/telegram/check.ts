/**
 * `npm run telegram:check` (B-31): the owner's smoke test of the real bot on
 * his PC or the server. Step by step, each PASS / FAIL / SKIP with a plain
 * Russian explanation (the owner reads it):
 *   1. the token in `.env` (`TELEGRAM_BOT_TOKEN`) is there and well-formed;
 *   2. which token the panel uses (a token saved in Settings wins over `.env`);
 *   3. Telegram accepts it (`getMe`, the bot's @username);
 *   4. no webhook is set (it would block long polling);
 *   5. the database answers;
 *   6. at least one chat is linked — with `--link <e-mail>` the check makes a
 *      one-time link for that person, prints it, and waits until the person
 *      opens it and presses Start (it reads the update itself, or lets the
 *      running worker do it);
 *   7. the test message reaches every linked chat (journalled);
 *   8. with `--samples`, one sample of every notification the panel sends
 *      (new lead, Pix, Pix without order, backup, new device, journal), marked
 *      «[Образец]», reaches the owner's linked chats only (B-31b).
 * The token is never printed or logged: only `••••last4`.
 */
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { telegramRecipients, users } from "@/db/schema";
import { systemContext, withAudit } from "@/server/audit";
import { maskedSecret, secretLast4 } from "@/server/secrets";
import { readTelegramEnv, resolveTelegramClient, TELEGRAM_TOKEN_VAR } from "./config";
import { TelegramError } from "./errors";
import { GrammyTelegramAdapter, type GrammyAdapterOptions } from "./grammy-adapter";
import { newPollingState, pollTelegramOnce } from "./polling";
import { createTelegramLink, sendTestMessageFromConsole } from "./service";
import type { BotLocale } from "./texts";
import { notificationSamples } from "@/server/notifications/samples";
import type { TelegramClient, TelegramDb, TelegramTokenSource } from "./types";

export type CheckStatus = "PASS" | "FAIL" | "SKIP";

export interface CheckStep {
  name: string;
  status: CheckStatus;
  detail: string;
}

type Env = Record<string, string | undefined>;

export interface TelegramCheckOptions {
  env: Env;
  /** The app's database, or null when it could not be reached (`dbError` says why). */
  db: TelegramDb | null;
  dbError?: string | null;
  /** `--link <e-mail>`: make a link for this person and wait until it is opened. */
  linkEmail?: string | null;
  /** `--samples`: also send one sample of every notification to every linked chat (B-31b). */
  samples?: boolean;
  /** How long `--link` waits. Default 3 minutes. */
  waitMs?: number;
  /** Long-polling wait per try while `--link` waits. Default 10 s. */
  pollSeconds?: number;
  /** Each step as it finishes (the script prints it). */
  report?: (step: CheckStep) => void;
  /** Where the link is shown. */
  info?: (line: string) => void;
  grammy?: GrammyAdapterOptions;
  /** Tests: a ready client instead of the real adapter. */
  client?: TelegramClient;
  sleep?: (ms: number) => Promise<void>;
}

export interface TelegramCheckResult {
  ok: boolean;
  steps: CheckStep[];
}

const EMAIL = /^[^\s@]+@[^\s@]+$/;

/** What a Telegram error means for the owner. */
function explain(error: unknown): string {
  if (!(error instanceof TelegramError)) return `неожиданная ошибка (${(error as Error)?.name ?? "unknown"})`;
  return explainCode(error.code, error.message);
}

function explainCode(code: string | null, message = ""): string {
  switch (code) {
    case "UNAUTHORIZED":
      return "Telegram не принял токен: скопируйте его заново из @BotFather (команда /token)";
    case "NETWORK":
    case "TELEGRAM_UNAVAILABLE":
      return "Telegram не отвечает: проверьте интернет (или блокировку api.telegram.org) и повторите";
    case "RATE_LIMITED":
      return "Telegram просит подождать: повторите через минуту";
    case "CHAT_UNAVAILABLE":
      return "чат недоступен: человек заблокировал бота или удалил чат; привяжите его заново";
    case "POLLING_CONFLICT":
      return "обновления бота читает другая программа или установлен webhook";
    default:
      return message ? `${code}: ${message}` : String(code);
  }
}

export async function runTelegramCheck(options: TelegramCheckOptions): Promise<TelegramCheckResult> {
  const steps: CheckStep[] = [];
  const step = (name: string, status: CheckStatus, detail: string) => {
    const s = { name, status, detail };
    steps.push(s);
    options.report?.(s);
    return s;
  };
  const info = options.info ?? (() => {});
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const skipRest = (from: string[]) => {
    for (const name of from) step(name, "SKIP", "пропущено из-за ошибки выше");
  };
  const done = () => ({ ok: steps.every((s) => s.status !== "FAIL"), steps });
  const LATER = [
    "Связь с Telegram",
    "Webhook не мешает",
    "База данных",
    "Привязанный чат",
    "Тестовое сообщение",
  ];

  // 1. The token in .env.
  let envToken: string | null = null;
  try {
    envToken = readTelegramEnv(options.env).token;
  } catch {
    step(
      "Токен в .env",
      "FAIL",
      `${TELEGRAM_TOKEN_VAR} в .env не похож на токен от @BotFather (вид 123456789:AA…); скопируйте его целиком, без кавычек и пробелов`,
    );
    skipRest(["Какой токен использует панель", ...LATER]);
    return done();
  }
  if (envToken)
    step("Токен в .env", "PASS", `${TELEGRAM_TOKEN_VAR} задан (${maskedSecret(secretLast4(envToken))})`);
  else
    step(
      "Токен в .env",
      options.db ? "SKIP" : "FAIL",
      `${TELEGRAM_TOKEN_VAR} пуст${options.db ? "; проверю токен, сохранённый в Настройках" : ": впишите токен от @BotFather в .env"}`,
    );
  if (!envToken && !options.db) {
    skipRest(["Какой токен использует панель", ...LATER]);
    return done();
  }

  // 2. Which token the panel uses.
  let client: TelegramClient;
  let source: TelegramTokenSource;
  try {
    if (options.client) {
      client = options.client;
      source = envToken ? "env" : "settings";
    } else if (options.db) {
      ({ client, source } = await resolveTelegramClient(options.db, {
        env: options.env,
        grammy: options.grammy,
      }));
    } else {
      client = new GrammyTelegramAdapter(envToken!, options.grammy);
      source = "env";
    }
  } catch (error) {
    step(
      "Какой токен использует панель",
      "FAIL",
      `токен из Настроек не читается: ${(error as Error).message}`,
    );
    skipRest(LATER);
    return done();
  }
  if (source === "mock") {
    step(
      "Какой токен использует панель",
      "FAIL",
      `нет токена ни в .env, ни в Настройках: впишите ${TELEGRAM_TOKEN_VAR} в .env`,
    );
    skipRest(LATER);
    return done();
  }
  step(
    "Какой токен использует панель",
    "PASS",
    source === "settings"
      ? "токен, сохранённый в Настройках → Telegram (он важнее, чем .env)"
      : options.db
        ? `${TELEGRAM_TOKEN_VAR} из .env (в Настройках токен не сохранён)`
        : `${TELEGRAM_TOKEN_VAR} из .env (база недоступна, Настройки не проверены)`,
  );

  // 3. getMe.
  let botUsername: string;
  try {
    botUsername = (await client.getMe()).username;
    step("Связь с Telegram", "PASS", `бот @${botUsername} отвечает`);
  } catch (error) {
    step("Связь с Telegram", "FAIL", explain(error));
    skipRest(LATER.slice(1));
    return done();
  }

  // 4. Webhook.
  try {
    const webhook = await client.getWebhookInfo();
    if (webhook.url)
      step(
        "Webhook не мешает",
        "FAIL",
        "у бота установлен webhook, поэтому панель не получает сообщения. Откройте в браузере https://api.telegram.org/bot<ВАШ_ТОКЕН>/deleteWebhook (подставьте токен) и запустите проверку снова",
      );
    else step("Webhook не мешает", "PASS", "webhook не установлен, панель читает сообщения сама");
  } catch (error) {
    step("Webhook не мешает", "FAIL", explain(error));
  }

  // 5. Database.
  const db = options.db;
  if (!db) {
    step(
      "База данных",
      "FAIL",
      `база недоступна${options.dbError ? ` (${options.dbError})` : ""}: запустите npm run db:up, затем npm run db:migrate`,
    );
    skipRest(["Привязанный чат", "Тестовое сообщение"]);
    return done();
  }
  step("База данных", "PASS", "подключение есть");

  // 6. A linked chat.
  const linked = async () =>
    db
      .select({
        id: telegramRecipients.id,
        kind: telegramRecipients.kind,
        userId: telegramRecipients.userId,
        title: telegramRecipients.title,
        name: users.name,
        linkedAt: telegramRecipients.linkedAt,
      })
      .from(telegramRecipients)
      .leftJoin(users, eq(users.id, telegramRecipients.userId))
      .where(isNull(telegramRecipients.unlinkedAt))
      .orderBy(asc(telegramRecipients.linkedAt));

  const email = options.linkEmail?.trim() ?? "";
  if (email) {
    const outcome = await linkAndWait(db, client, botUsername, email, {
      waitMs: options.waitMs ?? 180_000,
      pollSeconds: options.pollSeconds ?? 10,
      info,
      sleep,
    });
    step("Привязанный чат", outcome.status, outcome.detail);
    if (outcome.status === "FAIL") {
      skipRest(["Тестовое сообщение"]);
      return done();
    }
  } else {
    const chats = await linked();
    if (chats.length === 0) {
      step(
        "Привязанный чат",
        "FAIL",
        "ни один чат не привязан. Запустите: npm run telegram:check -- --link <ваш e-mail в панели>, откройте ссылку на телефоне и нажмите «Запустить» (Start)",
      );
      skipRest(["Тестовое сообщение"]);
      return done();
    }
    step("Привязанный чат", "PASS", `привязано чатов: ${chats.length}`);
  }

  // 7. The test message.
  const chats = await linked();
  const label = (id: string) => {
    const chat = chats.find((c) => c.id === id);
    if (!chat) return "чат";
    return chat.kind === "group"
      ? `группа ${chat.title ?? ""}`.trim()
      : (chat.name ?? chat.title ?? "человек");
  };
  try {
    const results = await sendTestMessageFromConsole(db, client);
    const failed = results.filter((r) => !r.ok);
    const lines = results.map(
      (r) => `${label(r.recipientId)}: ${r.ok ? "доставлено" : explainCode(r.errorCode)}`,
    );
    step(
      "Тестовое сообщение",
      failed.length === 0 ? "PASS" : "FAIL",
      `${results.length - failed.length} из ${results.length} — ${lines.join("; ")}`,
    );
  } catch (error) {
    step("Тестовое сообщение", "FAIL", explain(error));
  }

  // 8. Samples of every notification (--samples).
  if (options.samples) {
    try {
      const sent = await sendSamples(db, client);
      if (sent.chats === 0)
        step(
          "Образцы уведомлений",
          "FAIL",
          "образцы идут только владельцу, а его Telegram не привязан: npm run telegram:check -- --link <e-mail владельца> --samples",
        );
      else
        step(
          "Образцы уведомлений",
          sent.failed === 0 ? "PASS" : "FAIL",
          `${sent.events} видов × ${sent.chats} чат(ов) владельца: доставлено ${sent.delivered} из ${sent.delivered + sent.failed}${sent.failed ? `; ${explainCode(sent.firstError)}` : ""}`,
        );
    } catch (error) {
      step("Образцы уведомлений", "FAIL", explain(error));
    }
  }
  return done();
}

/**
 * Sends `notificationSamples()` to every linked chat in its language (a group in Russian), one
 * message at a time 1,1 s apart per chat as the queue does, and journals one entry.
 */
async function sendSamples(db: TelegramDb, client: TelegramClient) {
  // The owner's chats only: the samples show events (Pix, backups, new device, the journal) that
  // only the owner gets, so an employee's chat or the team group never sees them.
  const chats = await db
    .select({ chatId: telegramRecipients.chatId, locale: users.locale })
    .from(telegramRecipients)
    .innerJoin(users, eq(users.id, telegramRecipients.userId))
    .where(and(isNull(telegramRecipients.unlinkedAt), eq(users.role, "owner"), eq(users.status, "active")));
  const samples = notificationSamples();
  let delivered = 0;
  let failed = 0;
  let firstError: string | null = null;
  for (const chat of chats) {
    for (const [i, sample] of samples.entries()) {
      if (i > 0 && client.provider !== "mock") await new Promise((r) => setTimeout(r, 1100));
      try {
        await client.sendMessage({
          chatId: chat.chatId,
          text: sample.text[(chat.locale as BotLocale) ?? "ru"],
        });
        delivered += 1;
      } catch (error) {
        if (!(error instanceof TelegramError)) throw error;
        failed += 1;
        firstError ??= error.code;
      }
    }
  }
  await withAudit(db, systemContext("system"), async (_tx, audit) => {
    audit.record({
      section: "settings",
      action: "test_message",
      entityType: "telegram_bot",
      entityId: "telegram_bot",
      summaryRu: `Образцы уведомлений Telegram: доставлено ${delivered} из ${delivered + failed}${client.provider === "mock" ? " (заглушка)" : ""}`,
      diff: { events: samples.map((s) => s.event), chats: chats.length, delivered, failed },
      ...(failed > 0 && delivered === 0
        ? { result: "error" as const, errorCode: firstError ?? "UNKNOWN" }
        : {}),
    });
  });
  return { events: samples.length, chats: chats.length, delivered, failed, firstError };
}

interface LinkWaitOptions {
  waitMs: number;
  pollSeconds: number;
  info: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Makes a one-time link for the person with this e-mail, shows it, and waits
 * until their chat is linked: reading the bot's updates itself, or, when the
 * worker already reads them (Telegram answers 409), watching the database.
 */
async function linkAndWait(
  db: TelegramDb,
  client: TelegramClient,
  botUsername: string,
  email: string,
  options: LinkWaitOptions,
): Promise<{ status: CheckStatus; detail: string }> {
  if (!EMAIL.test(email)) return { status: "FAIL", detail: `«${email}» не похож на e-mail` };
  const [person] = await db
    .select({ id: users.id, name: users.name, status: users.status })
    .from(users)
    .where(sql`lower(${users.email}) = ${email.toLowerCase()}`);
  if (!person) return { status: "FAIL", detail: `в панели нет человека с e-mail ${email}` };
  if (person.status !== "active")
    return {
      status: "FAIL",
      detail: `${person.name} ещё не активен(а) или отключён(а): сначала вход в панель (пароль и Google Authenticator)`,
    };

  // Only the owner makes links (whitelist): the console acts as an active owner.
  const [owner] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "owner"), eq(users.status, "active")))
    .orderBy(asc(users.createdAt))
    .limit(1);
  if (!owner)
    return { status: "FAIL", detail: "в панели нет активного владельца: сначала npm run owner:create" };

  const startedAt = new Date();
  let url: string;
  try {
    ({ url } = await withAudit(db, systemContext("system"), (tx, audit) =>
      createTelegramLink(tx, audit, owner.id, { kind: "user", userId: person.id }, client, startedAt),
    ));
  } catch (error) {
    return { status: "FAIL", detail: `ссылку не удалось создать: ${(error as Error).message}` };
  }
  options.info("");
  options.info(`  Ссылка для ${person.name} (действует 15 минут, один раз):`);
  options.info(`  ${url}`);
  options.info("  Откройте её на телефоне с Telegram и нажмите «Запустить» (Start). Жду…");
  options.info("");

  const isLinked = async () => {
    const [row] = await db
      .select({ id: telegramRecipients.id })
      .from(telegramRecipients)
      .where(
        and(
          eq(telegramRecipients.userId, person.id),
          isNull(telegramRecipients.unlinkedAt),
          gt(telegramRecipients.linkedAt, new Date(startedAt.getTime() - 1000)),
        ),
      );
    return Boolean(row);
  };

  const state = newPollingState();
  let workerReads = false;
  /** Confirms what this check read, so the worker does not read it again. */
  const confirm = async () => {
    if (!workerReads && state.offset !== undefined)
      await client.getUpdates({ offset: state.offset, timeoutSeconds: 0 }).catch(() => {});
  };
  const deadline = Date.now() + options.waitMs;
  while (Date.now() < deadline) {
    if (await isLinked()) {
      await confirm();
      return { status: "PASS", detail: `${person.name}: чат привязан` };
    }
    if (workerReads) {
      await options.sleep(2000);
      continue;
    }
    try {
      await pollTelegramOnce(db, client, state, {
        timeoutSeconds: Math.min(
          options.pollSeconds,
          Math.max(1, Math.floor((deadline - Date.now()) / 1000)),
        ),
        botUsername,
        log: () => {},
      });
    } catch (error) {
      if (error instanceof TelegramError && error.code === "POLLING_CONFLICT") {
        // The running worker reads the updates and links the chat; just watch the database.
        workerReads = true;
        options.info("  (сообщения бота уже читает запущенный npm run worker: жду, пока он привяжет чат)");
        continue;
      }
      await options.sleep(2000);
    }
  }
  await confirm();
  if (await isLinked()) return { status: "PASS", detail: `${person.name}: чат привязан` };
  return {
    status: "FAIL",
    detail: `за ${Math.round(options.waitMs / 60_000)} мин. чат не привязан: откройте ссылку и нажмите «Запустить», затем повторите проверку`,
  };
}
