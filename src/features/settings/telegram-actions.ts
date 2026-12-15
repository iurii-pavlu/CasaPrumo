"use server";

/**
 * Server actions of the Telegram card (Settings → «ИИ и уведомления», B-06c)
 * on the B-30 service: save the token, test the bot and send the test
 * message, make a one-time link. Each runs as the signed-in owner and writes
 * its journal line in the same transaction; with the demo data the action
 * answers "demo" and the card stays a prototype. The token goes in and never
 * comes back; a link's address comes back once, for the owner to pass on.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { AccessDenied, authorize, routeActor, type SignedInViewer } from "@/server/access";
import { errorLabel } from "@/server/auth";
import { appDb, dataSource } from "@/server/repositories";
import { SecretError, readMasterKey } from "@/server/secrets";
import { loadTelegramCard, telegramSource, type TelegramCardData } from "@/server/settings";
import {
  createTelegramLink,
  resolveTelegramClient,
  saveBotToken,
  sendTestMessage,
  TelegramError,
  testBotConnection,
} from "@/server/telegram";

/** Why an action did nothing; the card turns it into one line. */
export type TelegramFailure =
  "demo" | "signed_out" | "forbidden" | "token_invalid" | "master_key" | "user_not_found" | "error";

type Failed = { status: TelegramFailure };

export type TelegramSaveResult = { status: "ok"; card: TelegramCardData } | Failed;
export type TelegramTestResult =
  | {
      status: "ok";
      card: TelegramCardData;
      /** getMe answered; false when Telegram refused the token or could not be reached. */
      connected: boolean;
      botUsername: string | null;
      /** Test messages delivered of those tried; 0 of 0 when nobody is linked yet. */
      delivered: number;
      total: number;
    }
  | Failed;
export type TelegramLinkResult = { status: "ok"; card: TelegramCardData; url: string } | Failed;

type Run<T> = (
  viewer: SignedInViewer,
  db: Awaited<ReturnType<typeof appDb>>,
  context: Awaited<ReturnType<typeof contextOf>>,
) => Promise<T>;

async function contextOf(viewer: SignedInViewer) {
  return auditContextFromRequest(await headers(), routeActor(viewer));
}

async function asOwner<T>(run: Run<T>): Promise<T | Failed> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer: SignedInViewer | null;
  try {
    viewer = await authorize("settings", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is done.
  if (!viewer) return { status: "signed_out" };
  try {
    const db = await appDb();
    return await run(viewer, db, await contextOf(viewer));
  } catch (error) {
    if (error instanceof TelegramError) {
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      if (error.code === "TOKEN_INVALID" || error.code === "INVALID_INPUT")
        return { status: "token_invalid" };
      if (error.code === "USER_NOT_FOUND") return { status: "user_not_found" };
    }
    if (error instanceof SecretError) return { status: "master_key" };
    console.error("[settings] telegram action failed:", errorLabel(error));
    return { status: "error" };
  }
}

const tokenInput = z.string().max(200);

/** «Сохранить»: stores the new token encrypted; the answer carries only its last four characters. */
export async function saveTelegramTokenAction(token: string): Promise<TelegramSaveResult> {
  const input = tokenInput.safeParse(token);
  if (!input.success) return { status: "token_invalid" };
  return asOwner(async (viewer, db, context) => {
    const masterKey = readMasterKey();
    await withAudit(db, context, (tx, audit) =>
      saveBotToken(tx, audit, viewer.personId, { token: input.data }, masterKey),
    );
    return {
      status: "ok" as const,
      card: await loadTelegramCard(db, viewer.personId, await telegramSource(db)),
    };
  });
}

/**
 * «Отправить тест»: asks Telegram who the bot is (the saved token's status is
 * stored), then sends the test message to every linked chat. With no token
 * the mock answers and nothing leaves the server.
 */
export async function testTelegramAction(): Promise<TelegramTestResult> {
  return asOwner(async (viewer, db, context) => {
    const { client, source } = await resolveTelegramClient(db);
    const test = await withAudit(db, context, (tx, audit) =>
      testBotConnection(tx, audit, viewer.personId, client, source),
    );
    let delivered = 0;
    let total = 0;
    if (test.ok) {
      try {
        const results = await withAudit(db, context, (tx, audit) =>
          sendTestMessage(tx, audit, viewer.personId, client),
        );
        total = results.length;
        delivered = results.filter((r) => r.ok).length;
      } catch (error) {
        // Nobody linked yet: the check passed, there is nobody to send to.
        if (!(error instanceof TelegramError && error.code === "NO_RECIPIENTS")) throw error;
      }
    }
    return {
      status: "ok" as const,
      card: await loadTelegramCard(db, viewer.personId, source),
      connected: test.ok,
      botUsername: test.botUsername,
      delivered,
      total,
    };
  });
}

const linkInput = z.union([
  z.object({ kind: z.literal("group") }).strict(),
  z.object({ kind: z.literal("user"), userId: z.string().uuid() }).strict(),
]);

/** «Подключить»: a one-time link for a person or the team group, valid 15 minutes. */
export async function createTelegramLinkAction(
  input: { kind: "group" } | { kind: "user"; userId: string },
): Promise<TelegramLinkResult> {
  const parsed = linkInput.safeParse(input);
  if (!parsed.success) return { status: "user_not_found" };
  return asOwner(async (viewer, db, context) => {
    const { client, source } = await resolveTelegramClient(db);
    const link = await withAudit(db, context, (tx, audit) =>
      createTelegramLink(tx, audit, viewer.personId, parsed.data, client),
    );
    return {
      status: "ok" as const,
      card: await loadTelegramCard(db, viewer.personId, source),
      url: link.url,
    };
  });
}
