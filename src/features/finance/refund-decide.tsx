"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/blocks/drawer";
import type { LedgerRefund } from "@/demo/finance";
import { refusalReasons } from "@/demo/orders-board";
import { formatMoney } from "@/lib/format";
import { decideRefundAction, type DecideActionResult } from "./refund-actions";
import {
  allowedDecisions,
  decidedOutcome,
  parseDecision,
  startingDecision,
  REASON_MAX,
  type DecideDraft,
  type DecideErrors,
} from "./refund-form";

const fieldClass = "min-h-11 rounded-md border border-input bg-card px-2 text-base";
const ORDER_STATUSES = ["job_scheduled", "awaiting_payment", "partially_paid", "paid", "lost"] as const;

/**
 * S1e-2e: «Изменить решение» on a refund's minus line, while its order still waits for the money
 * (`decideRefund`): lower the order's amount by the refund, close the order as lost, or, for a
 * bank refund not decided yet, wait for the money. Lowering and closing are final.
 */
/** The drawer around «Изменить решение». */
export function DecideRefundDrawer({
  refund,
  onClose,
}: {
  refund: LedgerRefund & { decision: NonNullable<LedgerRefund["decision"]> };
  onClose: () => void;
}) {
  const t = useTranslations("finance.money");
  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("decide.title", { amount: formatMoney(refund.amountCents) })}
    >
      <DecideRefundForm refund={refund} onClose={onClose} />
    </Drawer>
  );
}

export function DecideRefundForm({
  refund,
  onClose,
}: {
  refund: LedgerRefund & { decision: NonNullable<LedgerRefund["decision"]> };
  onClose: () => void;
}) {
  const t = useTranslations("finance.money");
  const tOrders = useTranslations("orders");
  const router = useRouter();
  const target = refund.decision;
  const choices = allowedDecisions(target, refund.amountCents);
  const [draft, setDraft] = useState<DecideDraft>({
    action: startingDecision(target, refund.amountCents),
    lostReason: "",
    reason: "",
  });
  const outcome = decidedOutcome(target, refund.amountCents);
  const [errors, setErrors] = useState<DecideErrors>({});
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<DecideDraft>) => setDraft((prev) => ({ ...prev, ...patch }));
  const hintOf = (action: string) =>
    action === "reduce_amount"
      ? t(
          `decide.reduce.${outcome.kind === "advance" && outcome.dueCents === 0 ? "advancePaid" : outcome.kind}`,
          {
            amount: formatMoney(outcome.amountCents),
            due: formatMoney(outcome.dueCents),
          },
        )
      : action === "close_order"
        ? t("decide.closeHint")
        : t(target.paidAgain ? "decide.awaitPaidHint" : "decide.awaitHint");

  const save = async () => {
    const parsed = parseDecision(draft, target, refund.amountCents);
    if (!parsed.ok) return setErrors(parsed.errors);
    setErrors({});
    setBusy(true);
    let result: DecideActionResult;
    try {
      result = await decideRefundAction(refund.id, refund.amountCents, target, draft);
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    if (result.status === "invalid_decision") return setErrors(result.errors);
    if (result.status === "ok") {
      const status = ORDER_STATUSES.find((s) => s === result.orderStatus);
      toast(
        t("done.decide"),
        result.orderNumber && status
          ? { description: t("orderNow", { number: result.orderNumber, status: t(`orderStatus.${status}`) }) }
          : undefined,
      );
      onClose();
      router.refresh();
      return;
    }
    toast.error(result.status === "stale" ? t("decide.stale") : t(`status.${result.status}`));
  };

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="decide-refund-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className="text-sm text-muted-foreground">
        {t(
          target.paidAgain ? "decide.leadPaid" : target.current === null ? "decide.leadBank" : "decide.lead",
          {
            number: target.orderNumber,
          },
        )}
      </p>
      {choices.length === 0 ? (
        <p className="rounded-md bg-surface p-2 text-sm">{t("decide.none")}</p>
      ) : (
        <fieldset className="flex flex-col gap-1 text-sm">
          <legend className="mb-1">{t("action")}</legend>
          {choices.map((action) => (
            <label key={action} className="flex min-h-11 items-start gap-2.5 rounded-md bg-surface p-2">
              <input
                type="radio"
                name="decide-action"
                value={action}
                checked={draft.action === action}
                onChange={() => set({ action })}
                className="mt-1 size-4 accent-primary"
              />
              <span>
                <span className="font-medium">{t(`actions.${action}`)}</span>
                {draft.action === action && (
                  <>
                    <br />
                    <span className="text-xs text-muted-foreground">{hintOf(action)}</span>
                  </>
                )}
              </span>
            </label>
          ))}
          {errors.action && <span className="text-xs text-destructive">{t("errors.action")}</span>}
        </fieldset>
      )}
      {(draft.action === "reduce_amount" || draft.action === "close_order") && (
        <p className="rounded-md bg-warning-soft p-2 text-sm" data-testid="decide-irreversible">
          {t("decide.irreversible")}
        </p>
      )}
      {draft.action === "close_order" && (
        <label className="flex flex-col gap-1 text-sm">
          {t("lostReason")}
          <select
            value={draft.lostReason}
            onChange={(e) => set({ lostReason: e.target.value })}
            className={fieldClass}
          >
            <option value="" disabled>
              —
            </option>
            {refusalReasons.map((r) => (
              <option key={r} value={r}>
                {tOrders(`refusal.${r}`)}
              </option>
            ))}
          </select>
          {errors.lostReason && <span className="text-xs text-destructive">{t("errors.lostReason")}</span>}
        </label>
      )}
      <label className="flex flex-col gap-1 text-sm">
        {t("reason")}
        <textarea
          className="min-h-20 rounded-md border border-input bg-card p-2 text-base"
          value={draft.reason}
          maxLength={REASON_MAX}
          onChange={(e) => set({ reason: e.target.value })}
        />
        <span className={errors.reason ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
          {errors.reason ? t("errors.reason") : t("reasonHint")}
        </span>
      </label>
      <div className="flex gap-2">
        <Button type="submit" size="touch" className="flex-1" disabled={busy || choices.length === 0}>
          {t("decide.confirm")}
        </Button>
        <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
