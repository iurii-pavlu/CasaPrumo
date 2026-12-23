/**
 * The quote's WhatsApp message (PT-BR, client-facing), shared by the screen's
 * preview and the server that sends it (B-17b), so both show the same text.
 * Pure functions: no prices are computed here, the total is passed in.
 */
import { formatMoney } from "@/lib/format";

/** Free slots offered in the message until the schedule offers real ones (B-20). */
export const DEFAULT_SLOTS_PT = "quarta às 9h ou quinta às 14h";

/** "a, b e c" */
export function joinPt(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} e ${parts.at(-1)}`;
}

/** The first word of the client's name, for the greeting. */
export function greetingName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

/** One line of the quote as the message names it. */
export interface QuotePhrase {
  phrase: string;
  /** `services.work = washing` (B-50); anything else is installed. */
  washing?: boolean;
}

/** "instalar a TV e a persiana rolô e lavar a fachada da casa com alta pressão" */
export function quoteWorksPt(items: readonly QuotePhrase[]): string {
  const installed = items.filter((i) => !i.washing).map((i) => i.phrase);
  const washed = items.filter((i) => i.washing).map((i) => i.phrase);
  return [
    // A quote with no items yet keeps the installation wording.
    ...(installed.length > 0 || washed.length === 0 ? [`instalar ${joinPt(installed)}`] : []),
    ...(washed.length > 0 ? [`lavar ${joinPt(washed)} com alta pressão`] : []),
  ].join(" e ");
}

/** The `orcamento` text: greeting, what is installed or washed, the total and the slots. */
export function quoteMessagePt(
  name: string,
  items: readonly QuotePhrase[],
  totalCents: number,
  slotsPt: string,
) {
  return (
    `Olá, ${greetingName(name)}! Segue o orçamento da Casa Prumo para ${quoteWorksPt(items)}: ` +
    `${formatMoney(totalCents)}. O PDF com os detalhes está no link abaixo. ` +
    `Posso reservar ${slotsPt} para você?`
  );
}

/** True when the message names this total exactly as the PDF prints it. */
export function messageNamesTotal(message: string, totalCents: number): boolean {
  // Any kind of space between "R$" and the amount counts (formatMoney uses a no-break space).
  const flat = (s: string) => s.replace(/\s/g, " ");
  return flat(message).includes(flat(formatMoney(totalCents)));
}

/** The message and the PDF link the client receives. */
export function withPdfLink(message: string, link: string): string {
  return `${message.trim()}\n\n${link}`;
}

/**
 * wa.me link to the client's number with the text filled in; the owner sends
 * it in WhatsApp. Without a number (`null`), WhatsApp asks whom to send to.
 */
export function waMeLink(phoneE164: string, text: string): string {
  const digits = phoneE164.replace(/\D/g, "");
  if (digits.length < 8) throw new Error("waMeLink needs the client's full phone number");
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
