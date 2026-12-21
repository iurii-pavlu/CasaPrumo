/**
 * Telegram settings and linking (B-30, docs/BACKEND.md §16.2).
 *
 * - The bot token is write-only: saved encrypted, shown as `••••last4`,
 *   never returned; replacing it means typing a new one.
 * - Whitelist (B-31): the bot talks only to chats linked to active people.
 *   Only the owner makes the one-time deep links
 *   `https://t.me/<bot>?start=<code>` (15 minutes, once), for himself, a
 *   person, or the team's group (`startgroup`). Any other chat gets one
 *   neutral refusal a day and a journal entry; deactivating a person unlinks
 *   their chat at once (src/server/users).
 * - "Send test message" goes to every linked chat, or to one.
 *
 * Writes follow the quote service: validate → check the person → write →
 * journal entry in the same transaction (`withAudit(db, ctx, (tx, audit) =>
 * saveBotToken(tx, audit, …))`). Only an active owner edits these settings
 * (BACKEND §16: "Only the owner edits these screens"); a person may unlink
 * their own chat.
 *
 * The Settings card calls these through `src/features/settings/telegram-actions.ts`
 * (B-06c). The long-polling runner (B-31) is polling.ts; not here: the
 * webhook route with its secret header, notification rules and the queue
 * (B-32, src/server/notifications).
 */
import { createHash } from "node:crypto";
import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { auditEvents, telegramBot, telegramLinks, telegramRecipients, users } from "@/db/schema";
import { systemContext, withAudit, type AuditContext } from "@/server/audit";
import { encryptSecret, maskedSecret, secretLast4 } from "@/server/secrets";
import { TOKEN_PURPOSE } from "./config";
import { TelegramError } from "./errors";
import { assertBotToken, deepLinkUrl, hashLinkCode, LINK_TTL_MS, maskChatId, newLinkCode } from "./format";
import { botText, localeFromTelegram, type BotLocale, type BotTextKey } from "./texts";
import { parseIncomingMessage, parseStartCommand, type StartCommand } from "./updates";
import type { TelegramAuditRecorder, TelegramClient, TelegramDb, TelegramTokenSource } from "./types";

type Actor = { id: string; role: string; name: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function loadActor(tx: TelegramDb, actorId: string): Promise<Actor> {
  if (!UUID.test(actorId)) throw new TelegramError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ id: users.id, role: users.role, name: users.name, status: users.status })
    .from(users)
    .where(eq(users.id, actorId));
  if (!actor || actor.status !== "active")
    throw new TelegramError("FORBIDDEN", "Only an active person may do this");
  return actor;
}

async function assertOwner(tx: TelegramDb, actorId: string): Promise<Actor> {
  const actor = await loadActor(tx, actorId);
  if (actor.role !== "owner")
    throw new TelegramError("FORBIDDEN", "Only the owner edits the Telegram settings");
  return actor;
}

async function loadBot(tx: TelegramDb, lock = false) {
  const query = tx.select().from(telegramBot).where(eq(telegramBot.singleton, true));
  const [row] = lock ? await query.for("update") : await query;
  return row ?? null;
}

// ---------------------------------------------------------------- settings view

export interface TelegramRecipientView {
  id: string;
  kind: "user" | "group";
  userId: string | null;
  userName: string | null;
  /** Group title or @username; the chat id itself never leaves the server. */
  title: string | null;
  linkedAt: Date;
}

export interface TelegramSettingsView {
  /** Where the token in use comes from; `mock` sends nothing. */
  source: TelegramTokenSource;
  /** `••••last4` of the saved token, or null. Never the token. */
  tokenMasked: string | null;
  botUsername: string | null;
  status: "not_tested" | "ok" | "error" | null;
  lastTestAt: Date | null;
  lastErrorCode: string | null;
  recipients: TelegramRecipientView[];
}

export async function getTelegramSettings(
  db: TelegramDb,
  actorId: string,
  source: TelegramTokenSource,
): Promise<TelegramSettingsView> {
  await assertOwner(db, actorId);
  const bot = await loadBot(db);
  const recipients = await db
    .select({
      id: telegramRecipients.id,
      kind: telegramRecipients.kind,
      userId: telegramRecipients.userId,
      userName: users.name,
      title: telegramRecipients.title,
      linkedAt: telegramRecipients.linkedAt,
    })
    .from(telegramRecipients)
    .leftJoin(users, eq(users.id, telegramRecipients.userId))
    .where(isNull(telegramRecipients.unlinkedAt))
    .orderBy(asc(telegramRecipients.linkedAt));
  return {
    source,
    tokenMasked: maskedSecret(bot?.tokenLast4),
    botUsername: bot?.botUsername ?? null,
    status: (bot?.status as TelegramSettingsView["status"]) ?? null,
    lastTestAt: bot?.lastTestAt ?? null,
    lastErrorCode: bot?.lastErrorCode ?? null,
    recipients: recipients.map((r) => ({ ...r, kind: r.kind as "user" | "group" })),
  };
}

// ---------------------------------------------------------------- token

export interface SavedBotToken {
  tokenMasked: string;
  status: "not_tested";
}

/** Saves (or replaces) the bot token, encrypted with the master key. The next test fills the username. */
export async function saveBotToken(
  tx: TelegramDb,
  audit: TelegramAuditRecorder,
  actorId: string,
  input: { token: string },
  masterKey: Buffer,
): Promise<SavedBotToken> {
  await assertOwner(tx, actorId);
  if (typeof input?.token !== "string") throw new TelegramError("INVALID_INPUT", "The token is required");
  const token = assertBotToken(input.token);
  const tokenLast4 = secretLast4(token);
  const values = {
    tokenEnc: encryptSecret(token, TOKEN_PURPOSE, masterKey),
    tokenLast4,
    botUsername: null,
    status: "not_tested",
    lastTestAt: null,
    lastErrorCode: null,
    updatedBy: actorId,
  };
  const before = await loadBot(tx, true);
  if (before) await tx.update(telegramBot).set(values).where(eq(telegramBot.id, before.id));
  else await tx.insert(telegramBot).values(values);
  audit.record({
    section: "settings",
    action: before ? "update" : "create",
    entityType: "telegram_bot",
    entityId: "telegram_bot",
    summaryRu: `${before ? "Заменён" : "Сохранён"} токен Telegram-бота (${maskedSecret(tokenLast4)})`,
    diff: {
      before: before ? { botUsername: before.botUsername, status: before.status } : null,
      after: { botUsername: null, status: "not_tested" },
    },
  });
  return { tokenMasked: maskedSecret(tokenLast4)!, status: "not_tested" };
}

// ---------------------------------------------------------------- test connection

export interface BotConnectionTest {
  ok: boolean;
  source: TelegramTokenSource;
  botUsername: string | null;
  errorCode: string | null;
  latencyMs: number;
}

/** "Test connection": `getMe`; with a saved token the result and the username are stored. */
export async function testBotConnection(
  tx: TelegramDb,
  audit: TelegramAuditRecorder,
  actorId: string,
  client: TelegramClient,
  source: TelegramTokenSource,
  at: Date = new Date(),
): Promise<BotConnectionTest> {
  await assertOwner(tx, actorId);
  const started = performance.now();
  let botUsername: string | null = null;
  let errorCode: string | null = null;
  try {
    botUsername = (await client.getMe()).username;
  } catch (error) {
    if (!(error instanceof TelegramError)) throw error;
    errorCode = error.code;
  }
  const latencyMs = Math.round(performance.now() - started);
  const bot = source === "settings" ? await loadBot(tx, true) : null;
  if (bot)
    await tx
      .update(telegramBot)
      .set({
        status: errorCode ? "error" : "ok",
        botUsername: botUsername ?? bot.botUsername,
        lastTestAt: at,
        lastErrorCode: errorCode,
        updatedBy: actorId,
      })
      .where(eq(telegramBot.id, bot.id));
  audit.record({
    section: "settings",
    action: "test",
    entityType: "telegram_bot",
    entityId: "telegram_bot",
    summaryRu: errorCode
      ? `Проверка Telegram-бота не прошла (${errorCode})`
      : `Проверка Telegram-бота: @${botUsername} отвечает${source === "mock" ? " (заглушка)" : ""}`,
    diff: { source, botUsername, latencyMs },
    ...(errorCode ? { result: "error" as const, errorCode } : {}),
  });
  return { ok: !errorCode, source, botUsername, errorCode, latencyMs };
}

// ---------------------------------------------------------------- deep links

export type TelegramLinkInput = { kind: "user"; userId: string } | { kind: "group" };

export interface TelegramLinkView {
  kind: "user" | "group";
  userId: string | null;
  /** Shown once; only its hash is stored. */
  url: string;
  expiresAt: Date;
}

/** A one-time deep link made by the owner: for himself, a person, or the team group (whitelist, B-31). */
export async function createTelegramLink(
  tx: TelegramDb,
  audit: TelegramAuditRecorder,
  actorId: string,
  input: TelegramLinkInput,
  client: TelegramClient,
  at: Date = new Date(),
): Promise<TelegramLinkView> {
  // Whitelist (owner 21/12/2026, B-31): only the owner decides whose Telegram the bot talks to,
  // so only the owner makes link codes, for himself, a person or the team group.
  const actor = await assertOwner(tx, actorId);
  let target: { id: string; name: string } | null = null;
  if (input?.kind === "group") {
    // The owner links the team group.
  } else if (input?.kind === "user" && typeof input.userId === "string") {
    if (!UUID.test(input.userId)) throw new TelegramError("USER_NOT_FOUND", "Unknown person");
    // FOR SHARE: a code is never stored for a person a concurrent deactivation has just turned
    // inactive (it would outlive the deactivation's clean-up of open codes).
    const [user] = await tx
      .select({ id: users.id, name: users.name, status: users.status })
      .from(users)
      .where(eq(users.id, input.userId))
      .for("share");
    if (!user || user.status === "inactive")
      throw new TelegramError("USER_NOT_FOUND", "Unknown or inactive person");
    target = user;
  } else throw new TelegramError("INVALID_INPUT", "Link kind must be user (with userId) or group");

  const bot = await loadBot(tx);
  const botUsername = bot?.botUsername ?? (await client.getMe()).username;
  const code = newLinkCode();
  const url = deepLinkUrl(botUsername, code, input.kind);
  const expiresAt = new Date(at.getTime() + LINK_TTL_MS);
  const [link] = await tx
    .insert(telegramLinks)
    .values({
      kind: input.kind,
      userId: target?.id ?? null,
      codeHash: hashLinkCode(code),
      createdBy: actor.id,
      createdAt: at,
      expiresAt,
    })
    .returning({ id: telegramLinks.id });
  audit.record({
    section: "settings",
    action: "create",
    entityType: "telegram_link",
    entityId: link.id,
    summaryRu: target
      ? `Создана ссылка подключения Telegram для ${target.name}`
      : "Создана ссылка подключения группы Telegram",
    diff: { after: { kind: input.kind, userId: target?.id ?? null, expiresAt: expiresAt.toISOString() } },
  });
  return { kind: input.kind, userId: target?.id ?? null, url, expiresAt };
}

// ---------------------------------------------------------------- /start <code>

/** A /start that links nothing; the bot answers with `key` and nothing is written. */
export class LinkRefused extends Error {
  readonly key: BotTextKey;
  readonly locale: BotLocale;
  constructor(key: BotTextKey, locale: BotLocale) {
    super(`Telegram link refused: ${key}`);
    this.name = "LinkRefused";
    this.key = key;
    this.locale = locale;
  }
}

export interface LinkedChat {
  recipientId: string;
  kind: "user" | "group";
  userId: string | null;
  locale: BotLocale;
}

/**
 * Links the chat of a `/start <code>`. Throws `LinkRefused` for an unknown,
 * used or expired code, or a link opened in the wrong kind of chat. The
 * person's (or group's) previous active chat, and any active recipient of the
 * same chat, are unlinked first: one chat per person, one person per chat.
 */
export async function linkChatFromStart(
  tx: TelegramDb,
  audit: TelegramAuditRecorder,
  command: StartCommand,
  at: Date = new Date(),
): Promise<LinkedChat> {
  const fallback = localeFromTelegram(command.languageCode);
  if (!command.code)
    throw new LinkRefused(command.code === null ? "startWithoutCode" : "linkInvalid", fallback);
  const codeHash = hashLinkCode(command.code);
  const openLink = and(
    eq(telegramLinks.codeHash, codeHash),
    isNull(telegramLinks.usedAt),
    gt(telegramLinks.expiresAt, at),
  );
  // Locks in the same order as a deactivation (the person, then their codes), so the two never
  // deadlock: first a plain read to learn whose code it is, then the person FOR SHARE, which waits
  // for a deactivation in progress (it locks the person FOR UPDATE, unlinks the chat and drops open
  // codes) and then reads the new status, so a chat can never be linked to a person who has just
  // been deactivated (B-31); then the code FOR UPDATE, read again.
  const [peek] = await tx.select({ userId: telegramLinks.userId }).from(telegramLinks).where(openLink);
  if (!peek) throw new LinkRefused("linkInvalid", fallback);
  let person: { id: string; name: string; locale: BotLocale; status: string } | null = null;
  if (peek.userId) {
    [person] = await tx
      .select({ id: users.id, name: users.name, locale: users.locale, status: users.status })
      .from(users)
      .where(eq(users.id, peek.userId))
      .for("share");
  }
  const [link] = await tx.select().from(telegramLinks).where(openLink).for("update");
  if (!link || link.userId !== peek.userId) throw new LinkRefused("linkInvalid", fallback);

  let user: { id: string; name: string; locale: BotLocale } | null = null;
  if (link.kind === "user") {
    if (!person || person.status === "inactive") throw new LinkRefused("linkInvalid", fallback);
    user = person;
    if (command.chatType !== "private") throw new LinkRefused("privateChatOnly", user.locale);
  } else if (command.chatType !== "group" && command.chatType !== "supergroup")
    throw new LinkRefused("groupChatOnly", fallback);

  const previous = await tx
    .update(telegramRecipients)
    .set({ unlinkedAt: at })
    .where(
      and(
        isNull(telegramRecipients.unlinkedAt),
        or(
          eq(telegramRecipients.chatId, command.chatId),
          user ? eq(telegramRecipients.userId, user.id) : eq(telegramRecipients.kind, "group"),
        ),
      ),
    )
    .returning({ id: telegramRecipients.id });
  const [recipient] = await tx
    .insert(telegramRecipients)
    .values({
      kind: link.kind,
      userId: user?.id ?? null,
      chatId: command.chatId,
      title: user ? (command.fromUsername ? `@${command.fromUsername}` : null) : command.chatTitle,
      linkedAt: at,
    })
    .returning({ id: telegramRecipients.id });
  await tx
    .update(telegramLinks)
    .set({ usedAt: at, recipientId: recipient.id })
    .where(eq(telegramLinks.id, link.id));
  audit.record({
    section: "settings",
    action: "create",
    entityType: "telegram_recipient",
    entityId: recipient.id,
    summaryRu: user
      ? `Telegram подключён: ${user.name}`
      : `Подключена группа Telegram${command.chatTitle ? ` «${command.chatTitle}»` : ""}`,
    diff: {
      after: { kind: link.kind, userId: user?.id ?? null, chat: maskChatId(command.chatId) },
      replaced: previous.map((p) => p.id),
    },
  });
  return {
    recipientId: recipient.id,
    kind: link.kind as "user" | "group",
    userId: user?.id ?? null,
    locale: user?.locale ?? fallback,
  };
}

export interface ProcessedUpdate {
  /** false: not a /start for this bot, ignored. */
  handled: boolean;
  linked: LinkedChat | null;
  refused: BotTextKey | null;
  replySent: boolean;
  /** A /start already processed (same code, same chat, still linked): confirmed again, nothing written. */
  repeat: boolean;
  /** A chat not on the whitelist: journalled and answered once a day, or ignored. */
  stranger?: StrangerStatus | "silent";
  /** A message from a member's private chat (not /start). */
  member?: boolean;
}

/** A member's message, for the phase E assistant. Returns the answer, or null for the default. */
export type MemberMessageHandler = (message: {
  userId: string;
  locale: BotLocale;
  text: string | null;
  chatId: number;
}) => Promise<string | null>;

export interface ProcessUpdateOptions {
  /** The bot's username, so `/start@OtherBot` in a group is ignored. */
  botUsername?: string | null;
  /** Webhook (default) or the polling job's context. */
  context?: AuditContext;
  at?: Date;
  /** Where a failed reply is logged. Default: console.warn. */
  log?: (line: string) => void;
  /** Phase E: answers a member's message (the in-app assistant). Default: "notifications only". */
  onMemberMessage?: MemberMessageHandler;
}

/**
 * Entry point for an incoming update, from the long-polling runner (B-31)
 * or the webhook route (B-38a). Links the chat in one journalled
 * transaction, then answers in the chat. A failed answer is logged, not
 * thrown: the link is already saved.
 */
export async function processTelegramUpdate(
  db: TelegramDb,
  client: TelegramClient,
  update: unknown,
  options: ProcessUpdateOptions = {},
): Promise<ProcessedUpdate> {
  const command = parseStartCommand(update, options.botUsername);
  if (!command) return processOtherMessage(db, client, update, options);
  const at = options.at ?? new Date();
  let linked: LinkedChat | null = null;
  let refused: BotTextKey | null = null;
  let locale = localeFromTelegram(command.languageCode);
  try {
    linked = await withAudit(db, options.context ?? systemContext("webhook"), (tx, audit) =>
      linkChatFromStart(tx, audit, command, at),
    );
    locale = linked.locale;
  } catch (error) {
    if (!(error instanceof LinkRefused)) throw error;
    refused = error.key;
    locale = error.locale;
  }
  // The same /start read again (long polling after a restart before Telegram was told it was
  // processed, or a person tapping the link twice): the chat is already linked by this very code,
  // so the bot confirms again instead of calling the link invalid. Nothing is written.
  let repeatKind: "user" | "group" | null = null;
  if (refused === "linkInvalid" && command.code) {
    const repeat = await linkedByCode(db, command.code, command.chatId);
    if (repeat) {
      refused = null;
      repeatKind = repeat.kind;
      locale = repeat.locale ?? locale;
    }
  }
  const kind = linked?.kind ?? repeatKind;
  // A refused /start from a chat that is already a member: it is not a stranger, so it gets the
  // answer (a bare /start: "already linked"); from anyone else: the whitelist refusal below.
  let stranger: StrangerOutcome | null = null;
  if (refused) {
    const member = await memberOfChat(db, command.chatId);
    if (member) {
      if (refused === "startWithoutCode") refused = "alreadyLinked";
      locale = member.locale ?? locale;
    } else {
      stranger = await noteStranger(db, command.chatId, refused, at, options);
      if (!stranger.reply)
        return { handled: true, linked, refused, replySent: false, repeat: false, stranger: stranger.status };
    }
  }
  const key: BotTextKey = refused ?? (kind === "group" ? "linkedGroup" : "linkedUser");
  const replySent = await reply(client, command.chatId, botText(locale, key), options);
  return {
    handled: true,
    linked,
    refused,
    replySent,
    repeat: repeatKind !== null,
    ...(stranger ? { stranger: stranger.status } : {}),
  };
}

async function reply(client: TelegramClient, chatId: number, text: string, options: ProcessUpdateOptions) {
  try {
    await client.sendMessage({ chatId, text });
    return true;
  } catch (error) {
    if (!(error instanceof TelegramError)) throw error;
    (options.log ?? ((line) => console.warn(line)))(
      `[telegram] reply to ${maskChatId(chatId)} failed: ${error.code}`,
    );
    return false;
  }
}

// ---------------------------------------------------------------- whitelist (B-31)

/** The active recipient of a chat, if the chat is linked and its person active (or it is the group). */
async function memberOfChat(
  db: TelegramDb,
  chatId: number,
): Promise<{ kind: "user" | "group"; userId: string | null; locale: BotLocale | null } | null> {
  const [row] = await db
    .select({
      kind: telegramRecipients.kind,
      userId: telegramRecipients.userId,
      locale: users.locale,
      status: users.status,
    })
    .from(telegramRecipients)
    .leftJoin(users, eq(users.id, telegramRecipients.userId))
    .where(and(eq(telegramRecipients.chatId, chatId), isNull(telegramRecipients.unlinkedAt)));
  if (!row) return null;
  if (row.kind === "user" && row.status !== "active") return null;
  return {
    kind: row.kind as "user" | "group",
    userId: row.userId,
    locale: (row.locale as BotLocale | null) ?? null,
  };
}

/** How often a stranger's chat is answered and journalled. */
export const STRANGER_QUIET_MS = 24 * 60 * 60 * 1000;
/** At most this many stranger entries an hour, so a flood cannot fill the append-only journal. */
export const STRANGER_JOURNAL_PER_HOUR = 30;

type StrangerStatus = "journalled" | "repeat" | "flood";
interface StrangerOutcome {
  status: StrangerStatus;
  reply: boolean;
}

/** Not the chat id itself: a hash, so the journal names the chat without storing the number. */
export function strangerChatKey(chatId: number): string {
  return `tg-${createHash("sha256").update(`casaprumo-telegram-chat:${chatId}`).digest("hex").slice(0, 16)}`;
}

/**
 * A message from a chat that is not on the whitelist. The first one from a chat in 24 hours is
 * journalled (section settings, `telegram_refused`, the hashed chat and the kind of attempt, never
 * the text) and gets the neutral refusal; later ones that day get nothing. Over
 * STRANGER_JOURNAL_PER_HOUR an hour nothing is written or sent, only logged.
 */
async function noteStranger(
  db: TelegramDb,
  chatId: number,
  attempt: BotTextKey | "message",
  at: Date,
  options: ProcessUpdateOptions,
): Promise<StrangerOutcome> {
  const entity = strangerChatKey(chatId);
  const [seen] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.entityType, "telegram_chat"),
        eq(auditEvents.entityId, entity),
        gt(auditEvents.occurredAt, new Date(at.getTime() - STRANGER_QUIET_MS)),
      ),
    );
  if (seen.n > 0) return { status: "repeat", reply: false };
  const [lastHour] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.entityType, "telegram_chat"),
        gt(auditEvents.occurredAt, new Date(at.getTime() - 60 * 60 * 1000)),
      ),
    );
  if (lastHour.n >= STRANGER_JOURNAL_PER_HOUR) {
    (options.log ?? ((line) => console.warn(line)))(
      `[telegram] too many messages from unknown chats; ignored`,
    );
    return { status: "flood", reply: false };
  }
  await withAudit(db, options.context ?? systemContext("webhook"), async (_tx, audit) => {
    audit.record({
      section: "settings",
      action: "telegram_refused",
      entityType: "telegram_chat",
      entityId: entity,
      summaryRu: "Telegram: сообщение из неподключённого чата отклонено",
      diff: { attempt },
      result: "error",
      errorCode: "NOT_WHITELISTED",
    });
  });
  return { status: "journalled", reply: true };
}

/**
 * Anything but `/start` (B-31). From a member's private chat: a short answer that the bot only
 * sends notifications for now; the AI assistant of phase E plugs in here (`onMemberMessage`). From
 * a linked group: nothing. From anyone else: the whitelist refusal.
 */
async function processOtherMessage(
  db: TelegramDb,
  client: TelegramClient,
  update: unknown,
  options: ProcessUpdateOptions,
): Promise<ProcessedUpdate> {
  const none = { linked: null, refused: null, replySent: false, repeat: false } as const;
  const message = parseIncomingMessage(update);
  if (!message) return { handled: false, ...none };
  const at = options.at ?? new Date();
  const member = await memberOfChat(db, message.chatId);
  if (member) {
    if (member.kind === "group" || message.chatType !== "private") return { handled: true, ...none };
    const locale = member.locale ?? localeFromTelegram(message.languageCode);
    const custom = options.onMemberMessage
      ? await options.onMemberMessage({
          userId: member.userId!,
          locale,
          text: message.text,
          chatId: message.chatId,
        })
      : null;
    const replySent = await reply(
      client,
      message.chatId,
      custom ?? botText(locale, "notificationsOnly"),
      options,
    );
    return { handled: true, ...none, replySent, member: true };
  }
  // A stranger in a group the bot was added to without a link: stay silent there.
  if (message.chatType !== "private") return { handled: true, ...none, stranger: "silent" };
  const stranger = await noteStranger(db, message.chatId, "message", at, options);
  const replySent = stranger.reply
    ? await reply(
        client,
        message.chatId,
        botText(localeFromTelegram(message.languageCode), "notAllowed"),
        options,
      )
    : false;
  return { handled: true, ...none, replySent, stranger: stranger.status };
}

/** The link's kind and the person's language if `code` was already used to link this very chat, still linked; else null. */
async function linkedByCode(
  db: TelegramDb,
  code: string,
  chatId: number,
): Promise<{ kind: "user" | "group"; locale: BotLocale | null } | null> {
  const [row] = await db
    .select({ kind: telegramLinks.kind, locale: users.locale })
    .from(telegramLinks)
    .innerJoin(telegramRecipients, eq(telegramRecipients.id, telegramLinks.recipientId))
    .leftJoin(users, eq(users.id, telegramRecipients.userId))
    .where(
      and(
        eq(telegramLinks.codeHash, hashLinkCode(code)),
        eq(telegramRecipients.chatId, chatId),
        isNull(telegramRecipients.unlinkedAt),
      ),
    );
  return row
    ? { kind: row.kind as "user" | "group", locale: (row.locale as BotLocale | null) ?? null }
    : null;
}

// ---------------------------------------------------------------- unlink

/** "Unlink": the owner for anyone, a person for their own chat. The row stays, with `unlinked_at`. */
export async function unlinkTelegramRecipient(
  tx: TelegramDb,
  audit: TelegramAuditRecorder,
  actorId: string,
  recipientId: string,
  at: Date = new Date(),
): Promise<void> {
  const actor = await loadActor(tx, actorId);
  if (typeof recipientId !== "string" || !UUID.test(recipientId))
    throw new TelegramError("RECIPIENT_NOT_FOUND", "Unknown recipient");
  const [recipient] = await tx
    .select()
    .from(telegramRecipients)
    .where(and(eq(telegramRecipients.id, recipientId), isNull(telegramRecipients.unlinkedAt)))
    .for("update");
  if (!recipient) throw new TelegramError("RECIPIENT_NOT_FOUND", "Unknown or already unlinked recipient");
  if (actor.role !== "owner" && recipient.userId !== actor.id)
    throw new TelegramError("FORBIDDEN", "A person unlinks only their own Telegram");
  await tx
    .update(telegramRecipients)
    .set({ unlinkedAt: at, unlinkedBy: actor.id })
    .where(eq(telegramRecipients.id, recipient.id));
  audit.record({
    section: "settings",
    action: "delete",
    entityType: "telegram_recipient",
    entityId: recipient.id,
    summaryRu: recipient.kind === "group" ? "Группа Telegram отключена" : "Telegram отключён",
    diff: { before: { kind: recipient.kind, userId: recipient.userId, chat: maskChatId(recipient.chatId) } },
  });
}

// ---------------------------------------------------------------- test message

export interface TestMessageResult {
  recipientId: string;
  ok: boolean;
  errorCode: string | null;
}

/** "Send test message" to every linked chat, or to one; each in the person's language. */
export async function sendTestMessage(
  tx: TelegramDb,
  audit: TelegramAuditRecorder,
  actorId: string,
  client: TelegramClient,
  input: { recipientId?: string } = {},
): Promise<TestMessageResult[]> {
  await assertOwner(tx, actorId);
  return deliverTestMessages(tx, audit, client, input);
}

/**
 * The test message from the server's console (`npm run telegram:check`, B-31): the same
 * message to every linked chat, journalled as the system in its own transaction.
 */
export async function sendTestMessageFromConsole(
  db: TelegramDb,
  client: TelegramClient,
): Promise<TestMessageResult[]> {
  return withAudit(db, systemContext("system"), (tx, audit) => deliverTestMessages(tx, audit, client, {}));
}

async function deliverTestMessages(
  tx: TelegramDb,
  audit: TelegramAuditRecorder,
  client: TelegramClient,
  input: { recipientId?: string },
): Promise<TestMessageResult[]> {
  if (
    input.recipientId !== undefined &&
    (typeof input.recipientId !== "string" || !UUID.test(input.recipientId))
  )
    throw new TelegramError("RECIPIENT_NOT_FOUND", "Unknown recipient");
  const recipients = await tx
    .select({
      id: telegramRecipients.id,
      chatId: telegramRecipients.chatId,
      locale: users.locale,
    })
    .from(telegramRecipients)
    .leftJoin(users, eq(users.id, telegramRecipients.userId))
    .where(
      and(
        isNull(telegramRecipients.unlinkedAt),
        input.recipientId ? eq(telegramRecipients.id, input.recipientId) : undefined,
      ),
    )
    .orderBy(asc(telegramRecipients.linkedAt));
  if (recipients.length === 0)
    throw input.recipientId
      ? new TelegramError("RECIPIENT_NOT_FOUND", "Unknown or unlinked recipient")
      : new TelegramError("NO_RECIPIENTS", "Nobody has linked Telegram yet");

  const results: TestMessageResult[] = [];
  for (const r of recipients) {
    try {
      // A group gets the owner's language (Russian), people their own.
      await client.sendMessage({ chatId: r.chatId, text: botText(r.locale ?? "ru", "testMessage") });
      results.push({ recipientId: r.id, ok: true, errorCode: null });
    } catch (error) {
      if (!(error instanceof TelegramError)) throw error;
      results.push({ recipientId: r.id, ok: false, errorCode: error.code });
    }
  }
  const failed = results.filter((r) => !r.ok);
  audit.record({
    section: "settings",
    action: "test_message",
    entityType: "telegram_bot",
    entityId: "telegram_bot",
    summaryRu: `Тестовое сообщение Telegram: доставлено ${results.length - failed.length} из ${results.length}${client.provider === "mock" ? " (заглушка)" : ""}`,
    diff: { results },
    ...(failed.length === results.length
      ? { result: "error" as const, errorCode: failed[0].errorCode! }
      : {}),
  });
  return results;
}
