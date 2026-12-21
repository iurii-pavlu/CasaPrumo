/**
 * Mailing queue rules (A-31, S-20, docs/PLANNER_DEV.md §5.10). Pure functions
 * so that Phase B (`send_prepared` audit events, docs/BACKEND.md §3.7) keeps
 * the same behaviour. LGPD (docs/BACKEND.md §1 rule 5): a client without
 * marketing consent never enters the queue, whatever the segment said.
 */
import type { MailingLogEntry, MailingStatus, MailingTemplate } from "@/demo/mailing";
import { mailingRecipients, type ClientRow } from "@/features/orders/segments";

export interface QueueItem {
  /** The `message_queue` row when the queue is kept on the server (B-35a). */
  messageId?: string;
  clientId: string;
  firstName: string;
  phoneMasked: string;
  templateCode: string;
  /** PT-BR text with the variables filled in. */
  text: string;
  status: MailingStatus;
}

/** Fills `{nome}` and `{promo}`; unknown variables stay as they are. */
export function renderTemplate(body: string, vars: { nome: string; promo?: string }): string {
  return body.replace(/\{(nome|promo)\}/g, (match, key: "nome" | "promo") => vars[key] ?? match);
}

/** Prepared chats for a segment: consented clients only, in the segment's order. */
export function buildQueue(rows: readonly ClientRow[], template: MailingTemplate): QueueItem[] {
  return mailingRecipients(rows).map(({ client }) => ({
    clientId: client.id,
    firstName: client.firstName,
    phoneMasked: client.phoneMasked,
    templateCode: template.code,
    text: renderTemplate(template.body, { nome: client.firstName, promo: template.promo }),
    status: "prepared",
  }));
}

export interface QueueCounters {
  prepared: number;
  /** Opened at least once (marked ones included). */
  opened: number;
  sent: number;
}

export function queueCounters(items: readonly QueueItem[]): QueueCounters {
  return {
    prepared: items.length,
    opened: items.filter((i) => i.status !== "prepared").length,
    sent: items.filter((i) => i.status === "sent_marked").length,
  };
}

/** Bulk mode: the next chat to open, in queue order. */
export function nextToOpen(items: readonly QueueItem[]): QueueItem | undefined {
  return items.find((i) => i.status === "prepared");
}

export function openChat(items: readonly QueueItem[], clientId: string): QueueItem[] {
  return items.map((i) =>
    i.clientId === clientId && i.status === "prepared" ? { ...i, status: "opened" } : i,
  );
}

/** The owner sent the message in WhatsApp; only an opened chat can be marked. */
export function markSent(items: readonly QueueItem[], clientId: string): QueueItem[] {
  return items.map((i) =>
    i.clientId === clientId && i.status === "opened" ? { ...i, status: "sent_marked" } : i,
  );
}

/** Digits of a phone for wa.me; the demo phones are masked, so the dots stay. */
export function waDigits(phone: string): string {
  return phone.replace(/[^\d·]/g, "");
}

/** Click-to-chat link (docs/PLANNER_DEV.md §5.10): only wa.me, never an API send. */
export function waChatLink(phone: string, text: string): string {
  return `https://wa.me/${waDigits(phone)}?text=${encodeURIComponent(text)}`;
}

/** Adds a log line for an action on a queue item. */
export function logEntry(
  item: QueueItem,
  status: MailingLogEntry["status"],
  at: string,
  seq: number,
): MailingLogEntry {
  return { id: `ml-s${seq}`, at, clientId: item.clientId, templateCode: item.templateCode, status };
}

/** Log newest first; entries at the same instant keep their order of adding (newest first too). */
export function sortedLog(entries: readonly MailingLogEntry[]): MailingLogEntry[] {
  return entries
    .map((e, index) => ({ e, index }))
    .sort((a, b) => b.e.at.localeCompare(a.e.at) || b.index - a.index)
    .map(({ e }) => e);
}

/** Now in São Paulo (UTC−03:00, no summer time since 2019) as the log keeps it. */
export function saoPauloNow(now: Date = new Date()): string {
  return `${new Date(now.getTime() - 3 * 3_600_000).toISOString().slice(0, 19)}-03:00`;
}
