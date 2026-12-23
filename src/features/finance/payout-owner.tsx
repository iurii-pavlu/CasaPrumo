"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { Payout } from "@/demo/finance";
import { formatBp, parsePercentBp } from "@/features/settings/company-logic";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import type { UnaccruedOrder } from "./data";
import { useFinanceData } from "./finance-context";
import {
  accrueLateInstallerPayAction,
  setPayModelAction,
  undoInstallerPayoutAction,
  type PayoutActionResult,
} from "./payout-actions";

const fieldClass = "min-h-11 rounded-md border border-input bg-card px-2 text-base";
const REASON_MIN = 5;
const REASON_MAX = 300;

/** The toast for a refused or failed save, by the action's status. */
function useFailure() {
  const t = useTranslations("finance.payouts.server");
  return (result: PayoutActionResult) => toast.error(t(`status.${result.status}`));
}

/**
 * «Модели оплаты» (B-47 B2b, owner, with the database): each installer's or
 * contractor's pay model in force today, and «Задать» for a percentage of each
 * job from today or a later day (`setPayModel`).
 */
export function PayModelsCard() {
  const t = useTranslations("finance.payouts.server");
  const tModels = useTranslations("finance.payouts.models");
  const { people, payModels, calendar } = useFinanceData();
  const locale = useLocale();
  const [editing, setEditing] = useState<string | null>(null);
  const payable = people.filter((p) => p.role === "installer" || p.role === "contractor");
  const modelText = (personId: string) => {
    const mine = payModels.filter((m) => m.personId === personId);
    const now = mine.filter((m) => m.effectiveFrom <= calendar.today).at(-1);
    const next = mine.find((m) => m.effectiveFrom > calendar.today);
    const describe = (m: (typeof mine)[number]) =>
      m.type === "pct_of_job" && m.shareBp !== undefined
        ? t("modelPct", { share: formatBp(m.shareBp), from: formatDate(m.effectiveFrom) })
        : t("modelOther", { type: tModels(m.type), from: formatDate(m.effectiveFrom) });
    return [now ? describe(now) : t("noModel"), next ? t("nextModel", { model: describe(next) }) : null]
      .filter(Boolean)
      .join(" · ");
  };
  const person = payable.find((p) => p.id === editing);

  return (
    <Card className="gap-3 p-4" data-testid="pay-models">
      <CardLabel>{t("modelsTitle")}</CardLabel>
      <p className="text-[13px] text-muted-foreground">{t("modelsLead")}</p>
      {payable.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noPeople")}</p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm">
          {payable.map((p) => (
            <li
              key={p.id}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 last:border-b-0 last:pb-0"
              data-testid={`pay-model-${p.id}`}
            >
              <span className="flex flex-col">
                <b className="font-semibold">{p.displayName[locale]}</b>
                <span className="text-xs text-muted-foreground">{modelText(p.id)}</span>
              </span>
              <Button variant="outline" className="min-h-11" onClick={() => setEditing(p.id)}>
                {t("setModel")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {person && (
        <PayModelDrawer
          key={person.id}
          personId={person.id}
          name={person.displayName[locale]}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  );
}

function PayModelDrawer({
  personId,
  name,
  onClose,
}: {
  personId: string;
  name: string;
  onClose: () => void;
}) {
  const t = useTranslations("finance.payouts.server");
  const { calendar } = useFinanceData();
  const router = useRouter();
  const fail = useFailure();
  const [share, setShare] = useState("");
  const [from, setFrom] = useState(calendar.today);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const bp = parsePercentBp(share);
    if (bp === null || bp < 1 || bp > 10_000) return setError(t("shareError"));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || from < calendar.today) return setError(t("fromError"));
    setError(null);
    setBusy(true);
    let result: PayoutActionResult;
    try {
      result = await setPayModelAction(personId, bp, from);
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    if (result.status === "ok") {
      toast(t("modelSaved", { name }));
      onClose();
      router.refresh();
    } else fail(result);
  };

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("modelTitle", { name })}
      description={t("modelDescription")}
    >
      <form
        className="flex flex-col gap-3"
        data-testid="pay-model-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t("shareLabel")}
          <span className="flex items-center gap-2">
            <input
              className={fieldClass}
              inputMode="decimal"
              value={share}
              onChange={(e) => setShare(e.target.value)}
              placeholder="40"
            />
            <span className="text-sm text-muted-foreground">%</span>
          </span>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("fromLabel")}
          <input
            type="date"
            className={fieldClass}
            value={from}
            min={calendar.today}
            onChange={(e) => setFrom(e.target.value)}
          />
          <span className="text-xs text-muted-foreground">{t("fromHint")}</span>
        </label>
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="touch" className="flex-1" disabled={busy}>
            {t("saveModel")}
          </Button>
          <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}

/** «Отменить выплату» with the owner's reason (`undoInstallerPayout`). */
export function UndoPayoutDrawer({ payout, onClose }: { payout: Payout; onClose: () => void }) {
  const t = useTranslations("finance.payouts.server");
  const router = useRouter();
  const fail = useFailure();
  const [reason, setReason] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const clean = reason.replace(/\s+/g, " ").trim();
    if (clean.length < REASON_MIN || clean.length > REASON_MAX) return setError(true);
    setError(false);
    setBusy(true);
    let result: PayoutActionResult;
    try {
      result = await undoInstallerPayoutAction(payout.id, clean);
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    if (result.status === "ok") {
      toast(t("undone"));
      onClose();
      router.refresh();
    } else fail(result);
  };

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("undoTitle")}
      description={t("undoDescription", { amount: formatMoney(payout.accruedCents) })}
    >
      <form
        className="flex flex-col gap-3"
        data-testid="undo-payout-form"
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
          <Button type="submit" size="touch" variant="destructive" className="flex-1" disabled={busy}>
            {t("undoConfirm")}
          </Button>
          <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}

/**
 * Paid orders on which an installer got no pay because no pay model was in
 * force when they were paid. «Начислить» accrues one of them at a time, at the
 * owner's press (the owner's decision of 22/12/2026), with the person's first
 * percentage model, into the payout still due of this month.
 */
export function UnaccruedCard({ rows }: { rows: readonly UnaccruedOrder[] }) {
  const t = useTranslations("finance.payouts.server");
  const [accruing, setAccruing] = useState<UnaccruedOrder | null>(null);
  if (rows.length === 0) return null;
  return (
    <Card className="gap-3 p-4" data-testid="unaccrued-orders">
      <CardLabel>{t("unaccruedTitle", { count: rows.length })}</CardLabel>
      <p className="text-[13px] text-muted-foreground">{t("unaccruedLead")}</p>
      <ul className="flex flex-col gap-2 text-sm">
        {rows.map((r) => (
          <li
            key={`${r.orderId}-${r.userId}`}
            data-testid={`unaccrued-${r.orderId}-${r.userId}`}
            className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 last:border-b-0 last:pb-0"
          >
            <span className="flex flex-col gap-0.5">
              <span>
                <b className="font-semibold">{r.orderNumber}</b> · {r.name} ·{" "}
                {formatMoney(r.finalAmountCents)}
                {r.orderShareBp < 10_000 && ` · ${t("shareOfOrder", { share: formatBp(r.orderShareBp) })}`}
              </span>
              <span className="text-xs text-muted-foreground">
                {t("paidOn", { date: formatDate(r.paidOn) })} ·{" "}
                {r.firstModelFrom ? t("modelLater", { date: formatDate(r.firstModelFrom) }) : t("modelNone")}
              </span>
            </span>
            {r.amountCents !== null ? (
              <Button size="touch" variant="outline" onClick={() => setAccruing(r)}>
                {t("accrue", { amount: formatMoney(r.amountCents) })}
              </Button>
            ) : (
              <span className="text-xs text-muted-foreground">
                {r.firstModelFrom ? t("accrueMonthly") : t("accrueNoModel")}
              </span>
            )}
          </li>
        ))}
      </ul>
      {accruing && (
        <AccrueLateDrawer
          key={`${accruing.orderId}-${accruing.userId}`}
          row={accruing}
          onClose={() => setAccruing(null)}
        />
      )}
    </Card>
  );
}

function AccrueLateDrawer({ row, onClose }: { row: UnaccruedOrder; onClose: () => void }) {
  const t = useTranslations("finance.payouts.server");
  const router = useRouter();
  const fail = useFailure();
  const [busy, setBusy] = useState(false);
  const amount = formatMoney(row.amountCents ?? 0);

  const save = async () => {
    setBusy(true);
    let result: PayoutActionResult;
    try {
      result = await accrueLateInstallerPayAction(row.orderId, row.userId, row.amountCents ?? 0);
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    if (result.status === "ok") {
      toast(t("accrued", { amount, name: row.name }));
      onClose();
      router.refresh();
      return;
    }
    fail(result);
    // The order or the model changed meanwhile, or the save may have gone through: show the server's state.
    if (result.status !== "invalid" && result.status !== "forbidden") {
      onClose();
      router.refresh();
    }
  };

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("accrueTitle", { name: row.name, order: row.orderNumber })}
      description={t("accrueDescription", {
        amount,
        share: formatBp(row.firstModelShareBp ?? 0),
        from: formatDate(row.firstModelFrom ?? row.paidOn),
      })}
    >
      <div className="flex gap-2" data-testid="accrue-late-form">
        <Button size="touch" className="flex-1" disabled={busy} onClick={() => void save()}>
          {t("accrueConfirm", { amount })}
        </Button>
        <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
          {t("cancel")}
        </Button>
      </div>
    </Drawer>
  );
}
