/**
 * The wa.me mailing queue (B-35a, docs/BACKEND.md §1, PLANNER_DEV §5.10).
 * Nothing is sent by the app: the server prepares one chat per client (the
 * PT-BR text with the variables filled in and its wa.me link, a
 * `message_queue` row) and the person opens each chat on the phone, sends it
 * in WhatsApp and marks it here.
 *
 * Invariant 5: a marketing message goes only to a client with
 * `marketing_consent = true`. The screen's segment is a suggestion; the
 * server reads the consent again in the same transaction, both when the
 * chats are prepared and when one is opened (consent may be withdrawn in
 * between), and an erased client (LGPD) gets nothing. The link is built from
 * the client's phone as it is when the chat is opened (C-27), so a number that
 * changed since, and may belong to someone else now, is never written to.
 *
 * Each call runs in the caller's `withAudit` (invariant 7); the person is
 * checked again (an active owner or manager) and works in their own row
 * scope. Client names, phones and texts stay out of the journal (the queue
 * keeps them).
 */
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { renderTemplate } from "@/features/mailing/logic";
import { waMeLink } from "@/features/quote/message";
import { firstNameOf } from "@/features/reviews/review-request";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { ERASED_MESSAGE } from "@/server/messaging/erased";
import { displayPhone } from "@/server/repositories/db/shared";

export type MailingErrorCode =
  | "FORBIDDEN"
  | "TEMPLATE_NOT_FOUND"
  | "NOT_FOUND"
  | "NO_CONSENT"
  | "NOT_OPENED"
  | "TOO_MANY"
  /** A template that breaks the rules of `template-rules.ts` (B-35b). */
  | "INVALID"
  /** Another PT-BR template has this code (B-35b). */
  | "CODE_TAKEN";

/** The queue cannot be changed as asked; nothing was written. */
export class MailingError extends Error {
  readonly code: MailingErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: MailingErrorCode, message: string) {
    super(message);
    this.name = "MailingError";
    this.code = code;
  }
}

/** Most chats one press prepares (the owner opens each one by hand). */
export const MAX_BATCH = 500;
/** A client who got the same template marked as sent this recently is left out. */
export const REPEAT_DAYS = 30;
/** How old the latest batch may be for the screen to show it again. */
export const SHOWN_BATCH_DAYS = 14;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;

export type QueuedStatus = (typeof schema.messageStatus.enumValues)[number];

/** One prepared chat as the screen shows it (no full phone: the link carries it). */
export interface QueuedChat {
  messageId: string;
  clientId: string;
  firstName: string;
  phoneMasked: string;
  templateCode: string;
  text: string;
  status: QueuedStatus;
}

export interface PreparedBatch {
  templateCode: string;
  chats: QueuedChat[];
  /** Asked for, but without marketing consent (or erased): left out. */
  skippedNoConsent: number;
  /** Got this template marked as sent in the last {@link REPEAT_DAYS} days: left out. */
  skippedRecent: number;
}

/** The active owner or manager, with their row scope set on `tx`. */
export async function assertMailingWorker(tx: DbExecutor, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new MailingError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || (actor.role !== "owner" && actor.role !== "manager"))
    throw new MailingError("FORBIDDEN", "Only an active owner or manager works the mailing queue");
  await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actorId }));
}

/** The active PT-BR marketing template with this code. */
async function templateOf(tx: DbExecutor, code: string) {
  const [template] = await tx
    .select({
      id: schema.messageTemplates.id,
      code: schema.messageTemplates.code,
      body: schema.messageTemplates.body,
      promo: schema.messageTemplates.promo,
    })
    .from(schema.messageTemplates)
    .where(
      and(
        eq(schema.messageTemplates.code, code),
        eq(schema.messageTemplates.lang, "pt-BR"),
        eq(schema.messageTemplates.kind, "marketing"),
        eq(schema.messageTemplates.active, true),
        isNull(schema.messageTemplates.deletedAt),
      ),
    );
  if (!template) throw new MailingError("TEMPLATE_NOT_FOUND", `No active marketing template ${code}`);
  return template;
}

/** `{nome}`: the client's first name, as the follow-ups and review requests greet. */
const greetingName = (name: string) => firstNameOf(name);

/**
 * «Подготовить чаты»: one prepared chat per consented client of `clientIds`,
 * in the order given, with template `templateCode`. Clients without consent
 * (or erased, or unknown) and clients who got this template marked as sent in
 * the last {@link REPEAT_DAYS} days are left out and counted. Every chat of
 * one press shares its `created_at` (that is the batch the screen shows).
 */
export async function prepareMailing(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  input: { templateCode: string; clientIds: readonly string[] },
  now: Date = new Date(),
): Promise<PreparedBatch> {
  await assertMailingWorker(tx, actorId);
  const ids = [...new Set(input.clientIds)].filter((id) => UUID.test(id));
  if (ids.length > MAX_BATCH) throw new MailingError("TOO_MANY", `At most ${MAX_BATCH} chats at once`);
  const template = await templateOf(tx, input.templateCode);

  // FOR SHARE: a consent withdrawn while this runs waits for the queue, or the queue sees it.
  const found =
    ids.length === 0
      ? []
      : await tx
          .select({
            id: schema.clients.id,
            name: schema.clients.name,
            phone: schema.clients.phoneE164,
            consent: schema.clients.marketingConsent,
            deletedAt: schema.clients.deletedAt,
          })
          .from(schema.clients)
          .where(inArray(schema.clients.id, ids))
          .for("share");
  const byId = new Map(found.map((c) => [c.id, c]));
  const consented = ids
    .map((id) => byId.get(id))
    .filter(
      (c): c is NonNullable<typeof c> & { phone: string } =>
        !!c && c.consent && c.deletedAt === null && c.phone !== null,
    );
  const skippedNoConsent = ids.length - consented.length;

  const recent =
    consented.length === 0
      ? []
      : await tx
          .selectDistinct({ clientId: schema.messageQueue.clientId })
          .from(schema.messageQueue)
          .where(
            and(
              eq(schema.messageQueue.templateId, template.id),
              eq(schema.messageQueue.status, "sent_marked"),
              gte(schema.messageQueue.sentMarkedAt, new Date(now.getTime() - REPEAT_DAYS * DAY_MS)),
              inArray(
                schema.messageQueue.clientId,
                consented.map((c) => c.id),
              ),
            ),
          );
  const recentIds = new Set(recent.map((r) => r.clientId));
  const targets = consented.filter((c) => !recentIds.has(c.id));

  const chats: QueuedChat[] = [];
  if (targets.length > 0) {
    const values = targets.map((c) => {
      const text = renderTemplate(template.body, {
        nome: greetingName(c.name),
        ...(template.promo !== null && { promo: template.promo }),
      });
      return {
        clientId: c.id,
        templateId: template.id,
        kind: "marketing" as const,
        renderedText: text,
        waLink: waMeLink(c.phone, text),
        status: "prepared" as const,
        campaign: template.code,
        createdBy: actorId,
        createdAt: now,
      };
    });
    const rows = await tx
      .insert(schema.messageQueue)
      .values(values)
      .returning({ id: schema.messageQueue.id, clientId: schema.messageQueue.clientId });
    const rowByClient = new Map(rows.map((r) => [r.clientId, r.id]));
    targets.forEach((c, i) =>
      chats.push({
        messageId: rowByClient.get(c.id)!,
        clientId: c.id,
        firstName: greetingName(c.name),
        phoneMasked: displayPhone(c.phone),
        templateCode: template.code,
        text: values[i].renderedText,
        status: "prepared",
      }),
    );
  }

  audit.record({
    section: "mailing",
    action: "create",
    entityType: "message_template",
    entityId: template.id,
    summaryRu:
      `Рассылка ${template.code}: подготовлено чатов ${chats.length}` +
      (skippedNoConsent > 0 ? `; без согласия не вошли ${skippedNoConsent}` : "") +
      (recentIds.size > 0 ? `; уже получили за ${REPEAT_DAYS} дней ${recentIds.size}` : ""),
    diff: {
      after: {
        templateCode: template.code,
        prepared: chats.length,
        skippedNoConsent,
        skippedRecent: recentIds.size,
      },
    },
  });
  return { templateCode: template.code, chats, skippedNoConsent, skippedRecent: recentIds.size };
}

/** A marketing chat of the queue, locked, with its client's consent and phone read again. */
async function lockedChat(tx: DbExecutor, messageId: string) {
  if (!UUID.test(messageId)) throw new MailingError("NOT_FOUND", "No such chat");
  // The client first, then the chat: the same order as prepareMailing.
  const [peek] = await tx
    .select({ clientId: schema.messageQueue.clientId })
    .from(schema.messageQueue)
    .where(and(eq(schema.messageQueue.id, messageId), eq(schema.messageQueue.kind, "marketing")));
  if (!peek) throw new MailingError("NOT_FOUND", "No such chat");
  const [client] = await tx
    .select({
      consent: schema.clients.marketingConsent,
      deletedAt: schema.clients.deletedAt,
      phone: schema.clients.phoneE164,
    })
    .from(schema.clients)
    .where(eq(schema.clients.id, peek.clientId))
    .for("share");
  const [chat] = await tx
    .select({
      id: schema.messageQueue.id,
      status: schema.messageQueue.status,
      text: schema.messageQueue.renderedText,
      waLink: schema.messageQueue.waLink,
      openedAt: schema.messageQueue.openedAt,
      campaign: schema.messageQueue.campaign,
    })
    .from(schema.messageQueue)
    .where(eq(schema.messageQueue.id, messageId))
    .for("update");
  if (!chat) throw new MailingError("NOT_FOUND", "No such chat");
  // The client who may get the message now, or null: no consent any more, erased, or the chat's
  // text went with an erasure.
  const phone =
    client && client.consent && client.deletedAt === null && chat.waLink !== ERASED_MESSAGE.waLink
      ? client.phone
      : null;
  return { chat, recipient: phone === null ? null : { phone } };
}

/**
 * «Открыть чат»: returns the wa.me link, built from the client's current phone
 * and the prepared text, and marks the chat opened (the first time; opening it
 * again only returns the link). The row keeps the link last opened, until the
 * chat is marked as sent. Refused with NO_CONSENT when the client has withdrawn
 * consent (or was erased) since it was prepared.
 */
export async function openMailingChat(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  messageId: string,
  now: Date = new Date(),
): Promise<{ waLink: string; status: QueuedStatus }> {
  await assertMailingWorker(tx, actorId);
  const { chat, recipient } = await lockedChat(tx, messageId);
  if (!recipient) throw new MailingError("NO_CONSENT", "The client no longer consents to marketing");
  const waLink = waMeLink(recipient.phone, chat.text);
  const status: QueuedStatus = chat.status === "prepared" ? "opened" : chat.status;
  if (chat.status === "prepared")
    await tx
      .update(schema.messageQueue)
      .set({ status: "opened", openedAt: now, waLink, updatedAt: now })
      .where(eq(schema.messageQueue.id, chat.id));
  else if (chat.status === "opened" && waLink !== chat.waLink)
    await tx
      .update(schema.messageQueue)
      .set({ waLink, updatedAt: now })
      .where(eq(schema.messageQueue.id, chat.id));
  audit.record({
    section: "mailing",
    action: "send_prepared",
    entityType: "message",
    entityId: chat.id,
    summaryRu: `Рассылка ${chat.campaign ?? "—"}: чат открыт в WhatsApp`,
    diff: { before: { status: chat.status }, after: { status } },
  });
  return { waLink, status };
}

/**
 * «Отправил»: the person sent the message in WhatsApp. Only an opened chat can
 * be marked; marking one already marked writes nothing new.
 */
export async function markMailingSent(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  messageId: string,
  now: Date = new Date(),
): Promise<{ alreadyMarked: boolean }> {
  await assertMailingWorker(tx, actorId);
  const { chat } = await lockedChat(tx, messageId);
  if (chat.status === "prepared") throw new MailingError("NOT_OPENED", "Open the chat before marking it");
  const alreadyMarked = chat.status === "sent_marked";
  if (!alreadyMarked)
    await tx
      .update(schema.messageQueue)
      .set({ status: "sent_marked", sentMarkedAt: now, updatedAt: now })
      .where(eq(schema.messageQueue.id, chat.id));
  audit.record({
    section: "mailing",
    action: "update",
    entityType: "message",
    entityId: chat.id,
    summaryRu: `Рассылка ${chat.campaign ?? "—"}: сообщение отмечено отправленным`,
    diff: { before: { status: chat.status }, after: { status: "sent_marked" } },
  });
  return { alreadyMarked };
}

/**
 * The latest batch (the chats of one press) of the last
 * {@link SHOWN_BATCH_DAYS} days, so the queue survives a reload or another
 * device. Read in the caller's row scope.
 */
export async function loadLatestBatch(db: DbExecutor, now: Date = new Date()): Promise<QueuedChat[]> {
  const since = new Date(now.getTime() - SHOWN_BATCH_DAYS * DAY_MS);
  const [latest] = await db
    .select({ createdAt: schema.messageQueue.createdAt })
    .from(schema.messageQueue)
    .where(
      and(
        eq(schema.messageQueue.kind, "marketing"),
        gte(schema.messageQueue.createdAt, since),
        sql`${schema.messageQueue.templateId} is not null`,
      ),
    )
    .orderBy(desc(schema.messageQueue.createdAt))
    .limit(1);
  if (!latest) return [];
  const rows = await db
    .select({
      messageId: schema.messageQueue.id,
      clientId: schema.messageQueue.clientId,
      name: schema.clients.name,
      phone: schema.clients.phoneE164,
      code: schema.messageTemplates.code,
      text: schema.messageQueue.renderedText,
      status: schema.messageQueue.status,
    })
    .from(schema.messageQueue)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.messageQueue.clientId))
    .innerJoin(schema.messageTemplates, eq(schema.messageTemplates.id, schema.messageQueue.templateId))
    .where(
      and(
        eq(schema.messageQueue.kind, "marketing"),
        eq(schema.messageQueue.createdAt, latest.createdAt),
        isNull(schema.clients.deletedAt),
      ),
    )
    .orderBy(schema.messageQueue.id);
  return rows.map((r) => ({
    messageId: r.messageId,
    clientId: r.clientId,
    firstName: greetingName(r.name),
    phoneMasked: displayPhone(r.phone),
    templateCode: r.code,
    text: r.text,
    status: r.status,
  }));
}
