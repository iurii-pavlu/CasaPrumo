/**
 * Settings → «ИИ и уведомления» → Telegram-бот on the database (B-06c): the
 * card's rows built from `getTelegramSettings` (B-30) and the people who get
 * notifications. Only the owner reads it (the service checks); the chat ids
 * never leave the server, only names and whether a chat is linked.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { users } from "@/db/schema";
import { SecretError } from "@/server/secrets";
import {
  getTelegramSettings,
  resolveTelegramClient,
  TelegramError,
  type TelegramDb,
  type TelegramTokenSource,
} from "@/server/telegram";

/** Roles that get Telegram notifications (BACKEND §16.3: the owner, managers, the order's installer). */
const notifiedRoles = ["owner", "manager", "installer"] as const;

export interface TelegramCardRow {
  /** The person's id, or "group" for the team's group chat. */
  key: string;
  kind: "person" | "group";
  name: string | null;
  isOwner: boolean;
  linked: boolean;
}

export interface TelegramCardData {
  /** Which bot sends: the saved token, TELEGRAM_BOT_TOKEN, or the mock (nothing is sent). */
  source: TelegramTokenSource;
  /** Last four characters of the saved token, or null. Never the token. */
  tokenLast4: string | null;
  botUsername: string | null;
  /** The last «Проверить» of the saved token. */
  status: "not_tested" | "ok" | "error" | null;
  rows: TelegramCardRow[];
}

/** The card of the owner `actorId`, for the bot `source` resolves to. */
export async function loadTelegramCard(
  db: TelegramDb,
  actorId: string,
  source: TelegramTokenSource,
): Promise<TelegramCardData> {
  const view = await getTelegramSettings(db, actorId, source);
  const linkedUsers = new Set(
    view.recipients.flatMap((r) => (r.kind === "user" && r.userId ? [r.userId] : [])),
  );
  const people = await db
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(and(eq(users.status, "active"), inArray(users.role, [...notifiedRoles])))
    .orderBy(asc(users.name));
  // Someone linked who no longer gets notifications by role still shows, so the owner sees every linked chat.
  const extra = view.recipients.filter(
    (r) => r.kind === "user" && r.userId && !people.some((p) => p.id === r.userId),
  );
  const rows: TelegramCardRow[] = [
    ...people
      .map((p) => ({
        key: p.id,
        kind: "person" as const,
        name: p.name,
        isOwner: p.role === "owner",
        linked: linkedUsers.has(p.id),
      }))
      .sort((a, b) => Number(b.isOwner) - Number(a.isOwner)),
    ...extra.map((r) => ({
      key: r.userId!,
      kind: "person" as const,
      name: r.userName,
      isOwner: false,
      linked: true,
    })),
    {
      key: "group",
      kind: "group",
      name: null,
      isOwner: false,
      linked: view.recipients.some((r) => r.kind === "group"),
    },
  ];
  return {
    source,
    tokenLast4: view.tokenMasked ? view.tokenMasked.slice(-4) : null,
    botUsername: view.botUsername,
    status: view.status,
    rows,
  };
}

/**
 * Which bot the card describes. A saved token the master key cannot open, or
 * a malformed TELEGRAM_BOT_TOKEN, still names its source: the card shows the
 * bot as not working instead of the page failing.
 */
export async function telegramSource(db: TelegramDb): Promise<TelegramTokenSource> {
  try {
    return (await resolveTelegramClient(db)).source;
  } catch (error) {
    if (error instanceof SecretError) return "settings";
    if (error instanceof TelegramError && error.code === "CONFIG_INVALID") return "env";
    throw error;
  }
}
