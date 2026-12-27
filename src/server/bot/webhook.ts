/**
 * The Instagram Direct bot's webhook (docs/BACKEND.md §21, C-09), kept apart
 * from the HTTP route so it is tested on a real database. ManyChat reports
 * each step of a conversation; one delivery is one transaction as the server:
 *
 * 1. The shared secret (`MANYCHAT_WEBHOOK_SECRET`) comes first. The route is
 *    public, so a wrong or missing one is only logged; a call that knows the
 *    secret but cannot be read is journalled once (`webhook_received`, error).
 * 2. The contact's `bot_conversations` row is made or locked and takes the new
 *    fields. A late, older delivery only fills what is still empty.
 * 3. The step goes to `bot_step_events` once per contact, event and step: a
 *    repeat writes nothing more and is answered 200.
 * 4. The funnel (`metric_events`, source `bot`): `dialog_started` with the
 *    contact's first event, `lead_qualified` once a served city and the
 *    service are known. Keys `bot:<conversation>:<stage>`, so each counts once.
 * 5. A tap on WhatsApp or an ask for a person makes one lead per contact:
 *    source `instagram_dm`, code `IGDM`, no client (the bot knows no phone).
 * 6. An ask for a person is told to the owner in Telegram. The same ask again
 *    more than 10 minutes later is a new ask: a person waiting is never
 *    dropped as a repeat.
 * 7. One journal entry per delivery that changed something, without the
 *    person's name, Instagram name, district, words or photo.
 */
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { leadSources } from "@/demo/leads";
import { setRowScope, systemScope } from "@/server/access/rows";
import { systemContext } from "@/server/audit/context";
import { appendAuditEvents, recordAuditEvent } from "@/server/audit/journal";
import type { AuditEventInput, DbExecutor } from "@/server/audit/types";
import { DEDUPE_WINDOW_MS } from "@/server/notifications/rules";
import { webhookSecretMatches } from "@/server/payments/webhook";
import { queueHumanRequested } from "./human-alert";
import { cityOf, parseBotDelivery, type BotDelivery, type BotEvent } from "./payload";

export interface BotWebhookResult {
  /** 200 handled (repeats included), 400 unreadable, 401 refused. */
  status: 200 | 400 | 401;
  code: "OK" | "REPEAT" | "WEBHOOK_UNAUTHORIZED" | "WEBHOOK_INVALID";
}

/** The code the bot puts in its wa.me text, on its leads and events (`extraSourceCodes`). */
export const BOT_CAMPAIGN_CODE = "IGDM";
const BOT_SOURCE = "instagram_dm" as const;

const EVENT_RU: Record<BotEvent, string> = {
  started: "диалог начат",
  step: "следующий шаг",
  wa_clicked: "переход в WhatsApp",
  human_requested: "просит человека",
  out_of_area: "город вне зоны работы",
};

/** The secret of `Authorization: Bearer <secret>`, or null. That header never reaches the proxy's log. */
export function bearerSecret(header: string | null): string | null {
  return /^Bearer +(\S+)$/i.exec(header?.trim() ?? "")?.[1] ?? null;
}

type Conversation = typeof schema.botConversations.$inferSelect;
type ConversationPatch = Partial<typeof schema.botConversations.$inferInsert>;

const FIELDS = ["igUsername", "firstName", "district", "service", "photoUrl"] as const;

/** Handles one delivery. Throws only on a database error (the route answers 500). */
export async function receiveBotWebhook(
  db: DbExecutor,
  delivery: { body: string; providedSecret: string | null },
  secret: string | undefined = process.env.MANYCHAT_WEBHOOK_SECRET?.trim(),
  now: Date = new Date(),
): Promise<BotWebhookResult> {
  if (!webhookSecretMatches(secret, delivery.providedSecret)) {
    console.warn(
      `[bot] webhook refused: ${secret ? "wrong or missing secret" : "MANYCHAT_WEBHOOK_SECRET is not set"}`,
    );
    return { status: 401, code: "WEBHOOK_UNAUTHORIZED" };
  }
  const parsed = parseBotDelivery(delivery.body, now);
  if (!parsed.ok) {
    await recordAuditEvent(db, systemContext("webhook"), {
      section: "marketing",
      action: "webhook_received",
      entityType: "bot_webhook",
      summaryRu: "Отклонён шаг бота Instagram: неверный формат",
      diff: { after: { bytes: Buffer.byteLength(delivery.body), reason: parsed.reason } },
      result: "error",
      errorCode: "WEBHOOK_INVALID",
    });
    return { status: 400, code: "WEBHOOK_INVALID" };
  }
  const changed = await db.transaction((tx) => takeStep(tx, parsed.value, now));
  return { status: 200, code: changed ? "OK" : "REPEAT" };
}

/** One step inside its transaction; false when it was a repeat that changed nothing. */
async function takeStep(tx: DbExecutor, d: BotDelivery, now: Date): Promise<boolean> {
  await setRowScope(tx, systemScope);
  const [created] = await tx
    .insert(schema.botConversations)
    .values({ manychatContactId: d.contactId, startedAt: d.at, lastEventAt: d.at, lastStep: d.step })
    .onConflictDoNothing({ target: schema.botConversations.manychatContactId })
    .returning({ id: schema.botConversations.id });
  // Two deliveries of one contact wait for each other here.
  const [conversation] = await tx
    .select()
    .from(schema.botConversations)
    .where(eq(schema.botConversations.manychatContactId, d.contactId))
    .for("update");
  if (!conversation) throw new Error("The bot conversation cannot be read");

  const [stepRow] = await tx
    .insert(schema.botStepEvents)
    .values({ conversationId: conversation.id, event: d.event, step: d.step, ts: d.at })
    .onConflictDoNothing({
      target: [schema.botStepEvents.conversationId, schema.botStepEvents.event, schema.botStepEvents.step],
    })
    .returning({ id: schema.botStepEvents.id });
  const newStep = Boolean(stepRow);
  const askedAgain =
    !newStep &&
    d.event === "human_requested" &&
    conversation.humanRequestedAt !== null &&
    d.at.getTime() - conversation.humanRequestedAt.getTime() > DEDUPE_WINDOW_MS;
  const counts = newStep || askedAgain;

  const cities = await tx.select().from(schema.cities);
  const patch = patchOf(conversation, d, counts, cityOf(d.city, cities)?.id ?? null);
  if (!counts && Object.keys(patch).length === 0) return false;

  const after: Conversation = { ...conversation, ...patch } as Conversation;
  const entries: AuditEventInput[] = [];
  if ((after.waClickedAt || after.humanRequestedAt) && !after.leadId) {
    after.leadId = patch.leadId = await createBotLead(tx, after, entries);
  }
  const qualifiedNow =
    !after.qualifiedAt && after.cityId !== null && after.service !== null && after.status !== "out_of_area";
  if (qualifiedNow) after.qualifiedAt = patch.qualifiedAt = d.at;
  if (Object.keys(patch).length > 0)
    await tx
      .update(schema.botConversations)
      .set({ ...patch, updatedAt: now })
      .where(eq(schema.botConversations.id, conversation.id));

  if (created) await recordBotStage(tx, after, "dialog_started", d.at);
  if (qualifiedNow) await recordBotStage(tx, after, "lead_qualified", d.at);
  if (d.event === "human_requested" && counts)
    await queueHumanRequested(
      tx,
      after.id,
      { at: d.at, cityName: cities.find((c) => c.id === after.cityId)?.name ?? null },
      now,
    );

  entries.unshift({
    section: "marketing",
    action: created ? "create" : "update",
    entityType: "bot_conversation",
    entityId: after.id,
    summaryRu: `Бот Instagram: ${counts ? EVENT_RU[d.event] : "данные уточнены"}, шаг «${d.step}»`,
    diff: {
      after: {
        event: d.event,
        step: d.step,
        status: after.status,
        cityId: after.cityId,
        qualified: after.qualifiedAt !== null,
        leadId: after.leadId,
        ...(askedAgain ? { askedAgain } : {}),
      },
    },
  });
  await appendAuditEvents(tx, systemContext("webhook"), entries);
  return true;
}

/** What the delivery changes in the conversation; `counts`: a new step, or a new ask for a person. */
function patchOf(c: Conversation, d: BotDelivery, counts: boolean, cityId: string | null): ConversationPatch {
  const patch: ConversationPatch = {};
  const newest = d.at.getTime() >= c.lastEventAt.getTime();
  for (const field of FIELDS)
    if (d[field] !== null && d[field] !== c[field] && (newest || c[field] === null)) patch[field] = d[field];
  if (d.city !== null && d.city !== c.city && (newest || c.city === null)) {
    patch.city = d.city;
    patch.cityId = cityId;
  }
  if (!counts) return patch;

  if (d.at.getTime() < c.startedAt.getTime()) patch.startedAt = d.at;
  if (newest) {
    if (d.at.getTime() > c.lastEventAt.getTime()) patch.lastEventAt = d.at;
    if (d.step !== c.lastStep) patch.lastStep = d.step;
    const status =
      d.event === "wa_clicked" || d.event === "human_requested" || d.event === "out_of_area"
        ? d.event
        : // The person went back and picked a city we serve.
          c.status === "out_of_area" && patch.cityId
          ? "active"
          : c.status;
    if (status !== c.status) patch.status = status;
  }
  if (d.event === "wa_clicked" && c.waClickedAt === null) patch.waClickedAt = d.at;
  if (
    d.event === "human_requested" &&
    (c.humanRequestedAt === null || d.at.getTime() > c.humanRequestedAt.getTime())
  )
    patch.humanRequestedAt = d.at;
  return patch;
}

/** The contact's one lead: no client yet, the first message is the conversation's start. */
async function createBotLead(tx: DbExecutor, c: Conversation, entries: AuditEventInput[]): Promise<string> {
  const [lead] = await tx
    .insert(schema.leads)
    .values({
      clientId: null,
      source: BOT_SOURCE,
      campaignCode: BOT_CAMPAIGN_CODE,
      firstMessageAt: c.startedAt,
      status: "open",
    })
    .returning({ id: schema.leads.id });
  entries.push({
    section: "orders",
    action: "create",
    entityType: "lead",
    entityId: lead.id,
    summaryRu: `Заявка: ${leadSources[BOT_SOURCE].ru} · бот`,
    diff: {
      after: { clientId: null, source: BOT_SOURCE, campaignCode: BOT_CAMPAIGN_CODE, status: "open" },
    },
  });
  return lead.id;
}

/** One funnel step of the conversation, in the delivery's transaction. */
async function recordBotStage(
  tx: DbExecutor,
  c: Conversation,
  stage: "dialog_started" | "lead_qualified",
  ts: Date,
): Promise<void> {
  await tx
    .insert(schema.metricEvents)
    .values({
      ts,
      stage,
      channel: BOT_SOURCE,
      campaignCode: BOT_CAMPAIGN_CODE,
      cityId: c.cityId,
      leadId: c.leadId,
      source: "bot",
      idempotencyKey: `bot:${c.id}:${stage}`,
    })
    .onConflictDoNothing({ target: schema.metricEvents.idempotencyKey });
}
