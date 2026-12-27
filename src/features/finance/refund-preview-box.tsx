"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/format";
import type { SharePreview } from "@/server/payments/refund-preview";
import { previewRefundAction, type SharesPreviewResult } from "./refund-actions";
import type { RefundDraft, RefundTarget } from "./refund-form";

type State = { key: string; result: SharesPreviewResult | null };

/**
 * S1e-2b: before the owner confirms «Уменьшить сумму» or «Закрыть заказ», each installer's and the
 * partner's share now, after and already paid, as the server would write it (`previewRefund`).
 * `onReady` tells the form whether the figures for what is typed now are shown, so it is not
 * confirmed before the owner has seen them.
 */
export function RefundPreviewBox({
  paymentId,
  target,
  draft,
  today,
  onReady,
}: {
  paymentId: string;
  target: RefundTarget;
  draft: RefundDraft;
  today: string;
  onReady: (ready: boolean) => void;
}) {
  const t = useTranslations("finance.money.preview");
  const tMoney = useTranslations("finance.money");
  const [attempt, setAttempt] = useState(0);
  const key = `${draft.amount}|${draft.action}|${draft.method}|${draft.date}|${attempt}`;
  const [state, setState] = useState<State>({ key: "", result: null });

  useEffect(() => {
    let live = true;
    onReady(false);
    // A short wait while the amount is typed, so not every key asks the server.
    const timer = setTimeout(() => {
      previewRefundAction(paymentId, target, draft, today)
        .catch((): SharesPreviewResult => ({ status: "error" }))
        .then((result) => {
          if (!live) return;
          setState({ key, result });
          // A form that does not parse is not blocked: the save then shows the field's error.
          onReady(result.status === "ok" || result.status === "invalid");
        });
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // The figures depend on these fields only; the reason does not change them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, paymentId, today]);

  const result = state.key === key ? state.result : null;
  if (!result) return <p className="text-sm text-muted-foreground">{t("loading")}</p>;
  if (result.status === "invalid") return null;
  if (result.status === "error")
    return (
      <div
        className="flex flex-wrap items-center gap-2 rounded-md bg-warning-soft p-2 text-sm"
        data-testid="refund-preview-error"
      >
        <span>{t("failed")}</span>
        <Button type="button" size="touch" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
          {t("retry")}
        </Button>
      </div>
    );
  if (result.status !== "ok")
    return (
      <p className="rounded-md bg-warning-soft p-2 text-sm" data-testid="refund-preview-error">
        {tMoney(`status.${result.status}`)}
      </p>
    );
  // A share that is nothing before and after (a cancelled commission, say) says nothing.
  const shares = result.shares.filter(
    (s) => s.beforeCents !== 0 || s.afterCents !== 0 || s.paidCents !== 0 || s.overpaidCents !== 0,
  );
  if (shares.length === 0) return <p className="text-sm text-muted-foreground">{t("none")}</p>;
  return (
    <div className="flex flex-col gap-1 rounded-md bg-surface p-2 text-sm" data-testid="refund-preview">
      <span className="font-medium">{t("title")}</span>
      <ul className="flex flex-col gap-1">
        {shares.map((s: SharePreview) => (
          <li key={`${s.kind}-${s.shareOf}`} className="flex flex-col">
            <span>
              {t(s.kind === "installer" ? "installer" : "partner", { name: s.name })}:{" "}
              {t("change", { before: formatMoney(s.beforeCents), after: formatMoney(s.afterCents) })}
            </span>
            {(s.paidCents > 0 || s.overpaidCents > 0) && (
              <span className="text-xs text-muted-foreground">
                {t("paid", { paid: formatMoney(s.paidCents) })}
                {s.overpaidCents > 0 && ` · ${t("overpaid", { amount: formatMoney(s.overpaidCents) })}`}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
