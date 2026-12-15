"use client";

import { useState } from "react";
import { useLocale } from "next-intl";
import type { Locale } from "@/i18n/config";
import type { QuoteSource } from "./data";
import { calculateQuote, estimateMargin, suggestUpsells, type QuoteInput } from "./calc";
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

/** Quote state for one order: seed → saved draft → unsaved edits, priced with the company settings. */
export function useQuote(source: QuoteSource) {
  const { id } = source;
  const [weekStep] = useActivePriceStep();
  const list = usePriceList();
  const [company] = useCompanySettings();
  const ctx = withCompanyTravel(getQuoteContext(source, weekStep), company);
  const settings = toPricingSettings(company);
  const locale = useLocale() as Locale;
  const [saved, save] = useSavedDraft(id);
  const [edited, setEdited] = useState<QuoteDraft | null>(null);
  const draft = edited ?? saved ?? initialDraft(ctx.seed);

  const input = inputFor(ctx, draft);
  const totals = calculateQuote(input, settings, list);
  const margin = estimateMargin(
    { totals, travelCostCents: ctx.seed.travel.costCents, adCostCents: ctx.seed.adCostCents },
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

  const update = (patch: Partial<QuoteDraft>) => setEdited({ ...draft, ...patch });

  return {
    ctx,
    settings,
    list,
    locale,
    draft,
    totals,
    margin,
    upsells,
    message,
    update,
    save: () => save(draft),
  };
}
