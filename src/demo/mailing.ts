/**
 * Mailing demo data (A-31, S-20, docs/PLANNER_DEV.md §5.10): PT-BR WhatsApp
 * templates with `{nome}` and `{promo}`, and the send log of an earlier
 * campaign. Phase A prepares wa.me links only; nothing is sent automatically.
 * Invented, LGPD-safe: the log names seed clients who had consented before
 * the send date (src/demo/clients.ts).
 */
import type { LocalizedText } from "./types";

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

export interface MailingTemplate {
  /** The `message_templates` row, when the templates come from the database (B-35b). */
  id?: string;
  /** Short code shown on chips and in the log, e.g. "ANIV". */
  code: string;
  name: LocalizedText;
  /** When the owner uses it. */
  purpose: LocalizedText;
  /** Client-facing text, always PT-BR. Variables: `{nome}`, `{promo}`. */
  body: string;
  /** Value of `{promo}` (PT-BR); absent when the body has no offer. */
  promo?: string;
}

export const mailingTemplates: readonly MailingTemplate[] = [
  {
    code: "ANIV",
    name: t("День рождения", "Aniversário"),
    purpose: t("Сегмент «день рождения в этом месяце»", "Segmento «aniversário neste mês»"),
    body: "Olá, {nome}! A Casa Prumo deseja um feliz aniversário. Como presente: {promo}. Vale até o fim do mês.",
    promo: "10% de desconto na próxima instalação",
  },
  {
    code: "REVISAO",
    name: t("Проверка через месяц", "Revisão após um mês"),
    purpose: t("Клиенты с оплаченным заказом месяц назад", "Clientes com pedido pago há um mês"),
    body: "Olá, {nome}! Já faz um mês da sua instalação com a Casa Prumo. Está tudo certo com as cortinas e os suportes? Se precisar de algum ajuste, é só responder aqui.",
  },
  {
    code: "INDICA",
    name: t("Приведи друга", "Indique um amigo"),
    purpose: t("Метки «Отзыв 5★» и «Рекомендует нас»", "Tags «Avaliação 5★» e «Indica a gente»"),
    body: "Olá, {nome}! Obrigado por confiar na Casa Prumo. Indique um amigo e ganhe {promo}. Basta ele mencionar o seu nome no WhatsApp.",
    promo: "R$ 50 de desconto no próximo serviço",
  },
  {
    code: "VERAO",
    name: t("Летняя акция", "Promoção de verão"),
    purpose: t("Все клиенты с согласием", "Todos os clientes com consentimento"),
    body: "Olá, {nome}! O verão chegou: {promo} em persianas e cortinas blackout até 31/12. Quer um orçamento sem compromisso?",
    promo: "15% de desconto",
  },
];

/** Status of a prepared chat: the owner opens it, sends in WhatsApp and marks it. */
export type MailingStatus = "prepared" | "opened" | "sent_marked";

export interface MailingLogEntry {
  id: string;
  /** ISO instant with the São Paulo offset. */
  at: string;
  clientId: string;
  templateCode: string;
  /** What the owner did: opened the chat, or marked the message as sent. */
  status: Exclude<MailingStatus, "prepared">;
}

/** The REVISAO campaign of Fri 04/12/2026 (one chat opened but never marked). */
export const mailingLog: readonly MailingLogEntry[] = [
  {
    id: "ml-1",
    at: "2026-12-04T10:02:00-03:00",
    clientId: "c-rafael",
    templateCode: "REVISAO",
    status: "opened",
  },
  {
    id: "ml-2",
    at: "2026-12-04T10:03:00-03:00",
    clientId: "c-rafael",
    templateCode: "REVISAO",
    status: "sent_marked",
  },
  {
    id: "ml-3",
    at: "2026-12-04T10:05:00-03:00",
    clientId: "c-mariana",
    templateCode: "REVISAO",
    status: "opened",
  },
  {
    id: "ml-4",
    at: "2026-12-04T10:06:00-03:00",
    clientId: "c-mariana",
    templateCode: "REVISAO",
    status: "sent_marked",
  },
  {
    id: "ml-5",
    at: "2026-12-04T10:08:00-03:00",
    clientId: "c-gustavo",
    templateCode: "REVISAO",
    status: "opened",
  },
  {
    id: "ml-6",
    at: "2026-12-04T10:09:00-03:00",
    clientId: "c-gustavo",
    templateCode: "REVISAO",
    status: "sent_marked",
  },
  {
    id: "ml-7",
    at: "2026-12-04T10:11:00-03:00",
    clientId: "c-camila",
    templateCode: "REVISAO",
    status: "opened",
  },
];
