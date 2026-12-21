/**
 * What Mailing reads (B-06c): the clients with their orders (segments), the
 * PT-BR templates and the send log, loaded on the server from a repository
 * (the demo set or the database) and handed to the screen.
 */
import type { ClientRecord, ServiceKind } from "@/demo/clients";
import type { MailingLogEntry, MailingTemplate } from "@/demo/mailing";
import type { Client, Order } from "@/demo/types";
import type { QueueItem } from "./logic";

export interface MailingData {
  clients: readonly Client[];
  orders: readonly Order[];
  /** Consent, birthday and tags by client id (the same segments as Clients). */
  clientRecords: Readonly<Record<string, ClientRecord>>;
  /** Service kinds of each order, by order number. */
  orderServices: Readonly<Record<string, readonly ServiceKind[]>>;
  /** Marketing templates, in the order the screen lists them. */
  templates: readonly MailingTemplate[];
  /** Templates moved to the archive (B-35b): not offered for the queue, can come back. */
  archived: readonly MailingTemplate[];
  /** Chats opened and messages marked as sent. */
  log: readonly MailingLogEntry[];
  /**
   * True when the queue is saved on the server (B-35a): «Подготовить чаты»,
   * «Открыть чат» and «Отправил» call the server actions. False in the demo.
   */
  onServer: boolean;
  /** The latest prepared batch kept on the server (empty in the demo). */
  queue: readonly QueueItem[];
}
