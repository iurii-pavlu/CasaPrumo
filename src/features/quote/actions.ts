"use server";

/**
 * Server actions of the quote screen (S-10, B-17a). With the database the
 * draft is saved to `quotes` by the quote service: prices come from the
 * database (never from the screen), the newest draft of the order is changed
 * or a new one started, and the save is journalled in the same transaction.
 * In the demo the action answers "demo" and the screen keeps the draft on
 * the device, as in Phase A. Only a status and the saved total come back.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { priceStepCode } from "@/db/schema/enums";
import { QUOTE_LIMITS } from "@/lib/quote-engine";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import {
  QuoteError,
  saveOrderQuoteDraftAudited,
  serviceIdsByCode,
  type QuoteErrorCode,
} from "@/server/quotes";
import { quotePdfRuntime } from "@/server/quotes/pdf/runtime";
import { openSentQuoteChat, sendQuote } from "@/server/quotes/send";
import { appDb, dataSource } from "@/server/repositories";

export type QuoteSaveActionResult =
  | { status: "ok"; changed: boolean; quoteId: string; totalCents: number }
  | { status: "refused"; code: QuoteErrorCode; details: Record<string, unknown> }
  | { status: "demo" | "signed_out" | "forbidden" | "error" };

// What the screen sends: its draft as it shows it, bounded; the prices are not part of it.
const draftInput = z
  .object({
    priceStep: z.enum(priceStepCode.enumValues),
    items: z
      .array(
        z
          .object({
            serviceId: z.string().min(1).max(60),
            qty: z.int().min(1).max(QUOTE_LIMITS.maxQty),
            note: z.string().max(200).nullish(),
            ptPhrase: z.string().max(300).nullish(),
          })
          .strict(),
      )
      .max(QUOTE_LIMITS.maxItems),
    modifiers: z
      .object({
        highCeiling: z.boolean(),
        porcelainPoints: z.int().min(0).max(QUOTE_LIMITS.maxPorcelainPoints),
        urgent: z.boolean(),
      })
      .strict(),
    followUp: z.boolean(),
    message: z.string().max(1000).nullable(),
  })
  .strict();

export type QuoteDraftActionInput = z.input<typeof draftInput>;

const blankToNull = (value: string | null | undefined) => (value?.trim() ? value.trim() : null);

/** «Сохранить черновик» (and before the PDF): `id` is the order number without "#". */

export async function saveQuoteDraftAction(
  id: string,
  draft: QuoteDraftActionInput,
): Promise<QuoteSaveActionResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("orders", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return { status: "signed_out" };

  const input = draftInput.safeParse(draft);
  if (!/^\d{1,9}$/.test(id) || !input.success) return { status: "error" };
  const { priceStep, items, modifiers, followUp, message } = input.data;

  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    // Service ids by code (the price list is the same for everyone; prices are read again when saving).
    const ids = await serviceIdsByCode(
      db,
      items.map((i) => i.serviceId),
    );
    const saved = await saveOrderQuoteDraftAudited(db, context, viewer.personId, {
      orderNumber: Number(id),
      priceStep,
      items: items.map((i) => ({
        serviceId: ids.get(i.serviceId)!,
        qty: i.qty,
        note: blankToNull(i.note),
        ptPhrase: blankToNull(i.ptPhrase),
      })),
      modifiers,
      clientMessage: blankToNull(message),
      followUp,
    });
    return { status: "ok", changed: saved.changed, quoteId: saved.quoteId, totalCents: saved.totalCents };
  } catch (error) {
    if (error instanceof QuoteError) {
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      return { status: "refused", code: error.code, details: error.details };
    }
    console.error("[quote] draft save failed:", errorLabel(error));
    return { status: "error" };
  }
}

export type QuoteSendActionResult =
  | { status: "ok"; waLink: string; totalCents: number; validUntil: string; alreadySent: boolean }
  | { status: "refused"; code: QuoteErrorCode; details: Record<string, unknown> }
  | { status: "demo" | "signed_out" | "forbidden" | "storage_off" | "error" };

/**
 * Sends the order's saved quote (B-17b): the server checks today's prices,
 * takes the PDF, marks the quote sent and prepares the WhatsApp chat; the
 * screen opens the wa.me link and the owner sends it in WhatsApp.
 */
// The quote the screen saved and the total it showed: the server sends exactly that, or refuses.
const sendInput = z.object({ quoteId: z.uuid(), totalCents: z.number().int().nonnegative() }).strict();

export async function sendQuoteAction(id: string, expected: unknown): Promise<QuoteSendActionResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("orders", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  if (!viewer) return { status: "signed_out" };
  const shown = sendInput.safeParse(expected);
  if (!/^\d{1,9}$/.test(id) || !shown.success) return { status: "error" };

  try {
    const deps = await quotePdfRuntime();
    if (!deps) return { status: "storage_off" };
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const sent = await sendQuote(deps, context, viewer.personId, Number(id), shown.data);
    return {
      status: "ok",
      waLink: sent.waLink,
      totalCents: sent.totalCents,
      validUntil: sent.validUntil.toISOString(),
      alreadySent: sent.alreadySent,
    };
  } catch (error) {
    if (error instanceof QuoteError) {
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      return { status: "refused", code: error.code, details: error.details };
    }
    console.error("[quote] send failed:", errorLabel(error));
    return { status: "error" };
  }
}

export type OpenQuoteChatResult =
  | { status: "ok"; waLink: string }
  | { status: "refused"; code: QuoteErrorCode; details: Record<string, unknown> }
  | { status: "demo" | "signed_out" | "forbidden" | "error" };

/**
 * «Открыть чат WhatsApp» on a quote already sent (C-29): the text of that
 * send, in a chat with the client's phone of this moment.
 */
export async function openSentQuoteChatAction(id: string, quoteId: string): Promise<OpenQuoteChatResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("orders", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  if (!viewer) return { status: "signed_out" };
  if (!/^\d{1,9}$/.test(id) || !z.uuid().safeParse(quoteId).success) return { status: "error" };
  try {
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const chat = await openSentQuoteChat(await appDb(), context, viewer.personId, Number(id), quoteId);
    return { status: "ok", waLink: chat.waLink };
  } catch (error) {
    if (error instanceof QuoteError) {
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      return { status: "refused", code: error.code, details: error.details };
    }
    console.error("[quote] opening the sent chat failed:", errorLabel(error));
    return { status: "error" };
  }
}
