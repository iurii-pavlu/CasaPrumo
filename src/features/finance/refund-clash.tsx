"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import type { RefundClash } from "./data";
import { matchClashAction, otherMoneyAction, type MoneyActionResult } from "./refund-actions";
import { clashPickError, firstPick, type ClashPickError } from "./refund-clash-form";

/**
 * S1e-2c, the owner with the database, on Finance → Операции: bank refunds that did not fit
 * beside the refunds already typed on their Pix (S1d-1) wait here for the owner's answer (S1d-5):
 * «Это мой возврат» (`matchClash`) or «Это другие деньги» (`bookClashAsOther`).
 */
export function RefundClashCard({ rows }: { rows: readonly RefundClash[] }) {
  const t = useTranslations("finance.clash");
  const [open, setOpen] = useState<{ clash: RefundClash; answer: "mine" | "other" } | null>(null);
  if (rows.length === 0) return null;
  return (
    <Card className="mb-3 gap-3 border-warning p-4" data-testid="refund-clashes">
      <CardLabel>{t("title")}</CardLabel>
      <p className="text-[13px] text-muted-foreground">{t("lead")}</p>
      <ul className="flex flex-col gap-2 text-sm">
        {rows.map((c) => (
          <li
            key={c.id}
            data-testid={`refund-clash-${c.id}`}
            className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 last:border-b-0 last:pb-0"
          >
            <span className="flex flex-col gap-0.5">
              <span className="font-medium">
                {t("row", {
                  amount: formatMoney(c.amountCents),
                  order: c.orderNumber ? t("onOrder", { number: c.orderNumber }) : t("noOrder"),
                  date: formatDate(c.detectedOn),
                })}
              </span>
              <span className="text-xs text-muted-foreground">
                {t("payment", { amount: formatMoney(c.paymentAmountCents), date: formatDate(c.paidOn) })}
              </span>
            </span>
            <span className="flex flex-wrap gap-2">
              <Button size="touch" variant="outline" onClick={() => setOpen({ clash: c, answer: "mine" })}>
                {t("mine")}
              </Button>
              <Button size="touch" variant="outline" onClick={() => setOpen({ clash: c, answer: "other" })}>
                {t("other")}
              </Button>
            </span>
          </li>
        ))}
      </ul>
      {open && (
        <ClashDrawer key={`${open.clash.id}-${open.answer}`} {...open} onClose={() => setOpen(null)} />
      )}
    </Card>
  );
}

const METHODS = ["cash", "card", "transfer", "pix"] as const;
/** The refund's method as the money form names it (the four of `payment_method`). */
function methodOf(method: string): (typeof METHODS)[number] {
  return (METHODS as readonly string[]).includes(method) ? (method as (typeof METHODS)[number]) : "pix";
}

function ClashDrawer({
  clash,
  answer,
  onClose,
}: {
  clash: RefundClash;
  answer: "mine" | "other";
  onClose: () => void;
}) {
  const t = useTranslations("finance.clash");
  const tMoney = useTranslations("finance.money");
  const router = useRouter();
  const [pick, setPick] = useState<string | null>(firstPick(clash));
  const [wasPix, setWasPix] = useState(false);
  const [error, setError] = useState<ClashPickError | null>(null);
  const [busy, setBusy] = useState(false);
  const amount = formatMoney(clash.amountCents);
  const picked = clash.candidates.find((c) => c.id === pick);

  const finish = (result: MoneyActionResult) => {
    if (result.status === "ok") {
      toast(
        answer === "mine" ? t("done.mine") : result.booked === false ? t("done.otherWaits") : t("done.other"),
      );
      onClose();
      router.refresh();
      return;
    }
    toast.error(tMoney(`status.${result.status}`));
  };

  const save = async () => {
    if (answer === "mine") {
      const wrong = clashPickError(clash, pick, wasPix);
      if (wrong) return setError(wrong);
    }
    setError(null);
    setBusy(true);
    let result: MoneyActionResult;
    try {
      result =
        answer === "mine"
          ? await matchClashAction(clash.id, clash.amountCents, pick!, wasPix)
          : await otherMoneyAction(clash.id, clash.amountCents);
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    finish(result);
  };

  return (
    <Drawer
      open
      onOpenChange={(o) => !o && onClose()}
      title={t(answer === "mine" ? "mineTitle" : "otherTitle", { amount })}
      description={t(answer === "mine" ? "mineLead" : "otherLead")}
    >
      <form
        className="flex flex-col gap-3"
        data-testid={answer === "mine" ? "clash-mine-form" : "clash-other-form"}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {answer === "mine" &&
          (clash.candidates.length === 0 ? (
            <p className="rounded-md bg-surface p-2 text-sm">{t("noCandidates")}</p>
          ) : (
            <fieldset className="flex flex-col gap-1 text-sm">
              <legend className="mb-1">{t("pick")}</legend>
              {clash.candidates.map((c) => (
                <label key={c.id} className="flex min-h-11 items-start gap-2.5 rounded-md bg-surface p-2">
                  <input
                    type="radio"
                    name="clash-refund"
                    value={c.id}
                    checked={pick === c.id}
                    onChange={() => {
                      setPick(c.id);
                      setWasPix(false);
                    }}
                    className="mt-1 size-4 accent-primary"
                  />
                  <span>
                    <span className="font-medium">
                      {t("candidate", {
                        amount: formatMoney(c.amountCents),
                        date: formatDate(c.refundedOn),
                        method: tMoney(`methods.${methodOf(c.method)}`),
                      })}
                    </span>
                    {c.leftCents !== c.amountCents && (
                      <>
                        <br />
                        <span className="text-xs text-muted-foreground">
                          {t("candidateLeft", { left: formatMoney(c.leftCents) })}
                        </span>
                      </>
                    )}
                  </span>
                </label>
              ))}
            </fieldset>
          ))}
        {answer === "mine" && picked && picked.method !== "pix" && (
          <label className="flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              checked={wasPix}
              onChange={(e) => setWasPix(e.target.checked)}
              className="mt-1 size-4 accent-primary"
              data-testid="clash-was-pix"
            />
            <span>
              {t("wasPix")}
              <br />
              <span className="text-xs text-muted-foreground">{t("wasPixHint")}</span>
            </span>
          </label>
        )}
        {error && <span className="text-xs text-destructive">{t(error)}</span>}
        <div className="flex gap-2">
          <Button
            type="submit"
            size="touch"
            className="flex-1"
            disabled={busy || (answer === "mine" && clash.candidates.length === 0)}
          >
            {t(answer === "mine" ? "confirmMine" : "confirmOther", { amount })}
          </Button>
          <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
