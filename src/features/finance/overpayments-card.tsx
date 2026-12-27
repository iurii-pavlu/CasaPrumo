"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import type { Overpayment } from "./data";
import { useFinanceData } from "./finance-context";
import { decideOverpaymentAction, type PayoutActionResult } from "./payout-actions";

const REASON_MIN = 5;
const REASON_MAX = 300;

/** Who the overpayment is with: the installer from `people`, or the partner's own name. */
function useNameOf() {
  const { people } = useFinanceData();
  const locale = useLocale();
  return (row: Overpayment) =>
    row.kind === "partner"
      ? (row.partnerName ?? "—")
      : (people.find((p) => p.id === row.personId)?.displayName[locale] ?? "—");
}

/**
 * «Переплаты» (S1e-2f, owner, with the database): what was paid out for an order's share that is
 * no longer owed, with «Удержать» and «Простить» on each open one (`withholdOverpayment` /
 * `waiveOverpayment`), then the ones decided in the last 90 days with their reasons. With
 * `partnerId`, only that partner's (the partner card).
 */
export function OverpaymentsCard({
  rows,
  partnerId,
}: {
  rows: readonly Overpayment[];
  /** Only this partner's rows (the partner card); every row on Payouts. */
  partnerId?: string;
}) {
  const t = useTranslations("finance.payouts.server");
  const nameOf = useNameOf();
  const [deciding, setDeciding] = useState<{ row: Overpayment; decision: "withhold" | "waive" } | null>(null);
  const mine = partnerId ? rows.filter((r) => r.kind === "partner" && r.personId === partnerId) : rows;
  const open = mine.filter((r) => r.status === "open");
  const decided = mine.filter((r) => r.status !== "open");
  if (partnerId && mine.length === 0) return null;

  return (
    <Card className="gap-3 p-4" data-testid="overpayments">
      <CardLabel>{t("overTitle")}</CardLabel>
      <p className="text-[13px] text-muted-foreground">{t("overLead")}</p>
      {open.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("overNone")}</p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm">
          {open.map((row) => (
            <li
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 last:border-b-0 last:pb-0"
              data-testid="overpayment-open"
            >
              <span className="flex flex-col">
                <b className="font-semibold">
                  {t("overRow", {
                    name: nameOf(row),
                    who: t(row.kind === "partner" ? "overPartner" : "overInstaller"),
                    order: row.orderNumber,
                  })}
                </b>
                <span className="text-xs text-muted-foreground">
                  {t("overAmounts", {
                    paid: formatMoney(row.paidCents),
                    amount: formatMoney(row.amountCents),
                  })}
                </span>
              </span>
              <span className="flex gap-2">
                <Button
                  variant="outline"
                  className="min-h-11"
                  onClick={() => setDeciding({ row, decision: "withhold" })}
                >
                  {t("withhold")}
                </Button>
                <Button
                  variant="outline"
                  className="min-h-11"
                  onClick={() => setDeciding({ row, decision: "waive" })}
                >
                  {t("waive")}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {decided.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-border pt-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{t("decidedTitle")}</span>
          {decided.map((row) => (
            <span key={row.id} data-testid="overpayment-decided">
              {t("overRow", {
                name: nameOf(row),
                who: t(row.kind === "partner" ? "overPartner" : "overInstaller"),
                order: row.orderNumber,
              })}
              {" · "}
              {formatMoney(row.amountCents)}
              {" · "}
              {t(row.status === "withheld" ? "decidedWithheld" : "decidedWaived", {
                date: formatDate(row.on),
              })}
              {row.reason && `: ${row.reason}`}
            </span>
          ))}
        </div>
      )}
      {deciding && (
        <DecideOverpaymentDrawer
          key={`${deciding.row.id}-${deciding.decision}`}
          row={deciding.row}
          decision={deciding.decision}
          name={nameOf(deciding.row)}
          onClose={() => setDeciding(null)}
        />
      )}
    </Card>
  );
}

function DecideOverpaymentDrawer({
  row,
  decision,
  name,
  onClose,
}: {
  row: Overpayment;
  decision: "withhold" | "waive";
  name: string;
  onClose: () => void;
}) {
  const t = useTranslations("finance.payouts.server");
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const amount = formatMoney(row.amountCents);

  const save = async () => {
    const clean = reason.replace(/\s+/g, " ").trim();
    if (clean.length < REASON_MIN || clean.length > REASON_MAX) return setError(true);
    setError(false);
    setBusy(true);
    let result: PayoutActionResult;
    try {
      result = await decideOverpaymentAction(row.id, decision, row.amountCents, clean);
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    if (result.status === "ok") {
      toast(t(decision === "withhold" ? "withheld" : "waived"));
      onClose();
      router.refresh();
      return;
    }
    toast.error(result.status === "stale" ? t("overStale") : t(`status.${result.status}`));
    if (result.status === "stale" || result.status === "not_open") {
      onClose();
      router.refresh();
    }
  };

  const description =
    decision === "waive"
      ? t("waiveDescription", { name })
      : row.kind === "partner"
        ? t("withholdPartner", { name, order: row.orderNumber })
        : t("withholdInstaller", { name });

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t(decision === "withhold" ? "withholdTitle" : "waiveTitle", { amount })}
      description={description}
    >
      <form
        className="flex flex-col gap-3"
        data-testid="overpayment-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t("reasonLabel")}
          <textarea
            className="min-h-20 rounded-md border border-input bg-card p-2 text-base"
            value={reason}
            maxLength={REASON_MAX}
            onChange={(e) => setReason(e.target.value)}
          />
          {error && <span className="text-xs text-destructive">{t("reasonError")}</span>}
        </label>
        <div className="flex gap-2">
          <Button
            type="submit"
            size="touch"
            variant={decision === "waive" ? "destructive" : "default"}
            className="flex-1"
            disabled={busy}
          >
            {t(decision === "withhold" ? "withholdConfirm" : "waiveConfirm", { amount })}
          </Button>
          <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
