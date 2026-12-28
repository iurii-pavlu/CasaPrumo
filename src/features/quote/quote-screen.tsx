"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronLeft, Minus, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { useDemoRole } from "@/components/shell/demo-role";
import { ReadOnlyNote, useCanEdit } from "@/components/shell/module-access";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { QuoteItem } from "@/demo/quotes";
import { formatBp } from "@/features/settings/company-logic";
import { formatDate, localDateOf } from "@/lib/dates";
import { formatMoney, formatMoneyWhole } from "@/lib/format";
import { canSeeMargin } from "@/lib/permissions";
import { AddItemSheet } from "./add-item-sheet";
import { AreaInput } from "./area-input";
import { ClientCard, MarginCard } from "./side-cards";
import { useQuote, weekdayName, type QuoteSaveResult } from "./use-quote";
import { openSentQuoteChatAction, type OpenQuoteChatResult, type QuoteSendActionResult } from "./actions";
import type { QuoteSource } from "./data";
import { whatsappLink } from "./model";
import { findServiceIn } from "./price-list";
import { usePriceLabel } from "./use-price-label";

const chip =
  "inline-flex min-h-9 items-center rounded-lg border border-border-strong bg-card px-3 text-[13px] text-ink-soft hover:bg-surface aria-pressed:border-primary aria-pressed:bg-accent-soft aria-pressed:text-primary";

/** Refusals of a draft save or a send with their own words; any other shows its code (B-17a, B-17b). */
const knownRefusals = [
  "ORDER_CLOSED",
  "ORDER_NOT_FOUND",
  "PRICE_STEP_NOT_ACTIVE",
  "SERVICE_INACTIVE",
  "SERVICE_NOT_FOUND",
  "QUOTE_TOO_LARGE",
  "SETTINGS_INVALID",
  "QUOTE_OUTDATED",
  "QUOTE_MESSAGE_TOTAL",
  "QUOTE_EMPTY",
  "QUOTE_CHANGED",
  "QUOTE_EXPIRED",
  "QUOTE_ALREADY_SENT",
  "PDF_FILE_MISSING",
  "QUOTE_TOTALS_MISMATCH",
] as const;
const isKnownRefusal = (code: string): code is (typeof knownRefusals)[number] =>
  (knownRefusals as readonly string[]).includes(code);

/** Quote calculator, S-10 (docs/03_screens.md, docs/mockups/Quote.dc.html). */
export function QuoteScreen({ source }: { source: QuoteSource }) {
  const { id } = source;
  const t = useTranslations("quote");
  const tCities = useTranslations("cities");
  const [role] = useDemoRole();
  // Orders left view only for this person (B-12c): the quote is shown, nothing on it is offered to change.
  const canEdit = useCanEdit("orders");
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const q = useQuote(source);
  const { ctx, settings, locale, draft, totals, update, sent } = q;
  const { client, order, seed } = ctx;
  const isB2B = client.channel === "B2B";
  const money = formatMoneyWhole;
  const priceLabel = usePriceLabel();
  const target = settings.targetTicketCents;
  const hasItems = draft.items.length > 0;

  const itemName = (item: QuoteItem, serviceName: string) =>
    item.note ? `${serviceName}, ${item.note[locale]}` : serviceName;

  const setItems = (items: QuoteItem[]) => update({ items });
  const changeQty = (index: number, delta: number) =>
    setItems(draft.items.map((it, i) => (i === index ? { ...it, qty: Math.max(1, it.qty + delta) } : it)));
  const setQty = (index: number, qty: number) =>
    setItems(draft.items.map((it, i) => (i === index ? { ...it, qty } : it)));
  const removeItem = (index: number) => setItems(draft.items.filter((_, i) => i !== index));
  const addService = (serviceId: string) => {
    const existing = draft.items.findIndex((i) => i.serviceId === serviceId && !i.note);
    if (existing >= 0) {
      // An area is typed in its line: picking the service again must not add a square metre.
      if (!findServiceIn(q.list, serviceId)?.perSquareMeter) changeQty(existing, 1);
    } else setItems([...draft.items, { serviceId, qty: 1 }]);
  };
  const mods = draft.modifiers;
  // High ceiling and porcelain are about installing indoors: a quote of washing only has neither (B-50).
  const onlyWashing = hasItems && totals.lines.every((l) => l.service.washing);
  const setMods = (patch: Partial<typeof mods>) => update({ modifiers: { ...mods, ...patch } });

  /**
   * Saves and tells what happened: the saved quote and its total, `repriced`
   * when the server's total differs from the screen (its total is the one
   * kept), or false. `holdBusy` keeps the buttons off for a send that follows.
   */
  const runSave = async (
    quiet = false,
    holdBusy = false,
  ): Promise<{ repriced: boolean; quoteId?: string; totalCents?: number } | false> => {
    setSaving(true);
    let result: QuoteSaveResult;
    try {
      result = await q.save();
    } catch {
      result = { status: "error" };
    } finally {
      if (!holdBusy) setSaving(false);
    }
    switch (result.status) {
      case "device":
        if (!quiet) toast.success(t("draftSaved"));
        return { repriced: false };
      case "ok":
        // The server priced the draft from the database; when it differs from the screen, its total is the one kept.
        if (result.totalCents !== totals.totalCents) {
          toast.warning(t("pricesUpdated", { total: money(result.totalCents) }));
          return { repriced: true, quoteId: result.quoteId, totalCents: result.totalCents };
        }
        if (!quiet) toast.success(result.changed ? t("draftSavedServer") : t("draftUnchanged"));
        return { repriced: false, quoteId: result.quoteId, totalCents: result.totalCents };
      case "refused":
        refused(result.code, result.details);
        return false;
      case "forbidden":
        toast.error(t("saveForbidden"));
        return false;
      case "signed_out":
        toast.error(t("saveSignedOut"));
        return false;
      default:
        toast.error(t("saveFailed"));
        return false;
    }
  };

  const refused = (code: string, details?: Record<string, unknown>) => {
    const total = typeof details?.totalCents === "number" ? formatMoney(details.totalCents) : "";
    toast.error(isKnownRefusal(code) ? t(`refused.${code}`, { total }) : t("refusedOther", { code }));
  };

  const saveDraft = () => void runSave();

  /** With the database: the draft is saved, then its PDF opens from the server (B-16) in a new tab. */
  const openServerPdf = async () => {
    // Opened now, while the tap still counts, so the browser does not block it after the save.
    const tab = window.open("about:blank", "_blank");
    if (await runSave(true)) {
      if (tab) tab.location.href = `/api/quotes/${id}/pdf`;
      else window.open(`/api/quotes/${id}/pdf`, "_self");
    } else tab?.close();
  };

  /**
   * With the database (B-17b): the draft is saved, then, if the client sees the
   * total on the screen, the server marks it sent and the WhatsApp chat opens
   * with the text and the PDF link; the owner sends it in WhatsApp.
   */
  const sendFromServer = async () => {
    // Opened now, while the tap still counts, so the browser does not block it after the save.
    const tab = window.open("about:blank", "_blank");
    let result: QuoteSendActionResult | null = null;
    try {
      const saved = await runSave(true, true);
      // A new total is shown first: nothing goes out until the owner has seen it.
      if (!saved || saved.repriced || !saved.quoteId || saved.totalCents === undefined) {
        tab?.close();
        return;
      }
      // The server sends this quote at this total, or refuses if either changed meanwhile.
      result = await q.send({ quoteId: saved.quoteId, totalCents: saved.totalCents });
    } catch {
      result = null;
    } finally {
      setSaving(false);
    }
    if (result?.status === "ok") {
      if (tab) tab.location.href = result.waLink;
      else window.open(result.waLink, "_self");
      toast.success(result.alreadySent ? t("sentBefore") : t("sentOpened"), {
        description: t("sentValidUntil", { date: formatDate(localDateOf(result.validUntil)) }),
      });
      return;
    }
    tab?.close();
    notOpened(result);
  };

  /** Why no chat opened, in words. */
  const notOpened = (result: QuoteSendActionResult | OpenQuoteChatResult | null) => {
    if (result?.status === "refused") refused(result.code, result.details);
    else if (result?.status === "forbidden") toast.error(t("saveForbidden"));
    else if (result?.status === "signed_out") toast.error(t("saveSignedOut"));
    else if (result?.status === "storage_off") toast.error(t("sendStorageOff"));
    else toast.error(t("sendFailed"));
  };

  /** The sent quote's chat again (C-29): the server builds the link for the client's phone of this moment. */
  const openSentChat = async (quoteId: string) => {
    // Opened now, while the tap still counts, so the browser does not block it after the answer.
    const tab = window.open("about:blank", "_blank");
    setSaving(true);
    const result = await openSentQuoteChatAction(id, quoteId).catch(() => null);
    setSaving(false);
    if (result?.status === "ok") {
      if (tab) tab.location.href = result.waLink;
      else window.open(result.waLink, "_self");
      return;
    }
    tab?.close();
    notOpened(result);
  };

  const sendWhatsApp = async () => {
    if (q.onServer) return sendFromServer();
    if (!(await runSave(true))) return;
    toast(t("waReady"), {
      description: [
        t("waPrototype", { link: `${whatsappLink(q.message).slice(0, 60)}…` }),
        draft.followUp ? t("followUpsPlanned") : null,
      ]
        .filter(Boolean)
        .join(" · "),
    });
  };

  const travelLabel = t("travelRow", {
    city: tCities(seed.travel.cityId),
    weekday: weekdayName(seed.travel.date, locale),
  });
  const extraRows = [
    mods.highCeiling &&
      !onlyWashing && {
        label: t("highCeilingRow", { pct: formatBp(settings.highCeilingBp) }),
        sum: totals.highCeilingCents,
      },
    mods.porcelainPoints > 0 &&
      !onlyWashing && {
        label: t("porcelainRow", { points: mods.porcelainPoints }),
        sum: totals.porcelainCents,
      },
    mods.urgent && { label: t("urgentRow", { pct: formatBp(settings.urgentBp) }), sum: totals.urgentCents },
    totals.minimumTopUpCents > 0 && {
      label: t("minimumTopUpRow", { min: money(settings.washingMinimumCents) }),
      sum: totals.minimumTopUpCents,
    },
    { label: travelLabel, sum: totals.travelFeeCents },
  ].filter((r): r is { label: string; sum: number } => Boolean(r));

  const warning =
    hasItems && totals.gapToTargetCents > 0
      ? t("belowTarget", {
          total: money(totals.totalCents),
          target: money(target),
          gap: money(totals.gapToTargetCents),
        })
      : null;

  return (
    <div className="flex flex-col gap-4 pb-36 md:pb-0" data-testid="quote-screen">
      <Link
        href="/orders"
        className="inline-flex min-h-8 items-center gap-1 self-start text-sm text-muted-foreground hover:text-ink"
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        {t("backToOrders")}
      </Link>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start">
        <section className="flex min-w-0 flex-col gap-4">
          <ReadOnlyNote page="orders" />
          {/* The whole draft is read-only when Orders is view only: inputs and buttons are disabled. */}
          <fieldset disabled={!canEdit} className="contents" data-testid="quote-editor">
            {/* Header */}
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-1">
                <CardLabel>{t("draftLabel")}</CardLabel>
                <h1 className="text-xl font-bold md:text-2xl">
                  {t("heading", { client: client.firstName, title: seed.title[locale] })}
                </h1>
                <span className="text-[13px] text-muted-foreground">
                  {t("meta", {
                    city: tCities(order.cityId),
                    source: order.source[locale],
                    days: settings.validityDays,
                  })}
                </span>
              </div>
              <span
                className="rounded-full bg-[#EEF0F2] px-3 py-1 text-xs font-semibold text-ink"
                data-testid="price-step"
              >
                {isB2B ? t("b2bPrices") : t("priceStepChip", { step: t(`priceSteps.${seed.priceStep}`) })}
              </span>
            </div>

            {sent && (
              <div
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-border bg-accent-soft px-4 py-3 text-[13px] text-ink"
                role="status"
                data-testid="quote-sent"
              >
                <span>
                  {t("sentState", {
                    total: formatMoney(sent.totalCents),
                    sent: formatDate(localDateOf(sent.sentAt)),
                    until: formatDate(localDateOf(sent.validUntil)),
                  })}
                </span>
                {sent.hasChat && canEdit && (
                  <button
                    type="button"
                    onClick={() => void openSentChat(sent.quoteId)}
                    disabled={saving}
                    className="font-semibold text-primary underline-offset-2 hover:underline"
                    data-testid="quote-sent-chat"
                  >
                    {t("sentOpenChat")}
                  </button>
                )}
              </div>
            )}

            {q.stepMoved && (
              <div
                className="rounded-xl border border-[#E8C27A] bg-warning-soft px-4 py-3 text-[13px] text-[#5C3B00]"
                role="status"
                data-testid="quote-step-moved"
              >
                {t("stepMoved", {
                  from: t(`priceSteps.${q.stepMoved.from}`),
                  to: t(`priceSteps.${q.stepMoved.to}`),
                })}
              </div>
            )}

            {/* Items */}
            <Card className="gap-0 py-0">
              <table className="w-full text-sm">
                <thead className="hidden text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase md:table-header-group">
                  <tr className="border-b border-border">
                    <th scope="col" className="px-4 py-3 text-left font-semibold">
                      {t("colService")}
                    </th>
                    <th scope="col" className="w-32 px-2 py-3 text-center font-semibold">
                      {t("colQty")}
                    </th>
                    <th scope="col" className="w-24 px-2 py-3 text-right font-semibold">
                      {t("colPrice")}
                    </th>
                    <th scope="col" className="w-24 px-4 py-3 text-right font-semibold">
                      {t("colSum")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {totals.lines.map((line, index) => {
                    const name = itemName(line.item, line.service.name[locale]);
                    return (
                      <tr
                        key={`${line.item.serviceId}-${index}`}
                        className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 border-b border-border px-4 py-3 md:table-row md:p-0"
                        data-testid="quote-line"
                      >
                        <th scope="row" className="text-left font-normal md:px-4 md:py-3">
                          <span className="flex items-start gap-1">
                            <span className="flex-1">{name}</span>
                            <button
                              type="button"
                              onClick={() => removeItem(index)}
                              aria-label={t("removeItem", { name })}
                              className="-my-1 flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-surface hover:text-ink"
                            >
                              <X className="size-3.5" aria-hidden="true" />
                            </button>
                          </span>
                        </th>
                        <td className="row-span-2 self-center text-right font-semibold whitespace-nowrap tabular-nums md:hidden">
                          {money(line.sumCents)}
                        </td>
                        <td className="md:px-2 md:py-3">
                          <span className="flex items-center gap-1 md:justify-center">
                            {line.service.perSquareMeter ? (
                              <AreaInput
                                qty={line.item.qty}
                                name={name}
                                onChange={(qty) => setQty(index, qty)}
                              />
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => changeQty(index, -1)}
                                  disabled={line.item.qty <= 1}
                                  aria-label={t("qtyDecrease", { name })}
                                  className="flex size-8 items-center justify-center rounded-md border border-border-strong disabled:opacity-40"
                                >
                                  <Minus className="size-3.5" aria-hidden="true" />
                                </button>
                                <span className="w-6 text-center tabular-nums" data-testid="qty">
                                  {line.item.qty}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => changeQty(index, 1)}
                                  aria-label={t("qtyIncrease", { name })}
                                  className="flex size-8 items-center justify-center rounded-md border border-border-strong"
                                >
                                  <Plus className="size-3.5" aria-hidden="true" />
                                </button>
                              </>
                            )}
                            <span className="ml-2 text-xs text-muted-foreground md:hidden">
                              × {priceLabel(line.service, line.unitPriceCents)}
                            </span>
                          </span>
                        </td>
                        <td className="hidden px-2 py-3 text-right tabular-nums md:table-cell">
                          {priceLabel(line.service, line.unitPriceCents)}
                        </td>
                        <td className="hidden px-4 py-3 text-right tabular-nums md:table-cell">
                          {money(line.sumCents)}
                        </td>
                      </tr>
                    );
                  })}
                  {extraRows.map((row) => (
                    <tr
                      key={row.label}
                      className="flex justify-between gap-3 border-b border-border px-4 py-3 text-ink-soft md:table-row md:p-0"
                    >
                      <th scope="row" className="text-left font-normal md:px-4 md:py-3">
                        {row.label}
                      </th>
                      <td className="hidden px-2 py-3 text-center md:table-cell">—</td>
                      <td className="hidden px-2 py-3 text-right md:table-cell">—</td>
                      <td className="text-right whitespace-nowrap tabular-nums md:px-4 md:py-3">
                        {money(row.sum)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
                <Button variant="dashed" size="sm" className="min-h-9" onClick={() => setAdding(true)}>
                  {t("addItem")}
                </Button>
                {!onlyWashing && (
                  <>
                    <button
                      type="button"
                      className={chip}
                      aria-pressed={mods.highCeiling}
                      onClick={() => setMods({ highCeiling: !mods.highCeiling })}
                    >
                      {t("modHighCeiling", { pct: formatBp(settings.highCeilingBp) })}
                    </button>
                    <button
                      type="button"
                      className={chip}
                      aria-pressed={mods.porcelainPoints > 0}
                      onClick={() => setMods({ porcelainPoints: mods.porcelainPoints > 0 ? 0 : 1 })}
                    >
                      {t("modPorcelain", { price: money(settings.porcelainPerPointCents) })}
                    </button>
                    {mods.porcelainPoints > 0 && (
                      <span
                        className="inline-flex items-center gap-1 text-[13px]"
                        role="group"
                        aria-label={t("porcelainPoints")}
                      >
                        <button
                          type="button"
                          aria-label={t("fewer")}
                          onClick={() => setMods({ porcelainPoints: Math.max(1, mods.porcelainPoints - 1) })}
                          className="flex size-8 items-center justify-center rounded-md border border-border-strong"
                        >
                          <Minus className="size-3.5" aria-hidden="true" />
                        </button>
                        <span className="w-5 text-center tabular-nums">{mods.porcelainPoints}</span>
                        <button
                          type="button"
                          aria-label={t("more")}
                          onClick={() => setMods({ porcelainPoints: mods.porcelainPoints + 1 })}
                          className="flex size-8 items-center justify-center rounded-md border border-border-strong"
                        >
                          <Plus className="size-3.5" aria-hidden="true" />
                        </button>
                      </span>
                    )}
                  </>
                )}
                <button
                  type="button"
                  className={chip}
                  aria-pressed={mods.urgent}
                  onClick={() => setMods({ urgent: !mods.urgent })}
                >
                  {t("modUrgent", { pct: formatBp(settings.urgentBp) })}
                </button>
              </div>

              <div className="hidden items-center justify-between px-4 py-4 md:flex">
                <span className="flex items-center gap-2 text-[15px] font-semibold">
                  {t("totalForClient")}
                  <DiscussButton topic={t("discussTotal", { total: money(totals.totalCents) })} />
                </span>
                <span className="text-[28px] font-bold tabular-nums" data-testid="quote-total">
                  {money(totals.totalCents)}
                </span>
              </div>
            </Card>

            {/* Target ticket */}
            {warning && (
              <div
                className="flex flex-col gap-2 rounded-xl border border-[#E8C27A] bg-warning-soft px-4 py-3 text-[13px] text-[#5C3B00]"
                data-testid="target-warning"
              >
                <b className="font-semibold">{warning}</b>
                {q.upsells.length > 0 && (
                  <>
                    <span>{t("upsellIntro")}</span>
                    <div className="flex flex-wrap gap-2">
                      {q.upsells.map((u) => (
                        <button
                          key={u.service.id}
                          type="button"
                          onClick={() => setItems(u.items)}
                          className="min-h-9 rounded-lg border border-[#E8C27A] bg-card px-3 text-left text-[13px] text-[#5C3B00] hover:bg-[#FFF9EE]"
                        >
                          {u.service.combo
                            ? t("upsellCombo", { name: u.service.name[locale], price: money(u.priceCents) })
                            : t("upsellAddOn", {
                                name: u.service.name[locale],
                                price: money(u.priceCents),
                                total: money(u.totalAfterCents),
                              })}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
            {hasItems && !warning && (
              <div
                className="rounded-xl bg-success-soft px-4 py-3 text-[13px] font-semibold text-success-ink"
                data-testid="target-met"
              >
                {t("targetMet", { total: money(totals.totalCents), target: money(target) })}
              </div>
            )}

            {/* Message */}
            <Card className="gap-3 px-4 py-4">
              <div className="flex items-center justify-between gap-2">
                <CardLabel id="quote-message-label">{t("messageLabel")}</CardLabel>
                {draft.message !== null && (
                  <button
                    type="button"
                    onClick={() => update({ message: null })}
                    className="text-xs text-primary hover:underline"
                  >
                    {t("messageReset")}
                  </button>
                )}
              </div>
              <textarea
                aria-labelledby="quote-message-label"
                lang="pt-BR"
                value={q.message}
                onChange={(e) => update({ message: e.target.value })}
                rows={3}
                className="field-sizing-content min-h-24 w-full resize-y rounded-lg bg-surface px-3 py-2.5 text-base leading-relaxed md:text-sm"
              />
              <label className="flex min-h-8 items-center gap-2.5 text-[13px]">
                <input
                  type="checkbox"
                  checked={draft.followUp}
                  onChange={(e) => update({ followUp: e.target.checked })}
                  className="size-4 accent-primary"
                />
                {t("followUp")}
              </label>
              {!hasItems && (
                <p className="text-[13px] text-warning" role="status">
                  {t("emptyItems")}
                </p>
              )}
              {canEdit && (
                <div className="flex flex-wrap gap-2">
                  {q.onServer ? (
                    <Button
                      variant="outline"
                      className="min-h-10"
                      disabled={!hasItems || saving}
                      onClick={() => void openServerPdf()}
                      data-testid="quote-pdf"
                    >
                      {t("pdf")}
                    </Button>
                  ) : (
                    <Button variant="outline" asChild className="min-h-10">
                      <Link href={`/print/quote/${id}`} target="_blank" onClick={() => void q.save()}>
                        {t("pdf")}
                      </Link>
                    </Button>
                  )}
                  <Button
                    variant="whatsapp"
                    className="hidden min-h-10 font-semibold md:inline-flex"
                    disabled={!hasItems || saving}
                    onClick={() => void sendWhatsApp()}
                  >
                    {t("sendWhatsApp")}
                  </Button>
                  <Button
                    variant="outline"
                    className="hidden min-h-10 md:inline-flex"
                    disabled={saving}
                    onClick={saveDraft}
                  >
                    {t("saveDraft")}
                  </Button>
                </div>
              )}
            </Card>
          </fieldset>
        </section>

        <aside className="flex flex-col gap-4">
          {canSeeMargin(role) && <MarginCard quote={q} />}
          <ClientCard client={client} order={order} locale={locale} />
        </aside>
      </div>

      {/* Phone: total, warning and the two main actions stay at the bottom. */}
      <div
        className="fixed inset-x-0 bottom-[calc(3.4rem+max(0.5rem,env(safe-area-inset-bottom)))] z-20 flex flex-col gap-2 border-t border-border bg-card px-4 pt-3 pb-3 shadow-[0_-6px_16px_rgba(16,28,40,0.08)] md:hidden"
        data-testid="quote-sticky"
      >
        <div className="flex items-center justify-between">
          <span className="text-sm font-semibold">{t("totalForClient")}</span>
          <span className="text-2xl font-bold tabular-nums">{money(totals.totalCents)}</span>
        </div>
        {warning && <span className="text-xs font-semibold text-warning">{warning}</span>}
        {canEdit && (
          <>
            {/* Leaves room for the round chat button on the right. */}
            <div className="flex w-[calc(100%-4.5rem)] gap-2">
              <Button
                variant="whatsapp"
                size="touch"
                className="min-w-0 flex-1 basis-0 px-3 text-sm whitespace-normal"
                disabled={!hasItems || saving}
                onClick={() => void sendWhatsApp()}
              >
                {t("sendShort")}
              </Button>
              <Button
                variant="outline"
                size="touch"
                className="flex-1 px-3 text-sm font-semibold"
                disabled={saving}
                onClick={saveDraft}
              >
                {t("saveShort")}
              </Button>
            </div>
          </>
        )}
      </div>

      <AddItemSheet
        open={adding}
        onOpenChange={setAdding}
        onPick={addService}
        channel={client.channel}
        priceStep={seed.priceStep}
        locale={locale}
      />
    </div>
  );
}
