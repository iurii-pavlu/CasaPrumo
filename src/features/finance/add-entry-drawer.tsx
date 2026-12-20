"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { ledgerCategories, type LedgerEntry, type LedgerType } from "@/demo/finance";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { useFinanceData } from "./finance-context";
import { uploadReceipt } from "./receipt-upload";
import {
  createLedgerEntryAction,
  deleteLedgerEntryAction,
  updateLedgerEntryAction,
  type LedgerActionResult,
} from "./ledger-actions";
import {
  draftOf,
  entryMethods,
  ledgerTypes,
  manualCategories,
  NOTE_MAX,
  parseLedgerDraft,
  parseReason,
  REASON_MAX,
  sameAsEntry,
  type LedgerDraft,
  type LedgerErrors,
  type LedgerValue,
} from "./ledger-entry";

const fieldClass = "min-h-11 rounded-md border border-input bg-card px-2 text-base";

/** What the drawer changed. */
export type LedgerChange =
  | { kind: "add"; entry: Omit<LedgerEntry, "id"> }
  | { kind: "edit"; entry: LedgerEntry }
  | { kind: "delete"; id: string };

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The row to change; null for «+ Операция». */
  entry: LedgerEntry | null;
  /** `onServer` is false in the demo, where the change stays on this page. */
  onDone: (change: LedgerChange, onServer: boolean) => void;
}

const emptyDraft = (today: string): LedgerDraft => ({
  type: "expense",
  category: ledgerCategories.expense[0],
  amount: "",
  date: today,
  method: "pix",
  orderNumber: "",
  note: "",
});

/**
 * «+ Операция» and its edit and delete (B-27). With the database the server
 * checks the row again, saves it and journals it; in the demo the change stays
 * on this screen. An edit and a delete ask why. Mount it with a `key` per row,
 * so the form starts from that row.
 */
export function AddEntryDrawer({ open, onOpenChange, entry, onDone }: Props) {
  const t = useTranslations("finance");
  const locale = useLocale();
  const { clients, orders, calendar, onServer } = useFinanceData();
  const { today } = calendar;
  const note0 = entry ? (entry.note ?? entry.description[locale]) : "";
  const [draft, setDraft] = useState<LedgerDraft>(entry ? draftOf(entry, note0) : emptyDraft(today));
  const [reason, setReason] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<LedgerErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);

  const set = (patch: Partial<LedgerDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setDuplicate(false);
  };
  const changeType = (next: LedgerType) =>
    set({ type: next, category: manualCategories(next)[0], ...(next === "income" && { orderNumber: "" }) });

  const close = () => onOpenChange(false);

  /** The row as the screen shows it, for the demo. */
  const localRow = (value: LedgerValue): Omit<LedgerEntry, "id"> => {
    const order = orders.find((o) => o.number === value.orderNumber);
    const text = value.note || t(`categories.${value.category}`);
    return {
      date: value.date,
      type: value.type,
      category: value.category,
      amountCents: value.cents,
      method: value.method,
      description: { ru: text, "pt-BR": text },
      note: value.note,
      orderNumber: order?.number,
      cityId: order?.cityId,
      receipt: entry ? entry.receipt : file !== null,
    };
  };

  const answer = (result: LedgerActionResult, done: LedgerChange) => {
    if (result.status === "ok" || result.status === "demo") {
      onDone(done, result.status === "ok");
      close();
    } else if (result.status === "duplicate") {
      setDuplicate(true);
    } else if (result.status === "invalid") {
      setErrors(result.errors);
      setDeleting(false);
    } else {
      setFailure(t(`add.status.${result.status}`));
      setDeleting(false);
    }
  };

  /**
   * The receipt of a new row goes up once the row is saved (B-27b). If it fails
   * the row stays saved and the screen says so; the receipt can be added from
   * the row later.
   */
  const sendReceipt = async (result: LedgerActionResult) => {
    if (result.status !== "ok" || !file || entry || draft.type === "income") return;
    const { status } = await uploadReceipt(result.entry.id, result.entry.version, file);
    if (status !== "ok") toast.error(t("receipt.notSaved"), { description: t(`receipt.status.${status}`) });
  };

  const send = async (work: () => Promise<LedgerActionResult>, done: LedgerChange) => {
    setBusy(true);
    setFailure(null);
    try {
      const result: LedgerActionResult = onServer ? await work() : { status: "demo" };
      await sendReceipt(result);
      answer(result, done);
    } catch {
      setFailure(t("add.status.error"));
    } finally {
      setBusy(false);
    }
  };

  const save = async (allowDuplicate: boolean) => {
    setFailure(null);
    const parsed = parseLedgerDraft(draft, today);
    const why = entry ? parseReason(reason) : "";
    const found: LedgerErrors = parsed.ok ? {} : { ...parsed.errors };
    if (why === null) found.reason = "reason";
    if (!parsed.ok || why === null) {
      setErrors(found);
      return;
    }
    setErrors({});
    if (entry && sameAsEntry(parsed.value, entry, note0)) {
      setFailure(t("add.status.unchanged"));
      return;
    }
    if (entry) {
      await send(() => updateLedgerEntryAction(entry.id, entry.version ?? "", draft, reason), {
        kind: "edit",
        entry: { ...entry, ...localRow(parsed.value) },
      });
    } else {
      await send(() => createLedgerEntryAction(draft, allowDuplicate), {
        kind: "add",
        entry: localRow(parsed.value),
      });
    }
  };

  const askDelete = () => {
    setFailure(null);
    if (parseReason(reason) === null) {
      setErrors({ reason: "reason" });
      return;
    }
    setErrors({});
    setDeleting(true);
  };

  const remove = async () => {
    if (!entry) return;
    await send(() => deleteLedgerEntryAction(entry.id, entry.version ?? "", reason), {
      kind: "delete",
      id: entry.id,
    });
  };

  const methods = entryMethods.filter((m) => m !== "transfer" || entry?.method === "transfer");
  const error = (field: keyof LedgerErrors) =>
    errors[field] && <span className="text-xs text-destructive">{t(`add.errors.${errors[field]}`)}</span>;

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title={t(entry ? "add.editTitle" : "add.title")}
      description={t(entry ? "add.editDescription" : onServer ? "add.descriptionServer" : "add.description")}
    >
      {deleting && entry ? (
        <div className="flex flex-col gap-3 text-sm" data-testid="delete-entry-confirm">
          <p className="font-semibold">{t("add.deleteTitle")}</p>
          <p>
            {t("add.deleteText", {
              name: entry.description[locale],
              amount: formatMoney(entry.amountCents),
              date: formatDate(entry.date),
            })}
          </p>
          {failure && (
            <p className="text-destructive" role="alert">
              {failure}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="touch"
              className="flex-1"
              onClick={() => setDeleting(false)}
              disabled={busy}
            >
              {t("add.back")}
            </Button>
            <Button variant="destructive" size="touch" className="flex-1" onClick={remove} disabled={busy}>
              {t("add.deleteYes")}
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save(false);
          }}
          noValidate
          data-testid="add-entry-form"
        >
          <fieldset className="flex flex-col gap-1 text-sm">
            <legend className="mb-1">{t("add.type")}</legend>
            <div className="flex gap-1">
              {ledgerTypes.map((x) => (
                <label
                  key={x}
                  className="flex min-h-11 flex-1 cursor-pointer items-center justify-center rounded-md border border-input px-2 has-checked:border-ink has-checked:bg-ink has-checked:text-white"
                >
                  <input
                    type="radio"
                    name="entry-type"
                    value={x}
                    checked={draft.type === x}
                    onChange={() => changeType(x)}
                    className="sr-only"
                  />
                  {t(`types.${x}`)}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex flex-col gap-1 text-sm">
            {t("add.category")}
            <select
              value={draft.category}
              onChange={(e) => set({ category: e.target.value })}
              className={fieldClass}
            >
              {manualCategories(draft.type as LedgerType).map((c) => (
                <option key={c} value={c}>
                  {t(`categories.${c}`)}
                </option>
              ))}
            </select>
            {error("category")}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t("add.amount")}
            <input
              inputMode="decimal"
              value={draft.amount}
              onChange={(e) => set({ amount: e.target.value })}
              placeholder={t("add.amountPlaceholder")}
              aria-invalid={errors.amount !== undefined}
              className={fieldClass}
            />
            {error("amount")}
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-sm">
              {t("add.date")}
              <input
                type="date"
                value={draft.date}
                max={today}
                onChange={(e) => set({ date: e.target.value })}
                aria-invalid={errors.date !== undefined}
                className={fieldClass}
              />
              {error("date")}
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("add.method")}
              <select
                value={draft.method}
                onChange={(e) => set({ method: e.target.value })}
                className={fieldClass}
              >
                {methods.map((m) => (
                  <option key={m} value={m}>
                    {t(`methods.${m}`)}
                  </option>
                ))}
              </select>
              {error("method")}
            </label>
          </div>
          {draft.type === "income" ? (
            <p className="text-xs text-muted-foreground">{t("add.orderIncomeHint")}</p>
          ) : (
            <label className="flex flex-col gap-1 text-sm">
              {t("add.order")}
              <select
                value={draft.orderNumber}
                onChange={(e) => set({ orderNumber: e.target.value })}
                className={fieldClass}
              >
                <option value="">{t("add.noOrder")}</option>
                {orders.map((o) => (
                  <option key={o.number} value={o.number}>
                    {o.number} · {clients.find((c) => c.id === o.clientId)?.firstName}
                  </option>
                ))}
              </select>
              {error("order")}
            </label>
          )}
          <label className="flex flex-col gap-1 text-sm">
            {t("add.note")}
            <input
              value={draft.note}
              onChange={(e) => set({ note: e.target.value })}
              placeholder={t("add.notePlaceholder")}
              maxLength={NOTE_MAX}
              className={fieldClass}
            />
            {error("note")}
          </label>
          {!entry && (draft.type !== "income" || !onServer) && (
            <label className="flex flex-col gap-1 text-sm">
              {t("add.receipt")}
              <input
                type="file"
                accept="image/*,application/pdf"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="text-sm"
              />
              <span className="text-xs text-muted-foreground">
                {file
                  ? t("add.receiptChosen", { name: file.name })
                  : t(onServer ? "add.receiptHintServer" : "add.receiptHint")}
              </span>
            </label>
          )}
          {entry && (
            <label className="flex flex-col gap-1 text-sm">
              {t("add.reason")}
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t("add.reasonPlaceholder")}
                maxLength={REASON_MAX}
                rows={2}
                aria-invalid={errors.reason !== undefined}
                className="rounded-md border border-input bg-card p-2 text-base"
              />
              {error("reason")}
            </label>
          )}
          {failure && (
            <p className="text-sm text-destructive" role="alert">
              {failure}
            </p>
          )}
          {duplicate && (
            <div className="flex flex-col gap-2 rounded-md bg-warning-soft p-3 text-sm" role="alert">
              <p>{t("add.duplicate")}</p>
              <Button type="button" variant="outline" size="sm" onClick={() => save(true)} disabled={busy}>
                {t("add.addAnyway")}
              </Button>
            </div>
          )}
          <div className="flex gap-2">
            <Button type="submit" size="touch" className="flex-1" disabled={busy}>
              {t(entry ? "add.saveEdit" : "add.save")}
            </Button>
            <Button type="button" variant="outline" size="touch" onClick={close} disabled={busy}>
              {t("add.cancel")}
            </Button>
          </div>
          {entry && (
            <Button
              type="button"
              variant="ghost"
              size="touch"
              className="text-destructive"
              onClick={askDelete}
              disabled={busy}
            >
              {t("add.delete")}
            </Button>
          )}
        </form>
      )}
    </Drawer>
  );
}
