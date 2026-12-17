"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "next-intl";
import type { Locale } from "@/i18n/config";
import type { QuoteSource } from "./data";
import { calculateQuote, suggestUpsells, tryEstimateMargin, type QuoteInput } from "./calc";
import { B2B_STEP } from "@/lib/quote-engine";
import { toPricingSettings } from "@/features/settings/company-logic";
import { useCompanySettings } from "@/features/settings/use-company-settings";
import {
  clientMessage,
  getQuoteContext,
  initialDraft,
  withCompanyTravel,
  type QuoteContext,
  type QuoteDraft,
} from "./model";
import { usePriceList } from "./price-list-context";
import { useActivePriceStep } from "./use-active-price-step";
import { useSavedDraft } from "./use-saved-draft";
import {
  saveQuoteDraftAction,
  sendQuoteAction,
  type QuoteSaveActionResult,
  type QuoteSendActionResult,
} from "./actions";

/** What saving answered: the database's answer, or "device" when the draft stays on this device (demo). */
export type QuoteSaveResult = QuoteSaveActionResult | { status: "device" };

/** Weekday of an ISO date in São Paulo, e.g. "понедельник", "segunda-feira". */
export function weekdayName(isoDate: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "America/Sao_Paulo" }).format(
    new Date(`${isoDate}T15:00:00Z`),
  );
}

export function inputFor(ctx: QuoteContext, draft: QuoteDraft): QuoteInput {
  return {
    channel: ctx.client.channel,
    priceStep: ctx.seed.priceStep,
    items: draft.items,
    modifiers: draft.modifiers,
    travelFeeCents: ctx.seed.travel.feeCents,
  };
}

/**
 * Quote state for one order: seed → saved draft → unsaved edits, priced with
 * the company settings. With the database (`source.server`, B-17a) the saved
 * draft is the one in `quotes` and saving goes to the server, which prices it
 * again from the database; in the demo it stays on this device.
 */
export function useQuote(source: QuoteSource) {
  const { id } = source;
  const router = useRouter();
  const [weekStep] = useActivePriceStep();
  const list = usePriceList();
  const [company] = useCompanySettings();
  const server = source.server;
  const base = getQuoteContext(source, weekStep);
  // A draft whose price-test step ended is priced at the week's step; saving moves it there.
  const stepMoved =
    server?.draft?.stepEnded && base.client.channel !== "B2B" && base.seed.priceStep !== weekStep
      ? { from: base.seed.priceStep, to: weekStep }
      : null;
  const ctx = withCompanyTravel(
    stepMoved ? { ...base, seed: { ...base.seed, priceStep: weekStep } } : base,
    company,
  );
  const settings = toPricingSettings(company);
  const locale = useLocale() as Locale;
  const [deviceDraft, saveOnDevice] = useSavedDraft(id);
  // Edits belong to the source they were made on: once a save reloads it from the server, they are in it.
  const [edit, setEdit] = useState<{ on: QuoteSource; draft: QuoteDraft } | null>(null);
  const edited = edit?.on === source ? edit.draft : null;
  const saved: QuoteDraft | null = server
    ? source.saved && {
        ...initialDraft(ctx.seed),
        followUp: server.draft?.followUp ?? true,
        message: server.draft?.message ?? null,
      }
    : deviceDraft;
  const draft = edited ?? saved ?? initialDraft(ctx.seed);

  const input = inputFor(ctx, draft);
  const totals = calculateQuote(input, settings, list);
  // The database sends what the margin is made of only to the owner (B-19): null for anyone
  // else, so no margin is computed; absent in the demo, which uses the demo settings.
  const marginContext = source.margin;
  const margin =
    marginContext === null
      ? null
      : tryEstimateMargin(
          {
            totals,
            travelCostCents: ctx.seed.travel.costCents,
            adCostCents: ctx.seed.adCostCents,
            ...(marginContext && { context: marginContext }),
          },
          settings,
        );
  const upsells = suggestUpsells(input, settings, list);
  const generatedMessage = clientMessage(
    ctx.client.firstName,
    draft.items,
    totals.totalCents,
    ctx.seed.slotsPt,
    list,
  );
  const message = draft.message ?? generatedMessage;

  const update = (patch: Partial<QuoteDraft>) => setEdit({ on: source, draft: { ...draft, ...patch } });

  const save = async (): Promise<QuoteSaveResult> => {
    if (!server) {
      saveOnDevice(draft);
      return { status: "device" };
    }
    const result = await saveQuoteDraftAction(id, {
      // B2B clients are always priced at the B2B step on the server.
      priceStep: ctx.client.channel === "B2B" ? B2B_STEP : ctx.seed.priceStep,
      items: draft.items.map((i) => ({
        serviceId: i.serviceId,
        qty: i.qty,
        note: i.note?.["pt-BR"] ?? null,
        ptPhrase: i.ptPhrase ?? null,
      })),
      modifiers: draft.modifiers,
      followUp: draft.followUp,
      message: draft.message,
    });
    // The screen shows the saved draft again, as the database has it now.
    if (result.status === "ok") router.refresh();
    return result;
  };

  /** Sends the saved quote (B-17b): the server prepares the chat; null in the demo. */
  const send = async (saved: {
    quoteId: string;
    totalCents: number;
  }): Promise<QuoteSendActionResult | null> => {
    if (!server) return null;
    const result = await sendQuoteAction(id, saved);
    // The screen then shows the quote as sent.
    if (result.status === "ok") router.refresh();
    return result;
  };

  return {
    ctx,
    settings,
    list,
    locale,
    draft,
    totals,
    margin,
    marginContext: marginContext ?? undefined,
    /** The owner's margin could not be computed (a bad setting or input, B-19b): the card says so. */
    marginUnavailable: Boolean(source.marginUnavailable) || (marginContext !== null && margin === null),
    upsells,
    message,
    update,
    save,
    send,
    /** The quote shown was sent (B-17b): when, until when and its chat. */
    sent: server?.sent ?? null,
    /** True when the draft is kept in the database (B-17a). */
    onServer: Boolean(server),
    stepMoved,
  };
}
