"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { PartnerContract } from "@/demo/partners";
import { parseCommission } from "./logic";

const field = "min-h-11 w-full rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9";

export interface TermsValue {
  commissionBp: number;
  b2bPrices: boolean;
  since: string;
}

/** "10", "7,5" for the field. */
const percentField = (bp: number) => {
  const whole = Math.trunc(bp / 100);
  const rest = bp % 100;
  return rest === 0 ? String(whole) : `${whole},${String(rest).padStart(2, "0").replace(/0$/, "")}`;
};

interface Props {
  open: boolean;
  contract: PartnerContract | null;
  today: string;
  busy: boolean;
  onClose: () => void;
  /** null removes the terms. */
  onSave: (terms: TermsValue | null) => void;
}

/**
 * «Изменить условия» (B-42b, owner only): the commission, B2B prices and the
 * day the terms were agreed, or no terms. Commissions already accrued keep
 * their rate; the server checks the same limits (0–50 %, a day not in the
 * future) and journals the change.
 */
export function TermsDialog(props: Props) {
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      {props.open && <TermsForm {...props} />}
    </Dialog>
  );
}

function TermsForm({ contract, today, busy, onClose, onSave }: Props) {
  const t = useTranslations("partners.card.termsEdit");
  const [commission, setCommission] = useState(
    contract?.commissionBp != null ? percentField(contract.commissionBp) : "",
  );
  const [b2b, setB2b] = useState(contract?.b2bPrices ?? true);
  const [since, setSince] = useState(contract?.since ?? today);
  const bp = parseCommission(commission);
  const commissionBad = bp === null || Number.isNaN(bp);
  const sinceBad = !since || since > today || since < "2020-01-01";

  return (
    <DialogContent data-testid="terms-dialog">
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("lead")}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-3 text-[13px]">
        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("commission")}</span>
          <input
            value={commission}
            onChange={(e) => setCommission(e.target.value)}
            inputMode="decimal"
            className={field}
            name="commission"
          />
          {commissionBad && commission.trim() !== "" && (
            <span className="text-xs text-destructive" role="alert">
              {t("commissionError")}
            </span>
          )}
        </label>
        <label className="flex min-h-11 items-center gap-2.5">
          <input
            type="checkbox"
            checked={b2b}
            onChange={(e) => setB2b(e.target.checked)}
            className="size-4 accent-primary"
          />
          {t("b2b")}
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("since")}</span>
          <input
            type="date"
            value={since}
            max={today}
            min="2020-01-01"
            onChange={(e) => setSince(e.target.value)}
            className={field}
          />
        </label>
        <p className="text-xs text-muted-foreground">{t("accruedKeep")}</p>
      </div>
      <DialogFooter className="flex-wrap">
        {contract && (
          <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => onSave(null)}>
            {t("remove")}
          </Button>
        )}
        <Button variant="outline" className="min-h-11" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button
          className="min-h-11 font-semibold"
          disabled={busy || commissionBad || sinceBad}
          onClick={() => onSave({ commissionBp: bp as number, b2bPrices: b2b, since })}
        >
          {t("save")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
