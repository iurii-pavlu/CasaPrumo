"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { StatusChip } from "@/components/blocks/status-chip";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { LedgerEntry, UnmatchedPix } from "@/demo/finance";
import type { Order } from "@/demo/types";
import { formatClock, formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useFinanceData } from "./finance-context";
import { matchCandidates, serverMatchCandidates, type MatchCandidate } from "./unmatched";

interface Props {
  pix: readonly UnmatchedPix[];
  ledger: readonly LedgerEntry[];
  /** Owner only; absent for read-only roles. Resolves when the match is done (or refused). */
  onMatch?: (pix: UnmatchedPix, candidate: MatchCandidate) => void | Promise<void>;
}

/**
 * Pix без заказа (S-14): payments the bank sent without a known charge. The
 * money is already income; matching only says which order it belongs to.
 */
export function PixTab({ pix, ledger, onMatch }: Props) {
  const t = useTranslations("finance");
  const tOrders = useTranslations("orders");
  const locale = useLocale();
  const { clients, orders, payments, onServer } = useFinanceData();
  const [matching, setMatching] = useState<UnmatchedPix | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const entryOf = (p: UnmatchedPix) => ledger.find((e) => e.id === p.ledgerEntryId);
  const open = pix.filter((p) => !p.resolvedAt);
  const resolved = pix.filter((p) => p.resolvedAt);
  const matchingEntry = matching ? entryOf(matching) : undefined;
  const candidates =
    matching && matchingEntry
      ? onServer
        ? serverMatchCandidates(matchingEntry.amountCents, matching.payerMasked, orders, clients, payments)
        : matchCandidates(matchingEntry.amountCents, matching.payerMasked, orders, clients, ledger)
      : [];
  const pickedCandidate = candidates.find((c) => c.order.number === picked);
  const clientName = (order: Order) => clients.find((c) => c.id === order.clientId)?.firstName ?? "";

  const close = () => {
    setMatching(null);
    setPicked(null);
  };

  return (
    <div className="flex flex-col gap-4">
      <Card className="gap-3 p-4" data-testid="pix-inbox">
        <CardLabel>{t("pix.label", { count: open.length })}</CardLabel>
        {open.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("pix.empty")}</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {open.map((p) => {
              const entry = entryOf(p);
              return (
                <li
                  key={p.id}
                  className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                  data-testid={`pix-row-${p.id}`}
                >
                  <div className="flex flex-col gap-0.5">
                    <span className="text-base font-semibold text-success tabular-nums">
                      +{entry ? formatMoney(entry.amountCents) : "—"}
                    </span>
                    <span className="text-sm">
                      {t("pix.payer", { payer: p.payerMasked })} · {formatDate(p.receivedAt)}{" "}
                      {formatClock(p.receivedAt)}
                    </span>
                    <span className="text-xs text-muted-foreground">{t(`pix.reasons.${p.reason}`)}</span>
                  </div>
                  {onMatch ? (
                    <Button size="sm" variant="outline" onClick={() => setMatching(p)}>
                      {t("pix.match")}
                    </Button>
                  ) : (
                    <StatusChip tone="amber">{t("pix.waiting")}</StatusChip>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">{t("pix.footnote")}</p>
      </Card>

      {resolved.length > 0 && (
        <Card className="gap-3 p-4" data-testid="pix-resolved">
          <CardLabel>{t("pix.resolvedLabel")}</CardLabel>
          <ul className="flex flex-col gap-2 text-sm">
            {resolved.map((p) => {
              const entry = entryOf(p);
              return (
                <li key={p.id} className="flex flex-wrap justify-between gap-2">
                  <span>
                    {t("pix.payer", { payer: p.payerMasked })} →{" "}
                    {/* A Pix on no order sent back in full (S1) is settled with no order. */}
                    {entry?.orderNumber ?? t("pix.returned")}
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    {entry ? formatMoney(entry.amountCents) : "—"} ·{" "}
                    {t(entry?.orderNumber ? "pix.resolvedOn" : "pix.returnedOn", {
                      date: formatDate(p.resolvedAt!),
                    })}
                  </span>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {onMatch && (
        <Drawer
          open={matching !== null}
          onOpenChange={(next) => !next && close()}
          title={t("pix.matchTitle", {
            amount: matchingEntry ? formatMoney(matchingEntry.amountCents) : "",
            payer: matching?.payerMasked ?? "",
          })}
          description={t("pix.matchDescription")}
        >
          {matching && matchingEntry && (
            <form
              className="flex flex-col gap-3"
              data-testid="pix-match-form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!pickedCandidate || saving) return;
                setSaving(true);
                try {
                  await onMatch(matching, pickedCandidate);
                } finally {
                  setSaving(false);
                  close();
                }
              }}
            >
              {candidates.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("pix.noCandidates")}</p>
              ) : (
                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-1 text-sm font-medium">{t("pix.pickOrder")}</legend>
                  {candidates.map((c) => (
                    <label
                      key={c.order.number}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-start gap-3 rounded-md border p-3 text-sm",
                        picked === c.order.number && "border-primary bg-surface",
                      )}
                    >
                      <input
                        type="radio"
                        name="order"
                        value={c.order.number}
                        checked={picked === c.order.number}
                        onChange={() => setPicked(c.order.number)}
                        className="mt-1 size-4"
                      />
                      <span className="flex flex-1 flex-col gap-0.5">
                        <span className="font-medium">
                          {c.order.number} · {clientName(c.order)}
                          {c.initialMatches && (
                            <span className="ml-2">
                              <StatusChip tone="green">{t("pix.initialMatch")}</StatusChip>
                            </span>
                          )}
                        </span>
                        <span className="text-muted-foreground">
                          {c.order.title[locale]} · {tOrders(`status.${c.order.status}`)}
                        </span>
                        <span className="tabular-nums">
                          {t("pix.owed", {
                            remaining: formatMoney(c.remainingCents),
                            total: formatMoney(c.totalCents),
                          })}
                        </span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
              {pickedCandidate && (
                <p className="rounded-md bg-surface p-2 text-sm" data-testid="pix-match-after">
                  {pickedCandidate.remainingCents === matchingEntry.amountCents
                    ? t("pix.afterFull", { number: pickedCandidate.order.number })
                    : t("pix.afterPartial", {
                        number: pickedCandidate.order.number,
                        paid: formatMoney(pickedCandidate.paidCents + matchingEntry.amountCents),
                        remaining: formatMoney(pickedCandidate.remainingCents - matchingEntry.amountCents),
                      })}
                </p>
              )}
              {onServer && <p className="text-xs text-muted-foreground">{t("pix.qrNote")}</p>}
              <div className="flex gap-2">
                <Button type="submit" size="touch" className="flex-1" disabled={!pickedCandidate || saving}>
                  {pickedCandidate
                    ? t("pix.confirm", { number: pickedCandidate.order.number })
                    : t("pix.confirmEmpty")}
                </Button>
                <Button type="button" variant="outline" size="touch" onClick={close}>
                  {t("add.cancel")}
                </Button>
              </div>
            </form>
          )}
        </Drawer>
      )}
    </div>
  );
}
